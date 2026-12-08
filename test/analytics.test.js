'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3').verbose();
const {
  initializeAnalytics,
  recordAnalyticsEvent,
  recordRaffleCompletion,
  getTriviaAnalytics,
  getSpecialItemDistribution,
} = require('../analytics');

function all(db, sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows)));
}

function close(db) {
  return new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));
}

test('analytics schema is isolated and unique events are idempotent', async () => {
  const db = new sqlite3.Database(':memory:');
  initializeAnalytics(db);
  await recordAnalyticsEvent(db, {
    uniqueKey: 'purchase:1', eventType: 'spent', userId: 'member-1',
    amount: 25, quantity: 2, source: 'shop_purchase', itemName: 'Ticket',
  });
  await recordAnalyticsEvent(db, {
    uniqueKey: 'purchase:1', eventType: 'spent', userId: 'member-1',
    amount: 25, quantity: 2, source: 'shop_purchase', itemName: 'Ticket',
  });

  const events = await all(db, 'SELECT * FROM analytics_events');
  const meta = await all(db, "SELECT value FROM analytics_meta WHERE key = 'collection_started_at'");
  assert.equal(events.length, 1);
  assert.equal(events[0].amount, 25);
  assert.equal(events[0].quantity, 2);
  assert.equal(meta.length, 1);
  await close(db);
});

test('analytics write failures resolve without interrupting callers', async () => {
  const db = new sqlite3.Database(':memory:');
  const recorded = await recordAnalyticsEvent(db, { eventType: 'earned', amount: 5, source: 'test' });
  assert.equal(recorded, false);
  await close(db);
});

test('trivia analytics counts unanswered questions and ranks winners within the selected period', async (t) => {
  const db = new sqlite3.Database(':memory:');
  t.after(() => close(db));
  initializeAnalytics(db);
  const events = [
    ['question-1', 'trivia_question_asked', null, 100],
    ['question-1', 'trivia_question_asked', null, 100],
    ['question-2', 'trivia_question_asked', null, 110],
    ['question-3', 'trivia_question_asked', null, 120],
    ['question-4', 'trivia_question_asked', null, 130],
    ['win-1', 'earned', 'alice', 101],
    ['win-2', 'earned', 'alice', 111],
    ['win-3', 'earned', 'bob', 121],
    ['old-win', 'earned', 'bob', 99],
    ['next-question', 'trivia_question_asked', null, 200],
    ['next-win', 'earned', 'bob', 200],
  ];
  for (const [uniqueKey, eventType, userId, createdAt] of events) {
    await recordAnalyticsEvent(db, { uniqueKey, eventType, userId, createdAt, source: 'trivia' });
  }

  assert.deepEqual(await getTriviaAnalytics(db, { since: 100, until: 200 }), {
    questionsAsked: 4,
    winners: [{ userID: 'alice', wins: 2 }, { userID: 'bob', wins: 1 }],
  });
  assert.deepEqual(await getTriviaAnalytics(db, { since: 0, until: 100 }), {
    questionsAsked: 0,
    winners: [{ userID: 'bob', wins: 1 }],
  });
});

test('completed raffle totals survive purchase changes and repeat completion', async (t) => {
  const db = new sqlite3.Database(':memory:');
  t.after(() => close(db));
  initializeAnalytics(db);
  await all(db, `CREATE TABLE raffle_ticket_purchases (
    raffle_id INTEGER, purchased_count INTEGER, bonus_10_given INTEGER,
    bonus_25_given INTEGER, bonus_50_given INTEGER
  )`);
  await all(db, `INSERT INTO raffle_ticket_purchases VALUES
    (1, 1000, 1, 1, 1), (1, 598, 1, 1, 1), (2, 50, 1, 1, 1)`);

  const raffle = { id: 1, name: 'Test raffle', prize: '100', cost: 5, quantity: 2000, end_time: 1000 };
  assert.equal(await recordRaffleCompletion(db, raffle, { tickets: 1610, participants: 2, winners: 1 }), true);
  await all(db, 'DELETE FROM raffle_ticket_purchases');
  await recordRaffleCompletion(db, { ...raffle, cost: 10 }, { tickets: 0, participants: 0, winners: 0 });

  const events = await all(db, "SELECT metadata_json FROM analytics_events WHERE event_type = 'raffle_completed'");
  assert.equal(events.length, 1);
  assert.deepEqual(JSON.parse(events[0].metadata_json), {
    raffleId: 1, raffleName: 'Test raffle', prize: '100', ticketCost: 5, capacity: 2000,
    endTime: 1000, tickets: 1610, participants: 2, winners: 1,
    ticketsSold: 1598, uniqueBuyers: 2, bonusTickets: 12,
  });
});

test('special item distribution combines current inventory and redeemed items', async (t) => {
  const db = new sqlite3.Database(':memory:');
  t.after(() => close(db));
  await all(db, 'CREATE TABLE items (itemID INTEGER PRIMARY KEY, name TEXT)');
  await all(db, 'CREATE TABLE inventory (userID TEXT, itemID INTEGER, quantity INTEGER)');
  await all(db, 'CREATE TABLE item_redemptions (item_name TEXT)');
  await all(db, 'CREATE TABLE analytics_events (source TEXT, metadata_json TEXT)');
  await all(db, `INSERT INTO items VALUES
    (1, 'Solarian'), (2, 'Food Party Voucher'), (3, 'Collector Coupon'), (4, 'Other')`);
  await all(db, `INSERT INTO inventory VALUES
    ('alice', 1, 2), ('bob', 1, 1), ('alice', 2, 4), ('bob', 3, 3), ('alice', 4, 99)`);
  await all(db, `INSERT INTO item_redemptions VALUES
    ('Solarian'), ('Food Party'), ('Food Party Voucher'), ('Collector Coupons'), ('Other')`);
  await all(db, `INSERT INTO analytics_events VALUES
    ('shop_purchase', '{"paymentType":"item","paymentItemName":"Collector Coupon","paymentAmount":2}'),
    ('shop_purchase', '{"paymentType":"volts","paymentItemName":null,"paymentAmount":100}'),
    ('other', '{"paymentType":"item","paymentItemName":"Collector Coupon","paymentAmount":50}')`);

  assert.deepEqual(await getSpecialItemDistribution(db), [
    { name: 'Solarians', givenOut: 4, inInventory: 3, redeemed: 1, usedAsPayment: 0 },
    { name: 'Food Parties', givenOut: 6, inInventory: 4, redeemed: 2, usedAsPayment: 0 },
    { name: 'Collector Coupons', givenOut: 6, inInventory: 3, redeemed: 1, usedAsPayment: 2 },
  ]);
});
