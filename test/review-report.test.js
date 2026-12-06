'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveReviewPeriod, resolveNextReviewSend, normalizeQueuedWeeklySend,
  buildReviewTemplate, refreshReviewMetrics, resolveCustomReviewSend,
} = require('../review-report');

const NOW = Date.UTC(2026, 10, 30, 18, 30, 0) / 1000; // Monday, Nov 30

test('weekly reviews use a fixed Saturday-through-Friday week', () => {
  const period = resolveReviewPeriod('weekly', NOW);
  assert.equal(period.since, Date.UTC(2026, 10, 28, 5) / 1000);
  assert.equal(period.until, Date.UTC(2026, 11, 5, 5) / 1000);
});

test('monthly reviews use one named calendar month', () => {
  const period = resolveReviewPeriod('monthly', NOW);
  assert.equal(period.since, Date.UTC(2026, 10, 1, 4) / 1000);
  assert.equal(period.until, Date.UTC(2026, 11, 1, 5) / 1000);
});

test('standard send slots are Monday noon weekly and first-of-month noon monthly', () => {
  assert.equal(resolveNextReviewSend('weekly', NOW), Date.UTC(2026, 11, 7, 17) / 1000);
  assert.equal(resolveNextReviewSend('monthly', NOW), Date.UTC(2026, 11, 1, 17) / 1000);
});

test('custom send times use the configured time zone and reject nonexistent times', () => {
  assert.equal(resolveCustomReviewSend('2026-12-05T10:30'), Date.UTC(2026, 11, 5, 15, 30) / 1000);
  assert.equal(resolveCustomReviewSend('2026-07-04T10:30', 'America/Los_Angeles'), Date.UTC(2026, 6, 4, 17, 30) / 1000);
  assert.equal(resolveCustomReviewSend('2026-03-08T02:30'), null);
  assert.equal(resolveCustomReviewSend('2026-02-30T10:30'), null);
  assert.equal(resolveCustomReviewSend('2026-12-05T10:30Z'), null);
});

test('the same closed weekly period stays selected through Monday morning', () => {
  const saturdayMorning = Date.UTC(2026, 11, 5, 15) / 1000; // 10:00 a.m. ET
  const mondayMorning = Date.UTC(2026, 11, 7, 16, 59, 59) / 1000;
  assert.deepEqual(resolveReviewPeriod('weekly', saturdayMorning), resolveReviewPeriod('weekly', NOW));
  assert.deepEqual(resolveReviewPeriod('weekly', mondayMorning), resolveReviewPeriod('weekly', NOW));
  assert.equal(resolveReviewPeriod('weekly', mondayMorning + 1).since, Date.UTC(2026, 11, 5, 5) / 1000);
});

test('the just-finished month stays selected before the first-of-month send time', () => {
  const firstMorning = Date.UTC(2026, 11, 1, 15) / 1000; // 10:00 a.m. ET
  assert.equal(resolveReviewPeriod('monthly', firstMorning).since, Date.UTC(2026, 10, 1, 4) / 1000);
});

test('queued Saturday sends move to Monday and existing Monday sends keep their time', () => {
  const cutoff = Date.UTC(2026, 11, 5, 5) / 1000;
  const saturdaySend = Date.UTC(2026, 11, 5, 17) / 1000;
  const mondaySend = Date.UTC(2026, 11, 7, 17) / 1000;
  assert.equal(normalizeQueuedWeeklySend(saturdaySend, cutoff), mondaySend);
  assert.equal(normalizeQueuedWeeklySend(mondaySend, cutoff), mondaySend);
});

test('refreshing queued metrics preserves the approved community notes', () => {
  const period = resolveReviewPeriod('weekly', NOW);
  const draft = buildReviewTemplate('weekly', period, { activeMembers: 2 })
    .replace('[Add the biggest wins, launches, or community moments]', 'Solarian Saturdays recap');
  const refreshed = refreshReviewMetrics(draft, {
    activeMembers: 17,
    topMembers: [{ username: 'Sol', actions: 5 }],
    triviaLeaders: [{ displayName: 'Nova', wins: 1 }],
  });
  assert.match(refreshed, /17 active members/);
  assert.match(refreshed, /Sol — 5 actions/);
  assert.match(refreshed, /Nova — 1 win\n/);
  assert.equal(refreshed.slice(refreshed.indexOf('**Highlights**')), draft.slice(draft.indexOf('**Highlights**')));
});

test('monthly template shows tied trivia winners for its reporting period', () => {
  const period = resolveReviewPeriod('monthly', NOW);
  const content = buildReviewTemplate('monthly', period, {
    triviaLeaders: [{ displayName: 'Nova', wins: 4 }, { displayName: 'Sol', wins: 4 }],
  });
  assert.match(content, /Monthly Announcement — November 2026/);
  assert.match(content, /Nova, Sol — 4 wins each \(tied\)/);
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
  assert.match(content, /Weekly Announcement/);
  assert.match(content, /450 Volts earned/);
  assert.match(content, /RoboVincent — 9 actions/);
  assert.match(content, /\*\*Highlights\*\*/);
  assert.match(content, /\[Add the biggest wins/);
  assert.doesNotMatch(content, /react below/i);
  assert.ok(content.length <= 2000);
});
