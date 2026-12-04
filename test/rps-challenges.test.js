'use strict';

const { once } = require('node:events');
const { promisify } = require('node:util');
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sqlite3 = require('sqlite3');
const { registerRpsChallenges } = require('../website/rps-challenges');
const { createRpsResults } = require('../utils/rpsResults');

const ALICE = '100000000000000001';
const BOB = '100000000000000002';
const CHARLIE = '100000000000000003';
const DANA = '100000000000000004';

function createHarness(t) {
  let storedGames = new Map();
  const balances = new Map([[ALICE, 100], [BOB, 100], [CHARLIE, 100], [DANA, 100]]);
  const members = new Map([[ALICE, 'Alice'], [BOB, 'Bob'], [CHARLIE, 'Charlie'], [DANA, 'Dana']]);
  const app = express();
  const db = new sqlite3.Database(':memory:');
  t.after(() => promisify(db.close).call(db));
  app.use(express.json());
  registerRpsChallenges(app, {
    authenticate: (req, res, next) => {
      req.user = { userId: req.get('X-Test-User'), username: req.get('X-Test-Name') };
      next();
    },
    getBalances: async (userId) => ({ wallet: balances.get(userId) || 0, bank: 0 }),
    updateWallet: async (userId, amount) => balances.set(userId, (balances.get(userId) || 0) + amount),
    findHolder: (userId) => members.has(userId) ? { username: members.get(userId) } : null,
    dbGet: async (sql, [userId]) => members.has(userId) ? { userID: userId, username: members.get(userId) } : null,
    loadGamesFn: () => new Map([...storedGames].map(([id, game]) => [id, structuredClone(game)])),
    saveGamesFn: (games) => { storedGames = new Map([...games].map(([id, game]) => [id, structuredClone(game)])); },
    awardBonus: async () => 4,
    results: createRpsResults(db),
  });
  return { app, balances, getGames: () => storedGames };
}

test('web members can send, discover, and resolve an RPS challenge', async (t) => {
  const harness = createHarness(t);
  const server = harness.app.listen(0, '127.0.0.1');
  t.after(async () => promisify(server.close).call(server));
  await once(server, 'listening');

  const request = (path, userId, method = 'GET', body) => fetch(
    `http://127.0.0.1:${server.address().port}/api/rps/challenges${path}`,
    {
      method,
      headers: { 'X-Test-User': userId, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    },
  );

  const created = await request('', ALICE, 'POST', {
    opponentId: BOB,
    wager: 10,
    choice: 'rock',
  });
  assert.equal(created.status, 201);
  assert.equal(harness.getGames().size, 1);

  const aliceChallenges = await (await request('', ALICE)).json();
  assert.equal(aliceChallenges.outgoing[0].opponentName, 'Bob');
  assert.equal(aliceChallenges.incoming.length, 0);

  const bobChallenges = await (await request('', BOB)).json();
  assert.deepEqual(
    bobChallenges.incoming.map(({ opponentName, wager }) => ({ opponentName, wager })),
    [{ opponentName: 'Alice', wager: 10 }],
  );
  assert.equal('choice' in bobChallenges.incoming[0], false);
  assert.deepEqual(bobChallenges.recent, []);

  const roundId = bobChallenges.incoming[0].id;
  assert.equal((await request(`/${ALICE}/respond`, BOB, 'POST', { choice: 'paper', roundId: 'stale' })).status, 404);
  const replies = await Promise.all([
    request(`/${ALICE}/respond`, BOB, 'POST', { choice: 'scissors', roundId }),
    request(`/${ALICE}/respond`, BOB, 'POST', { choice: 'scissors', roundId }),
  ]);
  assert.deepEqual(replies.map(({ status }) => status).sort(), [200, 404]);
  const resolvedResponse = replies.find(({ ok }) => ok);
  assert.equal(resolvedResponse.status, 200);
  const resolved = await resolvedResponse.json();
  assert.equal(resolved.result, 'loss');
  assert.equal(resolved.challengerChoice, 'rock');
  assert.equal(harness.balances.get(ALICE), 110);
  assert.equal(harness.balances.get(BOB), 90);
  assert.equal(harness.getGames().size, 0);
  assert.equal((await request(`/${ALICE}/respond`, BOB, 'POST', { choice: 'paper' })).status, 404);

  const [alice, bob, spectator] = await Promise.all(
    [ALICE, BOB, '100000000000000003'].map(async (user) => (await request('', user)).json())
  );
  assert.equal(alice.recent[0].id, resolved.round.id);
  assert.equal(alice.recent[0].revealAt, bob.recent[0].revealAt);
  assert.equal(bob.recent[0].revealAt, resolved.round.revealAt);
  assert.ok(resolved.round.revealAt > resolved.serverTime);
  assert.deepEqual([alice.recent[0].yourMove, alice.recent[0].theirMove, alice.recent[0].outcome],
    ['rock', 'scissors', 'win']);
  assert.deepEqual([bob.recent[0].yourMove, bob.recent[0].theirMove, bob.recent[0].outcome],
    ['scissors', 'rock', 'loss']);
  assert.deepEqual(spectator.recent, []);
  assert.equal(spectator.live.length, 1);
  assert.equal(spectator.live[0].id, resolved.round.id);
  assert.deepEqual(
    [spectator.live[0].challengerName, spectator.live[0].opponentName],
    ['Alice', 'Bob'],
  );

  const communityHistory = await (await request('/history', ALICE)).json();
  assert.equal(communityHistory.matches.length, 1);
  assert.deepEqual({
    challengerName: communityHistory.matches[0].challengerName,
    opponentName: communityHistory.matches[0].opponentName,
    winnerId: communityHistory.matches[0].winnerId,
  }, { challengerName: 'Alice', opponentName: 'Bob', winnerId: ALICE });

  const aliceHistory = await (await request(`/history?userId=${ALICE}`, BOB)).json();
  assert.deepEqual(aliceHistory.stats, { played: 1, wins: 1, losses: 0, draws: 0 });
  assert.deepEqual(
    [aliceHistory.matches[0].opponentName, aliceHistory.matches[0].outcome],
    ['Bob', 'win'],
  );
  const bobHistory = await (await request(`/history?userId=${BOB}`, ALICE)).json();
  assert.deepEqual(bobHistory.stats, { played: 1, wins: 0, losses: 1, draws: 0 });
});

test('simultaneous RPS matches are saved and placed in one shared reveal queue', async (t) => {
  const harness = createHarness(t);
  const server = harness.app.listen(0, '127.0.0.1');
  t.after(async () => promisify(server.close).call(server));
  await once(server, 'listening');

  const request = (path, userId, method = 'GET', body) => fetch(
    `http://127.0.0.1:${server.address().port}/api/rps/challenges${path}`,
    {
      method,
      headers: { 'X-Test-User': userId, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    },
  );

  const creations = await Promise.all([
    request('', ALICE, 'POST', { opponentId: BOB, wager: 5, choice: 'rock' }),
    request('', CHARLIE, 'POST', { opponentId: DANA, wager: 7, choice: 'paper' }),
  ]);
  assert.deepEqual(creations.map(({ status }) => status), [201, 201]);
  assert.equal(harness.getGames().size, 2);

  const [bobInbox, danaInbox] = await Promise.all([
    request('', BOB).then((response) => response.json()),
    request('', DANA).then((response) => response.json()),
  ]);
  const resolutions = await Promise.all([
    request(`/${ALICE}/respond`, BOB, 'POST', {
      choice: 'paper', roundId: bobInbox.incoming[0].id,
    }),
    request(`/${CHARLIE}/respond`, DANA, 'POST', {
      choice: 'scissors', roundId: danaInbox.incoming[0].id,
    }),
  ]);
  assert.deepEqual(resolutions.map(({ status }) => status), [200, 200]);
  assert.equal(harness.getGames().size, 0);

  const [aliceView, danaView] = await Promise.all([
    request('', ALICE).then((response) => response.json()),
    request('', DANA).then((response) => response.json()),
  ]);
  assert.deepEqual(
    aliceView.live.map(({ id, showAt, revealAt }) => ({ id, showAt, revealAt })),
    danaView.live.map(({ id, showAt, revealAt }) => ({ id, showAt, revealAt })),
  );
  assert.equal(aliceView.live.length, 2);
  assert.ok(aliceView.live[1].showAt - aliceView.live[0].showAt >= 8000);
  assert.equal(aliceView.live[0].revealAt - aliceView.live[0].showAt, 2800);
  assert.equal(aliceView.live[1].revealAt - aliceView.live[1].showAt, 2800);
});

test('RPS challenge validation prevents duplicates and supports declining', async (t) => {
  const harness = createHarness(t);
  const server = harness.app.listen(0, '127.0.0.1');
  t.after(async () => promisify(server.close).call(server));
  await once(server, 'listening');

  const request = (path, userId, method = 'GET', body) => fetch(
    `http://127.0.0.1:${server.address().port}/api/rps/challenges${path}`,
    {
      method,
      headers: { 'X-Test-User': userId, 'Content-Type': 'application/json' },
      ...(body && { body: JSON.stringify(body) }),
    },
  );
  const challenge = { opponentId: BOB, wager: 5, choice: 'paper' };
  assert.equal((await request('', ALICE, 'POST', challenge)).status, 201);
  assert.equal((await request('', ALICE, 'POST', challenge)).status, 409);
  assert.equal((await request(`/${ALICE}`, BOB, 'DELETE')).status, 200);
  assert.equal(harness.getGames().size, 0);
  assert.equal(harness.balances.get(ALICE), 100);
  assert.equal(harness.balances.get(BOB), 100);
});

test('RPS result storage migrates existing matches and keeps all-time stats', async (t) => {
  const db = new sqlite3.Database(':memory:');
  t.after(() => promisify(db.close).call(db));
  await promisify(db.exec).call(db, `
    CREATE TABLE rps_results (
      id TEXT PRIMARY KEY,
      challenger_id TEXT NOT NULL,
      opponent_id TEXT NOT NULL,
      completed_at INTEGER NOT NULL,
      result TEXT NOT NULL
    );
  `);
  const legacy = {
    id: 'legacy-round', challengerId: ALICE, opponentId: BOB,
    challengerChoice: 'paper', opponentChoice: 'rock', winnerId: ALICE,
    wager: 5, completedAt: Date.now() - (30 * 24 * 60 * 60 * 1000),
  };
  await promisify(db.run).call(db,
    'INSERT INTO rps_results (id, challenger_id, opponent_id, completed_at, result) VALUES (?, ?, ?, ?, ?)',
    [legacy.id, ALICE, BOB, legacy.completedAt, JSON.stringify(legacy)]);

  const results = createRpsResults(db);
  assert.deepEqual(await results.stats(ALICE), { played: 1, wins: 1, losses: 0, draws: 0 });
  assert.equal((await results.history(ALICE))[0].id, 'legacy-round');
  await results.record({ ...legacy, id: 'new-draw', winnerId: null, completedAt: Date.now() });
  assert.deepEqual(await results.stats(ALICE), { played: 2, wins: 1, losses: 0, draws: 1 });
  const simultaneous = await Promise.all([
    results.record({ ...legacy, id: 'queued-loss', winnerId: BOB, completedAt: Date.now() + 1 }),
    results.record({ ...legacy, id: 'queued-win', winnerId: ALICE, completedAt: Date.now() + 1 }),
  ]);
  assert.ok(Math.abs(simultaneous[1].showAt - simultaneous[0].showAt) >= 8000);
  assert.deepEqual(await results.stats(ALICE), { played: 4, wins: 2, losses: 1, draws: 1 });
});
