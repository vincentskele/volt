'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3').verbose();
const { initializeAnalytics, recordAnalyticsEvent, recordRaffleCompletion } = require('../analytics');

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
