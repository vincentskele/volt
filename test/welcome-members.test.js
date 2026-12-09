const test = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3');
const { createWelcomeService } = require('../welcome-members');

test('greets once on recognition and uses first and last dates on return', async () => {
  const db = new sqlite3.Database(':memory:');
  const messages = [];
  const channel = { isTextBased: () => true, send: async (message) => { messages.push(message); } };
  const guild = { id: 'guild', systemChannelId: 'welcome', channels: { cache: new Map([['welcome', channel]]) } };
  const member = (roles, joinedTimestamp = 1_700_000_000_000) => ({
    id: 'user', user: { bot: false }, guild, joinedTimestamp,
    roles: { cache: new Map(roles.map((id) => [id, { id }])) },
  });
  const service = createWelcomeService({ db, databaseReady: Promise.resolve(), config: { WELCOME_ROLE_IDS: 'volt' } });
  try {
    await service.recognize(member(['volt']), { atJoin: true });
    await service.recognize(member(['volt']));
    assert.equal(messages.length, 1);
    assert.match(messages[0].content, /^Welcome to Volt, <@user>!/);
    assert.deepEqual(messages[0].allowedMentions, { users: ['user'] });

    await service.lose(member([]));
    await service.recognize(member(['volt']));
    assert.equal(messages.length, 2);
    assert.match(messages[1].content, /^Welcome back, <@user>!/);
    assert.match(messages[1].content, /<t:1700000000:D>/);
    assert.match(messages[1].content, /I haven't seen you since <t:\d+:D>/);
    await service.recognize(member(['volt']));
    assert.equal(messages.length, 2);
  } finally {
    await new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));
  }
});
