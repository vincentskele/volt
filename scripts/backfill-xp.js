#!/usr/bin/env node
'use strict';

const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const sqlite3 = require('sqlite3').verbose();
const {
  XP_CONFIG,
  activityPeriodKeys,
  awardXP,
  calculateProgression,
  initializeProgression,
} = require('../progression');

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const cutoffIndex = args.indexOf('--cutoff');
const cutoffValue = cutoffIndex >= 0 ? args[cutoffIndex + 1] : process.env.XP_BACKFILL_CUTOFF || undefined;
const requestedCutoff = /^\d+$/.test(String(cutoffValue || ''))
  ? Number(cutoffValue)
  : Math.floor(new Date(cutoffValue || '').getTime() / 1000);

if ((cutoffIndex >= 0 || cutoffValue !== undefined) &&
    (!Number.isSafeInteger(requestedCutoff) || requestedCutoff <= 0)) {
  console.error('Usage: node scripts/backfill-xp.js [--cutoff <ISO date or epoch seconds>] [--apply]');
  process.exitCode = 1;
  return;
}

const dbPath = process.env.VOLT_DB_PATH || path.join(__dirname, '..', 'points.db');
const db = new sqlite3.Database(dbPath, apply ? sqlite3.OPEN_READWRITE : sqlite3.OPEN_READONLY);

function run(sql, params = []) {
  return new Promise((resolve, reject) => db.run(sql, params, (error) => error ? reject(error) : resolve()));
}

function all(sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows || [])));
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row || null)));
}

function close() {
  return new Promise((resolve) => db.close(() => resolve()));
}

function event(userId, amount, source, idempotencyKey, activityAt, referenceType, referenceId, metadata) {
  return {
    userId, amount, source, idempotencyKey, activityAt,
    qualifiesActiveDay: true, referenceType, referenceId, metadata,
  };
}

async function main() {
  const tables = new Set((await all("SELECT name FROM sqlite_master WHERE type = 'table'")).map((row) => row.name));
  const savedCutoff = tables.has('xp_config')
    ? (await get("SELECT value FROM xp_config WHERE key = 'historical_backfill_cutoff'"))?.value
    : null;
  const firstAward = tables.has('xp_events')
    ? (await get(`SELECT MIN(CASE WHEN source IN ('message', 'first_message', 'reaction')
        THEN MIN(activity_at, awarded_at) ELSE awarded_at END) AS value FROM xp_events`))?.value
    : null;
  const latestSafeCutoff = firstAward ?? Math.floor(Date.now() / 1000);
  const parsedCutoff = savedCutoff ?? (cutoffValue === undefined ? latestSafeCutoff : requestedCutoff);
  if (savedCutoff != null && cutoffValue !== undefined && requestedCutoff !== savedCutoff) {
    throw new Error(`This database already has a fixed backfill cutoff of ${savedCutoff}.`);
  }
  if (savedCutoff == null && parsedCutoff > latestSafeCutoff) {
    throw new Error(`Choose a cutoff of ${latestSafeCutoff} or earlier to avoid overlap with live XP.`);
  }

  const [jobs, xQuests, calls, journal, existing, totals, activeDays, meta, eligibleVoltEvents] = await Promise.all([
    all(`SELECT submission_id, userID, completed_at FROM job_submissions
      WHERE status = 'completed' AND completed_at IS NOT NULL AND completed_at < ?`, [parsedCutoff]),
    all(`SELECT submission_id, userID, completed_at FROM x_quest_submissions
      WHERE status = 'completed' AND completed_at IS NOT NULL AND completed_at < ?`, [parsedCutoff]),
    all(`SELECT attendance_id, userID, meeting_started_at, rewarded_at, minutes_attended
      FROM dao_call_attendance WHERE meeting_started_at < ?`, [parsedCutoff]),
    all(`SELECT event_id, unique_key, user_id, amount, source, metadata_json, created_at
      FROM analytics_events WHERE event_type = 'earned' AND user_id IS NOT NULL
        AND created_at < ? AND source NOT IN ('quest', 'x_quest', 'dao_call')
      ORDER BY created_at, event_id`, [parsedCutoff]),
    tables.has('xp_events') ? all('SELECT idempotency_key, source, user_id, activity_date, amount FROM xp_events') : [],
    tables.has('xp_events') ? all('SELECT user_id AS userID, COALESCE(SUM(amount), 0) AS xp FROM xp_events GROUP BY user_id') : [],
    tables.has('xp_active_days') ? all('SELECT user_id AS userID, activity_date AS activityDate, week_key AS weekKey, month_key AS monthKey FROM xp_active_days') : [],
    get(`SELECT value FROM analytics_meta WHERE key = 'collection_started_at'`),
    tables.has('xp_eligible_volt_events') ? all('SELECT idempotency_key FROM xp_eligible_volt_events') : [],
  ]);

  const existingKeys = new Set(existing.map((row) => row.idempotency_key));
  const eligibleVoltKeys = new Set(eligibleVoltEvents.map((row) => row.idempotency_key));
  const candidates = [];
  const dataIssues = [];
  jobs.forEach((row) => candidates.push(event(row.userID, XP_CONFIG.rewards.quest, 'quest',
    `quest:${row.submission_id}`, row.completed_at, 'job_submission', row.submission_id)));
  xQuests.forEach((row) => candidates.push(event(row.userID, XP_CONFIG.rewards.xQuest, 'x_quest',
    `x-quest:${row.submission_id}`, row.completed_at, 'x_quest_submission', row.submission_id)));
  calls.forEach((row) => candidates.push(event(row.userID, XP_CONFIG.rewards.daoCall, 'dao_call',
    `dao-call:${row.userID}:${row.meeting_started_at}`, row.meeting_started_at,
    'dao_call_attendance', `${row.userID}:${row.meeting_started_at}`, { minutesAttended: row.minutes_attended })));

  const seenDaily = new Set();
  const messageCounts = new Map();
  const genericDaily = new Map();
  const existingGenericXP = new Map();
  for (const row of existing) {
    const dailyKey = `${row.user_id}:${row.activity_date}`;
    if (row.source === 'message' && !row.idempotency_key.startsWith('backfill-message:')) {
      messageCounts.set(dailyKey, (messageCounts.get(dailyKey) || 0) + 1);
    }
    if (row.source === 'generic_volt' && !row.idempotency_key.startsWith('backfill-generic:')) {
      existingGenericXP.set(dailyKey, (existingGenericXP.get(dailyKey) || 0) + row.amount);
    }
  }
  let excluded = 0;
  for (const row of journal) {
    if (!row.user_id || row.created_at <= 0) {
      dataIssues.push(`Invalid member or timestamp on analytics event ${row.event_id}.`);
      excluded += 1;
      continue;
    }
    const keys = activityPeriodKeys(row.created_at);
    const dailyKey = `${row.user_id}:${keys.activityDate}`;
    let metadata = {};
    try { metadata = JSON.parse(row.metadata_json || '{}') || {}; } catch { dataIssues.push(`Invalid metadata JSON on analytics event ${row.event_id}.`); }
    if (row.source === 'first_message') {
      const key = `first-message:${row.user_id}:${keys.activityDate}`;
      if (seenDaily.has(key)) { excluded += 1; continue; }
      seenDaily.add(key);
      candidates.push(event(row.user_id, XP_CONFIG.rewards.firstMessage, 'first_message', key,
        row.created_at, 'analytics_event', row.event_id));
    } else if (row.source === 'reaction') {
      const key = `reaction:${row.user_id}:${keys.activityDate}`;
      if (seenDaily.has(key)) { excluded += 1; continue; }
      seenDaily.add(key);
      candidates.push(event(row.user_id, XP_CONFIG.rewards.reaction, 'reaction', key,
        row.created_at, 'analytics_event', row.event_id));
    } else if (row.source === 'message') {
      const messageId = metadata.messageId || metadata.message_id;
      const key = messageId ? `message:${messageId}` : `backfill-message:${row.event_id}`;
      if (messageId && existingKeys.has(key)) { excluded += 1; continue; }
      const count = messageCounts.get(dailyKey) || 0;
      if (count >= XP_CONFIG.limits.messagesPerDay) { excluded += 1; continue; }
      messageCounts.set(dailyKey, count + 1);
      candidates.push(event(row.user_id, XP_CONFIG.rewards.message, 'message', key,
        row.created_at, 'analytics_event', row.event_id));
    } else if (row.source === 'assigned_quest') {
      candidates.push(event(row.user_id, XP_CONFIG.rewards.quest, 'assigned_quest',
        row.unique_key?.startsWith('assigned-quest:') ? row.unique_key : `assigned-history:${row.unique_key || row.event_id}`,
        row.created_at, 'analytics_event', row.event_id));
    } else if (XP_CONFIG.genericVoltSources.includes(row.source) && Number(row.amount) > 0) {
      if (row.unique_key && eligibleVoltKeys.has(row.unique_key)) { excluded += 1; continue; }
      const entry = genericDaily.get(dailyKey) || { userId: row.user_id, date: keys.activityDate, timestamp: row.created_at, volts: 0 };
      entry.volts += Number(row.amount);
      genericDaily.set(dailyKey, entry);
    } else {
      excluded += 1;
    }
  }
  for (const [dailyKey, entry] of genericDaily) {
    const xp = Math.min(XP_CONFIG.limits.genericXpPerDay - (existingGenericXP.get(dailyKey) || 0),
      Math.floor(entry.volts / XP_CONFIG.limits.genericVoltsPerXp));
    if (xp > 0) candidates.push(event(entry.userId, xp, 'generic_volt',
      `backfill-generic:${entry.userId}:${entry.date}`, entry.timestamp,
      'historical_volt_day', entry.date, { eligibleVolts: entry.volts }));
  }

  const uniqueCandidates = [];
  const batchKeys = new Set();
  let duplicates = 0;
  candidates.sort((left, right) => left.activityAt - right.activityAt);
  for (const candidate of candidates) {
    if (!candidate.userId || candidate.activityAt <= 0) {
      dataIssues.push(`Invalid member or timestamp for ${candidate.idempotencyKey}.`);
      excluded += 1;
      continue;
    }
    if (existingKeys.has(candidate.idempotencyKey) || batchKeys.has(candidate.idempotencyKey)) {
      duplicates += 1;
      continue;
    }
    batchKeys.add(candidate.idempotencyKey);
    uniqueCandidates.push(candidate);
  }

  const projectedActive = new Map();
  activeDays.forEach((row) => {
    if (!projectedActive.has(row.userID)) projectedActive.set(row.userID, new Map());
    projectedActive.get(row.userID).set(row.activityDate, row);
  });
  uniqueCandidates.forEach((candidate) => {
    const keys = activityPeriodKeys(candidate.activityAt);
    if (!projectedActive.has(candidate.userId)) projectedActive.set(candidate.userId, new Map());
    projectedActive.get(candidate.userId).set(keys.activityDate, { ...keys });
  });
  const projectedBonuses = [];
  for (const [userId, days] of projectedActive) {
    const weeks = new Map();
    const months = new Map();
    for (const day of days.values()) {
      weeks.set(day.weekKey, (weeks.get(day.weekKey) || 0) + 1);
      months.set(day.monthKey, (months.get(day.monthKey) || 0) + 1);
    }
    weeks.forEach((count, weekKey) => {
      const key = `weekly-consistency:${userId}:${weekKey}`;
      if (count >= XP_CONFIG.limits.weeklyActiveDays && !existingKeys.has(key)) {
        projectedBonuses.push({ userId, source: 'weekly_consistency', amount: XP_CONFIG.rewards.weeklyConsistency });
      }
    });
    months.forEach((count, monthKey) => {
      const key = `monthly-consistency:${userId}:${monthKey}`;
      if (count >= XP_CONFIG.limits.monthlyActiveDays && !existingKeys.has(key)) {
        projectedBonuses.push({ userId, source: 'monthly_consistency', amount: XP_CONFIG.rewards.monthlyConsistency });
      }
    });
  }

  const bySource = new Map();
  [...uniqueCandidates, ...projectedBonuses].forEach((entry) => bySource.set(entry.source, (bySource.get(entry.source) || 0) + entry.amount));
  const projectedTotals = new Map(totals.map((row) => [row.userID, Number(row.xp)]));
  [...uniqueCandidates, ...projectedBonuses].forEach((entry) => projectedTotals.set(entry.userId, (projectedTotals.get(entry.userId) || 0) + entry.amount));
  const levelDistribution = new Map();
  projectedTotals.forEach((xp) => {
    const level = calculateProgression(xp).level;
    levelDistribution.set(level, (levelDistribution.get(level) || 0) + 1);
  });
  const leaders = [...projectedTotals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)
    .map(([userId, xp]) => ({ userId, xp, level: calculateProgression(xp).level }));

  const report = {
    mode: apply ? 'apply' : 'dry-run',
    database: dbPath,
    cutoff: parsedCutoff,
    earliestEligibleActivityAt: candidates.find((candidate) => candidate.userId && candidate.activityAt > 0)?.activityAt ?? null,
    analyticsCollectionStartedAt: Number(meta?.value || 0) || null,
    eligibleMembers: new Set(uniqueCandidates.map((entry) => entry.userId)).size,
    historicalActivityRecords: uniqueCandidates.length,
    xpBySource: Object.fromEntries([...bySource.entries()].sort()),
    duplicates,
    excluded,
    projectedLevelDistribution: Object.fromEntries([...levelDistribution.entries()].sort((a, b) => a[0] - b[0])),
    highestProjectedMembers: leaders,
    dataQualityIssues: dataIssues,
  };
  console.log(JSON.stringify(report, null, 2));

  if (apply) {
    await initializeProgression(db);
    await run("INSERT INTO xp_config(key, value) VALUES ('historical_backfill_cutoff', ?) ON CONFLICT(key) DO NOTHING", [parsedCutoff]);
    const fixed = await get("SELECT value FROM xp_config WHERE key = 'historical_backfill_cutoff'");
    if (fixed.value !== parsedCutoff) throw new Error(`Another backfill selected cutoff ${fixed.value}.`);
    let awarded = 0;
    for (const candidate of uniqueCandidates) {
      const result = await awardXP(db, candidate);
      if (result.awarded) awarded += 1;
    }
    console.log(`Applied ${awarded} historical XP records. Consistency bonuses were calculated automatically.`);
  } else {
    console.log('Dry run only. Re-run with --apply and the same cutoff to write these records.');
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(close);
