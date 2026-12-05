'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3').verbose();
const { initializeAnalytics } = require('../analytics');
const {
  createVoltBombService,
  isVoltBombChannel,
  randomInteger,
  resolveVoltBombConfig,
} = require('../volt-bomb');

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => db.run(sql, params, function callback(error) {
    if (error) reject(error);
    else resolve(this);
  }));
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row)));
}

function close(db) {
  return new Promise((resolve) => db.close(resolve));
}

async function database() {
  const db = new sqlite3.Database(':memory:');
  await run(db, `CREATE TABLE economy (
    userID TEXT PRIMARY KEY,
    username TEXT UNIQUE,
    wallet INTEGER DEFAULT 0,
    bank INTEGER DEFAULT 0
  )`);
  initializeAnalytics(db);
  return db;
}

const config = (minMessages, maxMessages, amount = 75) => ({
  enabled: true,
  minMessages,
  maxMessages,
  amount,
});

test('Volt Bomb configuration is opt-in and validates its inclusive range', () => {
  assert.deepEqual(resolveVoltBombConfig({}), { enabled: false, reason: 'not configured' });
  assert.equal(resolveVoltBombConfig({
    VOLT_BOMB_AMOUNT: '100', VOLT_BOMB_MIN_MESSAGES: '50', VOLT_BOMB_MAX_MESSAGES: '100',
  }).enabled, true);
  assert.match(resolveVoltBombConfig({
    VOLT_BOMB_AMOUNT: '100', VOLT_BOMB_MIN_MESSAGES: '101', VOLT_BOMB_MAX_MESSAGES: '100',
  }).reason, /cannot exceed/);
  assert.match(resolveVoltBombConfig({
    VOLT_BOMB_AMOUNT: 'free', VOLT_BOMB_MIN_MESSAGES: '50', VOLT_BOMB_MAX_MESSAGES: '100',
  }).reason, /positive integers/);
  assert.equal(randomInteger(50, 100, () => 0), 50);
  assert.equal(randomInteger(50, 100, () => 0.999999), 100);
});

test('Volt Bomb category overrides the message reward channels and includes their threads', () => {
  const categoryId = '123456789012345678';
  const env = { VOLT_BOMB_AMOUNT: '100', VOLT_BOMB_MIN_MESSAGES: '50', VOLT_BOMB_MAX_MESSAGES: '100' };
  const config = resolveVoltBombConfig({ ...env, VOLT_BOMB_CATEGORY_ID: ` ${categoryId} ` });
  assert.equal(config.categoryId, categoryId);
  assert.equal(resolveVoltBombConfig({ ...env, VOLT_BOMB_CATEGORY_ID: '   ' }).categoryId, null);
  assert.deepEqual(resolveVoltBombConfig({ ...env, VOLT_BOMB_CATEGORY_ID: 'general' }), {
    enabled: false, reason: 'VOLT_BOMB_CATEGORY_ID must be a Discord category ID',
  });

  const outsideChannel = { id: 'reward-chat', parentId: 'other-category', isThread: () => false };
  const insideChannel = { id: 'category-chat', parentId: categoryId, isThread: () => false };
  const insideThread = { id: 'thread', parentId: insideChannel.id, parent: insideChannel, isThread: () => true };
  const outsideThread = { id: 'other-thread', parentId: outsideChannel.id, parent: outsideChannel, isThread: () => true };
  const rewardChannels = [outsideChannel.id];

  assert.equal(isVoltBombChannel(outsideChannel, null, rewardChannels), true);
  assert.equal(isVoltBombChannel(insideChannel, null, rewardChannels), false);
  assert.equal(isVoltBombChannel(outsideChannel, categoryId, rewardChannels), false);
  assert.equal(isVoltBombChannel(insideChannel, categoryId, rewardChannels), true);
  assert.equal(isVoltBombChannel(insideThread, categoryId, rewardChannels), true);
  assert.equal(isVoltBombChannel(outsideThread, categoryId, rewardChannels), false);
  assert.equal(isVoltBombChannel({ ...insideThread, parent: null }, categoryId, rewardChannels), false);
});

test('the target message is paid once and a new random sequence starts', async (t) => {
  const db = await database();
  t.after(() => close(db));
  // Initialization samples the first target and a possible range migration;
  // each attempted message supplies the next target in case that message wins.
  const samples = [0, 0, 0, 0, 0.999999, 0, 0, 0, 0];
  const service = createVoltBombService(db, {
    config: config(2, 4),
    random: () => samples.shift() ?? 0,
  });
  await service.ready;

  const first = await service.recordMessage({ messageId: 'm1', userId: 'one', channelId: 'chat', createdAt: 100 });
  assert.equal(first.awarded, false);
  const duplicate = await service.recordMessage({ messageId: 'm1', userId: 'one', channelId: 'chat', createdAt: 100 });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.awarded, false);

  const winner = await service.recordMessage({ messageId: 'm2', userId: 'two', channelId: 'chat', createdAt: 101 });
  assert.equal(winner.awarded, true);
  assert.equal(winner.award.amount, 75);
  assert.equal(winner.award.target_messages, 2);
  assert.equal((await get(db, 'SELECT wallet FROM economy WHERE userID = ?', ['two'])).wallet, 75);

  const repeatedWinner = await service.recordMessage({ messageId: 'm2', userId: 'two', channelId: 'chat', createdAt: 101 });
  assert.equal(repeatedWinner.duplicate, true);
  assert.equal((await get(db, 'SELECT wallet FROM economy WHERE userID = ?', ['two'])).wallet, 75);
  assert.equal((await get(db, "SELECT COUNT(*) AS count FROM analytics_events WHERE source = 'volt_bomb'")).count, 1);

  for (let index = 3; index <= 5; index += 1) {
    assert.equal((await service.recordMessage({
      messageId: `m${index}`, userId: `user-${index}`, channelId: 'chat', createdAt: 100 + index,
    })).awarded, false);
  }
  const nextWinner = await service.recordMessage({ messageId: 'm6', userId: 'six', channelId: 'chat', createdAt: 106 });
  assert.equal(nextWinner.awarded, true);
  assert.equal(nextWinner.award.target_messages, 4);
});

test('an armed sequence survives service recreation', async (t) => {
  const db = await database();
  t.after(() => close(db));
  const firstService = createVoltBombService(db, { config: config(3, 3), random: () => 0 });
  await firstService.recordMessage({ messageId: 'a', userId: 'one', channelId: 'chat' });

  const restartedService = createVoltBombService(db, { config: config(3, 3), random: () => 0 });
  await restartedService.recordMessage({ messageId: 'b', userId: 'two', channelId: 'chat' });
  const result = await restartedService.recordMessage({ messageId: 'c', userId: 'three', channelId: 'chat' });
  assert.equal(result.awarded, true);
  assert.equal(result.award.target_messages, 3);
  assert.equal((await get(db, 'SELECT wallet FROM economy WHERE userID = ?', ['three'])).wallet, 75);
});

test('concurrent message processing produces exactly one winner per sequence', async (t) => {
  const db = await database();
  t.after(() => close(db));
  const service = createVoltBombService(db, { config: config(5, 5, 10), random: () => 0 });
  const results = await Promise.all(Array.from({ length: 20 }, (_, index) => service.recordMessage({
    messageId: `concurrent-${index}`,
    userId: `user-${index}`,
    channelId: 'chat',
    createdAt: 1000 + index,
  })));
  assert.equal(results.filter((result) => result.awarded).length, 4);
  assert.equal((await get(db, 'SELECT COUNT(*) AS count FROM volt_bomb_awards')).count, 4);
  assert.equal((await get(db, 'SELECT SUM(wallet) AS total FROM economy')).total, 40);
});
