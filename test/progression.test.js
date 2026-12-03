'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3').verbose();
const { zonedDateTimeToEpoch } = require('../utils/voiceRewardWindow');
const {
  XP_CONFIG,
  activityPeriodKeys,
  awardCappedXP,
  awardGenericVoltXP,
  awardManualXP,
  awardXP,
  calculateProgression,
  getMemberProgression,
  initializeProgression,
  isGenericVoltSource,
  levelForXP,
  requiredXP,
} = require('../progression');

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
  await run(db, 'CREATE TABLE economy (userID TEXT PRIMARY KEY, username TEXT, wallet INTEGER DEFAULT 0, bank INTEGER DEFAULT 0)');
  await initializeProgression(db);
  return db;
}

function nyEpoch(year, month, day, hour = 12) {
  return Math.floor(zonedDateTimeToEpoch({ year, month, day, hour }, 'America/New_York') / 1000);
}

test('level thresholds and boundary calculations use the shared unbounded curve', () => {
  assert.equal(requiredXP(1), 0);
  assert.equal(requiredXP(2), 100);
  assert.equal(requiredXP(3), 300);
  assert.equal(requiredXP(100), 495000);
  assert.equal(levelForXP(99), 1);
  assert.equal(levelForXP(100), 2);
  assert.equal(levelForXP(299), 2);
  assert.equal(levelForXP(300), 3);
  assert.equal(levelForXP(requiredXP(1000)), 1000);
  assert.deepEqual(calculateProgression(100), {
    level: 2,
    lifetimeXP: 100,
    currentLevelXP: 100,
    nextLevelXP: 300,
    withinLevelXP: 0,
    xpRemaining: 200,
    progressPercent: 0,
    title: 'Initiate',
    milestoneLevel: 1,
    nextMilestone: { level: 5, title: 'Scout' },
  });
});

test('first-message and capped message XP coexist and duplicate Discord events are harmless', async (t) => {
  const db = await database();
  t.after(() => close(db));
  const timestamp = nyEpoch(2026, 1, 5);
  await awardXP(db, { userId: '1', amount: 10, source: 'first_message', idempotencyKey: 'first-message:1:2026-01-05', activityAt: timestamp, qualifiesActiveDay: true });
  await awardXP(db, { userId: '1', amount: 10, source: 'first_message', idempotencyKey: 'first-message:1:2026-01-05', activityAt: timestamp, qualifiesActiveDay: true });
  await Promise.all(Array.from({ length: 25 }, (_, index) => awardCappedXP(db, {
    userId: '1', amount: 2, source: 'message', idempotencyKey: `message:${index}`,
    activityAt: timestamp + index, qualifiesActiveDay: true,
  }, 15)));
  const stats = await getMemberProgression(db, '1', timestamp);
  assert.equal(stats.lifetimeXP, 40);
  assert.equal(stats.breakdown.find((row) => row.source === 'message').xp, 30);
  assert.equal(stats.activity.lifetimeActiveDays, 1);
});

test('reaction daily keys and DAO activity identifiers deduplicate', async (t) => {
  const db = await database();
  t.after(() => close(db));
  const timestamp = nyEpoch(2026, 2, 2);
  const events = [
    { source: 'reaction', amount: 5, key: 'reaction:7:2026-02-02' },
    { source: 'reaction', amount: 5, key: 'reaction:7:2026-02-02' },
    { source: 'dao_call', amount: 100, key: `dao-call:7:${timestamp}` },
    { source: 'dao_call', amount: 100, key: `dao-call:7:${timestamp}` },
  ];
  for (const item of events) await awardXP(db, {
    userId: '7', amount: item.amount, source: item.source,
    idempotencyKey: item.key, activityAt: timestamp, qualifiesActiveDay: true,
  });
  assert.equal((await getMemberProgression(db, '7', timestamp)).lifetimeXP, 105);
});

test('weekly and monthly consistency are restart-safe and idempotent', async (t) => {
  const db = await database();
  t.after(() => close(db));
  for (let day = 1; day <= 20; day += 1) {
    const timestamp = nyEpoch(2026, 6, day);
    await awardXP(db, {
      userId: 'consistency', amount: 2, source: 'message', idempotencyKey: `consistency:${day}`,
      activityAt: timestamp, qualifiesActiveDay: true,
    });
  }
  const stats = await getMemberProgression(db, 'consistency', nyEpoch(2026, 6, 20));
  assert.equal(stats.activity.monthActiveDays, 20);
  assert.equal(stats.activity.monthlyMilestonesEarned, 1);
  assert.equal(stats.breakdown.find((row) => row.source === 'monthly_consistency').xp, 150);
  assert.ok(stats.activity.weeklyMilestonesEarned >= 2);
  await initializeProgression(db);
  await awardXP(db, {
    userId: 'consistency', amount: 2, source: 'message', idempotencyKey: 'consistency:20',
    activityAt: nyEpoch(2026, 6, 20), qualifiesActiveDay: true,
  });
  assert.equal((await getMemberProgression(db, 'consistency', nyEpoch(2026, 6, 20))).activity.monthlyMilestonesEarned, 1);
});

test('New York activity dates remain correct across both DST transitions', () => {
  assert.equal(activityPeriodKeys(Math.floor(Date.parse('2026-03-08T06:59:00Z') / 1000)).activityDate, '2026-03-08');
  assert.equal(activityPeriodKeys(Math.floor(Date.parse('2026-03-08T07:01:00Z') / 1000)).activityDate, '2026-03-08');
  assert.equal(activityPeriodKeys(Math.floor(Date.parse('2026-11-01T05:59:00Z') / 1000)).activityDate, '2026-11-01');
  assert.equal(activityPeriodKeys(Math.floor(Date.parse('2026-11-01T06:01:00Z') / 1000)).activityDate, '2026-11-01');
  assert.equal(activityPeriodKeys(nyEpoch(2026, 1, 5)).weekKey, '2026-01-05');
});

test('eligible Volt conversion accumulates small rewards, caps daily XP, and excludes risky sources', async (t) => {
  const db = await database();
  t.after(() => close(db));
  const timestamp = nyEpoch(2026, 7, 1);
  for (let index = 0; index < 30; index += 1) {
    await awardGenericVoltXP(db, {
      userId: 'generic', volts: 3, source: 'community_reward', idempotencyKey: `community:${index}`, activityAt: timestamp + index,
    });
  }
  assert.equal((await getMemberProgression(db, 'generic', timestamp)).lifetimeXP, 22);
  await awardGenericVoltXP(db, { userId: 'generic', volts: 1000, source: 'community_reward', idempotencyKey: 'community:cap', activityAt: timestamp + 100 });
  assert.equal((await getMemberProgression(db, 'generic', timestamp)).lifetimeXP, XP_CONFIG.limits.genericXpPerDay);
  for (const source of ['member_transfer', 'bank_deposit', 'bank_withdrawal', 'admin_adjustment', 'giveaway', 'raffle_prize', 'rps_bonus', 'rps_wager', 'trivia', 'shop_purchase', 'unknown']) {
    assert.equal(isGenericVoltSource(source), false, source);
  }
});

test('manual adjustments require administrator attribution and cannot make lifetime XP negative', async (t) => {
  const db = await database();
  t.after(() => close(db));
  await assert.rejects(awardManualXP(db, { userId: 'a', amount: 5, reason: 'helped', requestId: '1' }), /Administrator/);
  await awardManualXP(db, { userId: 'a', amount: 20, administratorId: 'admin', reason: 'Community contribution', requestId: '1' });
  await assert.rejects(awardManualXP(db, { userId: 'a', amount: -21, administratorId: 'admin', reason: 'Correction', requestId: '2' }), /below zero/);
  const row = await get(db, `SELECT administrator_id, reason FROM xp_events WHERE idempotency_key = 'admin-xp:1'`);
  assert.deepEqual(row, { administrator_id: 'admin', reason: 'Community contribution' });
});

test('additive schema initialization is safe to repeat', async (t) => {
  const db = await database();
  t.after(() => close(db));
  await initializeProgression(db);
  const table = await get(db, `SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'xp_events'`);
  assert.equal(table.name, 'xp_events');
});
