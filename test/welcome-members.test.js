const test = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3');
const { MessageFlags } = require('discord.js');
const { createWelcomeService } = require('../welcome-members');

test('greets once on recognition and uses first and last dates on return', async () => {
  const db = new sqlite3.Database(':memory:');
  const messages = [];
  const channel = { isTextBased: () => true, send: async (message) => { messages.push(message); } };
  const guild = { id: 'guild', systemChannelId: 'welcome', channels: { cache: new Map([['welcome', channel]]) } };
  const member = (roles, joinedTimestamp = 1_700_000_000_000) => ({
    id: 'user', user: { bot: false }, guild, joinedTimestamp,
    roles: { cache: new Map(roles.map((id) => [id, { id, name: id }])) },
  });
  const service = createWelcomeService({ db, databaseReady: Promise.resolve(), config: {
    WELCOME_ROLE_IDS: 'volt', DRONE: '1467824463964799070', WEBUI_GIVEAWAY_CHANNELID: '1230156107947835462',
  } });
  try {
    await service.recognize(member(['volt', 'Drone']), { atJoin: true });
    await service.recognize(member(['volt', 'Drone']));
    assert.equal(messages.length, 2);
    assert.match(messages[0].content, /^Welcome to Solarians - RoboDAO, <@user>!/);
    assert.equal(messages[0].files.length, 1);
    assert.deepEqual(messages[0].allowedMentions, { users: ['user'] });
    assert.match(messages[1].content, /https:\/\/solarians\.world/);
    assert.match(messages[1].content, /🏷️ \*\*Title giveaways\*\*\nYour title channels:\n• <#1467824463964799070>/);
    assert.equal(messages[1].flags, MessageFlags.SuppressEmbeds);
    assert.match(messages[1].content, /<#1467824463964799070>/);
    assert.match(messages[1].content, /Also check out the:\n• <#1432012231616368711>\n• https:\/\/solarians\.world/);
    assert.doesNotMatch(messages[1].content, /<#1230156107947835462>/);
    assert.match(messages[1].content, /Volts to buy raffle tickets/);
    assert.match(messages[1].content, /Every month, funds are allocated to bid on or buy Solarians to raffle/);
    assert.match(messages[1].content, /\n\nKeep Calm and Love Solana! :\) Beep boop!$/);

    await service.lose(member([]));
    await service.recognize(member(['volt', 'Drone']));
    assert.equal(messages.length, 4);
    assert.match(messages[2].content, /^Welcome back to Solarians - RoboDAO, <@user>!/);
    assert.match(messages[3].content, /<t:1700000000:D>/);
    assert.match(messages[3].content, /I haven't seen you since <t:\d+:D>/);
    await service.recognize(member(['volt', 'Drone']));
    assert.equal(messages.length, 4);
  } finally {
    await new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));
  }
});

test('preview uses the same layout without changing member history', async () => {
  const db = new sqlite3.Database(':memory:');
  const messages = [];
  const channel = { send: async (message) => { messages.push(message); } };
  const member = {
    id: 'preview-user',
    roles: { cache: new Map([
      ['collector', { id: 'collector', name: 'Collector' }],
      ['other', { id: 'other', name: 'Other' }],
    ]) },
  };
  const service = createWelcomeService({ db, databaseReady: Promise.resolve(), config: {
    COLLECTOR_GIVEAWAY_CHANNEL_ID: '1499788392798617871',
    WEBUI_GIVEAWAY_CHANNELID: '1230156107947835462',
  } });
  try {
    await service.ready;
    await service.preview(member, channel);
    assert.equal(messages.length, 2);
    assert.doesNotMatch(messages[1].content, /<#1499788392798617871>/);
    assert.match(messages[1].content, /When you earn a title role/);
    assert.match(messages[1].content, /Also check out the:\n• <#1432012231616368711>\n• https:\/\/solarians\.world/);
    assert.equal(messages[1].flags, MessageFlags.SuppressEmbeds);
    assert.doesNotMatch(messages[1].content, /Other/);
    const count = await new Promise((resolve, reject) => db.get('SELECT COUNT(*) AS count FROM volt_member_history', (error, result) => error ? reject(error) : resolve(result.count)));
    assert.equal(count, 0);
  } finally {
    await new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));
  }
});
