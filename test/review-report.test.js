'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveReviewPeriod, buildReviewTemplate } = require('../review-report');

const NOW = Date.UTC(2026, 10, 30, 18, 30, 0) / 1000; // Monday, Nov 30

test('weekly reviews start on Monday and include data through now', () => {
  const period = resolveReviewPeriod('weekly', NOW);
  assert.equal(period.since, Date.UTC(2026, 10, 30) / 1000);
  assert.equal(period.until, NOW + 1);
});

test('monthly reviews start on the first day of the current month', () => {
  const period = resolveReviewPeriod('monthly', NOW);
  assert.equal(period.since, Date.UTC(2026, 10, 1) / 1000);
  assert.equal(period.until, NOW + 1);
});

test('review type is validated', () => {
  assert.throws(() => resolveReviewPeriod('yearly', NOW), /weekly or monthly/);
});

test('template fills live metrics and leaves clear manual sections', () => {
  const period = resolveReviewPeriod('weekly', NOW);
  const content = buildReviewTemplate('weekly', period, {
    activeMembers: 12,
    earned: 450,
    spent: 75,
    quests: 8,
    shopPurchases: 3,
    redemptions: 2,
    giveawayEntries: 14,
    raffleTickets: 21,
    topMembers: [{ displayName: 'RoboVincent', actions: 9 }],
  });

  assert.match(content, /12 active members/);
  assert.match(content, /450 Volts earned/);
  assert.match(content, /RoboVincent — 9 actions/);
  assert.match(content, /\*\*Highlights\*\*/);
  assert.match(content, /\[Add the biggest wins/);
  assert.ok(content.length <= 2000);
});
