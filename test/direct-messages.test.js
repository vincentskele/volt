'use strict';

const { once } = require('node:events');
const { promisify } = require('node:util');
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sqlite3 = require('sqlite3');
const { registerDirectMessages } = require('../website/direct-messages');

test('admins can page through the two-way history shared with a new report', async (t) => {
  const db = new sqlite3.Database(':memory:');
  const exec = promisify(db.exec).bind(db);
  const dbGet = promisify(db.get).bind(db);
  const dbRun = promisify(db.run).bind(db);
  const dbAll = promisify(db.all).bind(db);
  const sender = '100000000000000001';
  const reporter = '100000000000000002';
  const other = '100000000000000003';
  const admin = '100000000000000004';

  const app = express();
  app.use(express.json());
  await exec(`
    CREATE TABLE economy (userID TEXT PRIMARY KEY, username TEXT);
    CREATE TABLE direct_message_reports (
      message_id INTEGER PRIMARY KEY REFERENCES direct_messages(id),
      reason TEXT NOT NULL,
      reported_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'dismissed', 'removed')),
      reviewed_by TEXT,
      reviewed_at INTEGER
    );
  `);
  registerDirectMessages(app, {
    db, dbAll, dbGet, dbRun,
    dbRunWithChanges: (sql, params) => new Promise((resolve, reject) => {
      db.run(sql, params, function (error) {
        if (error) return reject(error);
        resolve({ changes: this.changes });
      });
    }),
    authenticate: (req, res, next) => {
      req.user = { userId: req.get('X-Test-User') };
      next();
    },
    requireAdmin: (req, res, next) => req.user.userId === admin ? next() : res.sendStatus(403),
  });
  const server = app.listen(0, '127.0.0.1');
  t.after(async () => {
    await promisify(server.close).call(server);
    await promisify(db.close).call(db);
  });
  await once(server, 'listening');

  const request = (path, user, method = 'GET', body) => fetch(
    `http://127.0.0.1:${server.address().port}/api/chat/direct${path}`,
    {
      method,
      headers: { ...(user && { 'X-Test-User': user }), 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  );
  const send = (from, to, message) => dbRun(`
    INSERT INTO direct_messages (sender_id, sender_name, recipient_id, recipient_name, message)
    VALUES (?, ?, ?, ?, ?)
  `, [from, from, to, to, message]);

  assert.equal((await request('/reports', admin)).status, 200);
  await send(sender, reporter, 'message reported using the old disclosure');
  await dbRun('INSERT INTO direct_message_reports (message_id, reason) VALUES (1, ?) ', ['']);
  await send(sender, reporter, 'removed message');
  await dbRun("INSERT INTO direct_message_reports (message_id, reason, status) VALUES (2, ?, 'removed')", ['']);
  await send(sender, reporter, 'reported message');
  await send(sender, other, 'unrelated exchange with the sender');
  await send(other, reporter, 'unrelated exchange with the reporter');
  for (let i = 0; i < 50; i += 1) await send(reporter, sender, `reply ${i}`);

  const report = (user) => request('/messages/3/report', user, 'POST', { shareConversation: true });
  assert.equal((await report(other)).status, 404);
  assert.equal((await report(reporter)).status, 201);
  await send(sender, reporter, 'sent after the report');
  assert.equal((await report(reporter)).status, 200);

  const queue = await (await request('/reports', admin)).json();
  assert.deepEqual(queue.map(({ messageId, conversationShared }) => [messageId, conversationShared]), [[1, 0], [3, 1]]);

  const path = '/reports/3/conversation';
  assert.equal((await request(path)).status, 401);
  assert.equal((await request(path, reporter)).status, 403);
  assert.equal((await request('/reports/1/conversation', admin)).status, 404);
  assert.equal((await request('/reports/4/conversation', admin)).status, 404);
  assert.equal((await request(`${path}?after=-1`, admin)).status, 400);

  const firstResponse = await request(path, admin);
  assert.equal(firstResponse.headers.get('cache-control'), 'no-store');
  const first = await firstResponse.json();
  assert.equal(first.messages.length, 50);
  const second = await (await request(`${path}?after=${first.nextCursor}`, admin)).json();
  assert.equal(second.nextCursor, null);
  const messages = [...first.messages, ...second.messages];
  assert.deepEqual(messages.map(({ id }) => id), [1, 2, 3, ...Array.from({ length: 50 }, (_, i) => i + 6)]);
  assert.equal(messages[1].removed, 1);
  assert.equal(messages[2].senderId, sender);
  assert.equal(messages[3].senderId, reporter);

  assert.equal((await request('/reports/3', admin, 'PATCH', { action: 'dismiss' })).status, 200);
  assert.equal((await request(path, admin)).status, 404);

  const senderThread = `/${reporter}`;
  const reporterThread = `/${sender}`;
  const latest = await (await request(`${senderThread}?page=1`, sender)).json();
  const reporterLatest = await (await request(`${reporterThread}?page=1`, reporter)).json();
  const unrelated = await (await request(`/${sender}?page=1`, other)).json();
  assert.equal(latest.hasMore, true);
  assert.deepEqual(latest.messages.map(({ id }) => id), Array.from({ length: 50 }, (_, i) => i + 7));
  const older = await (await request(`${senderThread}?before=7`, sender)).json();
  assert.deepEqual(older.messages.map(({ id }) => id), [1, 3, 6]);
  assert.equal(older.hasMore, false);
  assert.equal((await request(`${senderThread}?before=7&after=0`, sender)).status, 400);
  assert.ok(Array.isArray(await (await request(senderThread, sender)).json()));

  assert.equal((await request('/messages/1/report', reporter, 'POST')).status, 200);
  assert.equal((await request('/reports/1', admin, 'PATCH', { action: 'remove' })).status, 200);
  assert.equal((await request('/messages/4/report', other, 'POST')).status, 201);
  for (let i = 0; i < 51; i += 1) await send(sender, reporter, `new message ${i}`);

  const poll = async (thread, user, after, changesSince) =>
    (await request(`${thread}?after=${after}&changesSince=${changesSince}`, user)).json();
  const caughtUp = await poll(senderThread, sender, 56, latest.changeCursor);
  assert.deepEqual(caughtUp.messages.map(({ id }) => id), Array.from({ length: 50 }, (_, i) => i + 57));
  assert.equal(caughtUp.hasMore, true);
  assert.deepEqual(caughtUp.updates, [{ messageId: 1, removed: true }]);
  const last = await poll(senderThread, sender, 106, caughtUp.changeCursor);
  assert.deepEqual(last.messages.map(({ id }) => id), [107]);
  assert.deepEqual(last.updates, []);
  assert.equal(last.hasMore, false);
  assert.deepEqual((await poll(reporterThread, reporter, 56, reporterLatest.changeCursor)).updates,
    [{ messageId: 1, removed: true }]);
  assert.deepEqual((await poll(`/${sender}`, other, 4, unrelated.changeCursor)).updates,
    [{ messageId: 4, removed: false }]);
  assert.deepEqual((await poll(`/${other}`, sender, 4, 0)).updates, []);
  assert.deepEqual((await (await request(`${senderThread}?before=7`, sender)).json()).messages.map(({ id }) => id),
    [3, 6]);

  await dbRun('INSERT INTO economy (userID, username) VALUES (?, ?), (?, ?)',
    [sender, 'Sender', reporter, 'Reporter']);
  assert.equal((await request('/members?q=R', sender)).status, 400);
  assert.deepEqual(await (await request('/members?q=port', sender)).json(), [
    { userID: reporter, username: 'Reporter' },
  ]);
  assert.deepEqual(await (await request('/members?q=Sender', sender)).json(), []);
  const search = (thread, user, q) => request(`${thread}?${new URLSearchParams({ q })}`, user);
  assert.deepEqual((await (await search(senderThread, sender, 'unrelated')).json()).messages, []);
  assert.deepEqual((await (await search(senderThread, sender, 'new message 50')).json()).messages.map(({ id }) => id), [107]);
  assert.deepEqual((await (await search(senderThread, sender, '%')).json()).messages, []);
  assert.equal((await request(senderThread, sender, 'POST', { message: 'cross-thread reply', replyTo: 4 })).status, 404);
  assert.equal((await request(senderThread, sender, 'POST', { message: 'reply to removed', replyTo: 1 })).status, 404);
  assert.equal((await request(senderThread, sender, 'POST', { message: 'a direct reply', replyTo: 107 })).status, 201);
  const reply = (await (await search(reporterThread, reporter, 'a direct reply')).json()).messages[0];
  assert.equal(reply.replyTo, 107);
  assert.equal(reply.replyMessage, 'new message 50');

  const unreadFor = async (user, peer) =>
    (await (await request('', user)).json()).find(({ userID }) => userID === peer).unreadCount;
  assert.ok(await unreadFor(reporter, sender) > 0);
  assert.equal((await request(`${reporterThread}/read`, reporter, 'POST', { throughId: 4 })).status, 404);
  assert.equal((await request(`${reporterThread}/read`, reporter, 'POST', { throughId: 108 })).status, 200);
  assert.equal((await request(`${reporterThread}/read`, reporter, 'POST', { throughId: 3 })).status, 200);
  assert.equal(await unreadFor(reporter, sender), 0);
  assert.equal((await poll(senderThread, sender, 108, last.changeCursor)).peerReadThrough, 108);

  assert.equal((await request('/messages/107/report', reporter, 'POST')).status, 201);
  assert.equal((await request('/reports/107', admin, 'PATCH', { action: 'remove' })).status, 200);
  const hiddenQuote = (await (await search(reporterThread, reporter, 'a direct reply')).json()).messages[0];
  assert.equal(hiddenQuote.replyTo, 107);
  assert.equal(hiddenQuote.replyMessage, null);

  const conversationPeers = async (user) => (await (await request('', user)).json()).map(({ userID }) => userID);
  assert.ok((await conversationPeers(sender)).includes(reporter));
  assert.equal((await request(senderThread, sender, 'DELETE')).status, 200);
  assert.ok(!(await conversationPeers(sender)).includes(reporter));
  assert.equal((await request(senderThread, sender)).status, 200);

  assert.equal((await request(senderThread, sender, 'POST', { message: 'reopen from sender' })).status, 201);
  assert.ok((await conversationPeers(sender)).includes(reporter));
  assert.equal((await request(senderThread, sender, 'DELETE')).status, 200);
  await send(reporter, sender, 'reopen from recipient');
  assert.ok((await conversationPeers(sender)).includes(reporter));
});
