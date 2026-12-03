'use strict';

const crypto = require('crypto');
const { getZonedParts } = require('./utils/voiceRewardWindow');

const TIME_ZONE = process.env.XP_TIME_ZONE || 'America/New_York';

function envInteger(name, fallback, minimum = 0) {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value >= minimum ? value : fallback;
}

const XP_CONFIG = Object.freeze({
  timeZone: TIME_ZONE,
  rewards: Object.freeze({
    firstMessage: envInteger('XP_FIRST_MESSAGE', 10),
    message: envInteger('XP_MESSAGE', 2),
    reaction: envInteger('XP_REACTION', 5),
    daoCall: envInteger('XP_DAO_CALL', 100),
    quest: envInteger('XP_QUEST', 50),
    xQuest: envInteger('XP_X_QUEST', 20),
    weeklyConsistency: envInteger('XP_WEEKLY_CONSISTENCY', 50),
    monthlyConsistency: envInteger('XP_MONTHLY_CONSISTENCY', 150),
  }),
  limits: Object.freeze({
    messagesPerDay: envInteger('XP_MESSAGE_DAILY_LIMIT', 15, 1),
    weeklyActiveDays: envInteger('XP_WEEKLY_ACTIVE_DAYS', 5, 1),
    monthlyActiveDays: envInteger('XP_MONTHLY_ACTIVE_DAYS', 20, 1),
    genericVoltsPerXp: envInteger('XP_GENERIC_VOLTS_PER_XP', 4, 1),
    genericXpPerDay: envInteger('XP_GENERIC_DAILY_LIMIT', 25, 1),
  }),
  genericVoltSources: Object.freeze(
    (process.env.XP_GENERIC_VOLT_SOURCES || 'community_reward')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)
  ),
  milestones: Object.freeze([
    { level: 1, title: 'Initiate' },
    { level: 5, title: 'Scout' },
    { level: 10, title: 'Explorer' },
    { level: 15, title: 'Operator' },
    { level: 20, title: 'Veteran' },
    { level: 30, title: 'Vanguard' },
    { level: 40, title: 'Guardian' },
    { level: 50, title: 'Commander' },
    { level: 75, title: 'Solar Elite' },
    { level: 100, title: 'Ascended' },
  ]),
});

function requiredXP(level) {
  const normalized = Math.max(1, Math.floor(Number(level) || 1));
  return 50 * normalized * (normalized - 1);
}

function levelForXP(lifetimeXP) {
  const xp = Math.max(0, Math.floor(Number(lifetimeXP) || 0));
  // Solve 50L(L-1) <= XP, then correct around floating-point boundaries.
  let level = Math.max(1, Math.floor((1 + Math.sqrt(1 + (xp / 12.5))) / 2));
  while (requiredXP(level + 1) <= xp) level += 1;
  while (requiredXP(level) > xp) level -= 1;
  return level;
}

function milestoneForLevel(level) {
  let current = XP_CONFIG.milestones[0];
  for (const milestone of XP_CONFIG.milestones) {
    if (milestone.level > level) break;
    current = milestone;
  }
  return current;
}

function nextMilestoneForLevel(level) {
  return XP_CONFIG.milestones.find((milestone) => milestone.level > level) || null;
}

function calculateProgression(lifetimeXP) {
  const xp = Math.max(0, Math.floor(Number(lifetimeXP) || 0));
  const level = levelForXP(xp);
  const currentLevelXP = requiredXP(level);
  const nextLevelXP = requiredXP(level + 1);
  const withinLevelXP = xp - currentLevelXP;
  const levelSpan = nextLevelXP - currentLevelXP;
  const milestone = milestoneForLevel(level);
  return {
    level,
    lifetimeXP: xp,
    currentLevelXP,
    nextLevelXP,
    withinLevelXP,
    xpRemaining: nextLevelXP - xp,
    progressPercent: levelSpan ? Number(((withinLevelXP / levelSpan) * 100).toFixed(2)) : 0,
    title: milestone.title,
    milestoneLevel: milestone.level,
    nextMilestone: nextMilestoneForLevel(level),
  };
}

function pad(value) {
  return String(value).padStart(2, '0');
}

function activityPeriodKeys(timestamp = Math.floor(Date.now() / 1000)) {
  const seconds = Math.floor(Number(timestamp));
  if (!Number.isFinite(seconds) || seconds <= 0) throw new Error('A valid activity timestamp is required.');
  const parts = getZonedParts(new Date(seconds * 1000), TIME_ZONE);
  const activityDate = `${parts.year}-${pad(parts.month)}-${pad(parts.day)}`;
  const localDate = new Date(Date.UTC(parts.year, parts.month - 1, parts.day));
  const dayFromMonday = (localDate.getUTCDay() + 6) % 7;
  localDate.setUTCDate(localDate.getUTCDate() - dayFromMonday);
  const weekKey = `${localDate.getUTCFullYear()}-${pad(localDate.getUTCMonth() + 1)}-${pad(localDate.getUTCDate())}`;
  return { activityDate, weekKey, monthKey: `${parts.year}-${pad(parts.month)}` };
}

function dbRun(db, sql, params = []) {
  return new Promise((resolve, reject) => db.run(sql, params, function callback(error) {
    if (error) reject(error);
    else resolve({ changes: this.changes || 0, lastID: this.lastID });
  }));
}

function dbGet(db, sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, row) => {
    if (error) reject(error);
    else resolve(row || null);
  }));
}

function dbAll(db, sql, params = []) {
  return new Promise((resolve, reject) => db.all(sql, params, (error, rows) => {
    if (error) reject(error);
    else resolve(rows || []);
  }));
}

const initialization = new WeakMap();

function initializeProgression(db) {
  if (initialization.has(db)) return initialization.get(db);
  if (typeof db.configure === 'function') db.configure('busyTimeout', envInteger('SQLITE_BUSY_TIMEOUT_MS', 5000, 1));
  const promise = new Promise((resolve, reject) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS xp_config (
        key TEXT PRIMARY KEY,
        value INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS xp_events (
        event_id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id TEXT NOT NULL,
        amount INTEGER NOT NULL CHECK(amount != 0),
        source TEXT NOT NULL,
        idempotency_key TEXT NOT NULL UNIQUE,
        activity_at INTEGER NOT NULL,
        awarded_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now')),
        activity_date TEXT,
        week_key TEXT,
        month_key TEXT,
        qualifies_active_day INTEGER NOT NULL DEFAULT 0 CHECK(qualifies_active_day IN (0, 1)),
        reference_type TEXT,
        reference_id TEXT,
        metadata TEXT,
        administrator_id TEXT,
        reason TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_xp_events_user_time ON xp_events(user_id, activity_at DESC);
      CREATE INDEX IF NOT EXISTS idx_xp_events_time_source ON xp_events(activity_at, source);
      CREATE INDEX IF NOT EXISTS idx_xp_events_user_date_source ON xp_events(user_id, activity_date, source);
      CREATE TRIGGER IF NOT EXISTS xp_events_prevent_negative_total
      BEFORE INSERT ON xp_events
      WHEN NEW.amount < 0 AND
        COALESCE((SELECT SUM(amount) FROM xp_events WHERE user_id = NEW.user_id), 0) + NEW.amount < 0
      BEGIN
        SELECT RAISE(ABORT, 'XP adjustment would reduce lifetime XP below zero');
      END;
      CREATE TABLE IF NOT EXISTS xp_active_days (
        user_id TEXT NOT NULL,
        activity_date TEXT NOT NULL,
        week_key TEXT NOT NULL,
        month_key TEXT NOT NULL,
        first_activity_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, activity_date)
      );
      CREATE INDEX IF NOT EXISTS idx_xp_active_days_week ON xp_active_days(user_id, week_key);
      CREATE INDEX IF NOT EXISTS idx_xp_active_days_month ON xp_active_days(user_id, month_key);
      CREATE TABLE IF NOT EXISTS xp_eligible_volt_events (
        idempotency_key TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        source TEXT NOT NULL,
        volts INTEGER NOT NULL CHECK(volts > 0),
        activity_at INTEGER NOT NULL,
        activity_date TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
      );
      CREATE INDEX IF NOT EXISTS idx_xp_eligible_volts_day ON xp_eligible_volt_events(user_id, activity_date);
      CREATE TRIGGER IF NOT EXISTS xp_events_record_active_day
      AFTER INSERT ON xp_events
      WHEN NEW.qualifies_active_day = 1
      BEGIN
        INSERT OR IGNORE INTO xp_active_days (
          user_id, activity_date, week_key, month_key, first_activity_at
        ) VALUES (
          NEW.user_id, NEW.activity_date, NEW.week_key, NEW.month_key, NEW.activity_at
        );
      END;
      CREATE TRIGGER IF NOT EXISTS xp_active_days_consistency
      AFTER INSERT ON xp_active_days
      BEGIN
        INSERT OR IGNORE INTO xp_events (
          user_id, amount, source, idempotency_key, activity_at, activity_date,
          week_key, month_key, qualifies_active_day, reference_type, reference_id
        )
        SELECT NEW.user_id, value, 'weekly_consistency',
               'weekly-consistency:' || NEW.user_id || ':' || NEW.week_key,
               NEW.first_activity_at, NEW.activity_date, NEW.week_key, NEW.month_key, 0,
               'calendar_week', NEW.week_key
          FROM xp_config
         WHERE key = 'weekly_consistency_xp'
           AND (SELECT COUNT(*) FROM xp_active_days
                WHERE user_id = NEW.user_id AND week_key = NEW.week_key) =
               (SELECT value FROM xp_config WHERE key = 'weekly_active_days');
        INSERT OR IGNORE INTO xp_events (
          user_id, amount, source, idempotency_key, activity_at, activity_date,
          week_key, month_key, qualifies_active_day, reference_type, reference_id
        )
        SELECT NEW.user_id, value, 'monthly_consistency',
               'monthly-consistency:' || NEW.user_id || ':' || NEW.month_key,
               NEW.first_activity_at, NEW.activity_date, NEW.week_key, NEW.month_key, 0,
               'calendar_month', NEW.month_key
          FROM xp_config
         WHERE key = 'monthly_consistency_xp'
           AND (SELECT COUNT(*) FROM xp_active_days
                WHERE user_id = NEW.user_id AND month_key = NEW.month_key) =
               (SELECT value FROM xp_config WHERE key = 'monthly_active_days');
      END;
    `, async (error) => {
      if (error) return reject(error);
      try {
        const entries = [
          ['weekly_consistency_xp', XP_CONFIG.rewards.weeklyConsistency],
          ['monthly_consistency_xp', XP_CONFIG.rewards.monthlyConsistency],
          ['weekly_active_days', XP_CONFIG.limits.weeklyActiveDays],
          ['monthly_active_days', XP_CONFIG.limits.monthlyActiveDays],
        ];
        for (const entry of entries) {
          await dbRun(db, `INSERT INTO xp_config(key, value) VALUES (?, ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value`, entry);
        }
        resolve();
      } catch (configError) {
        reject(configError);
      }
    });
  });
  initialization.set(db, promise);
  return promise;
}

function normalizeEvent(event) {
  const userId = String(event.userId || '').trim();
  const amount = Math.trunc(Number(event.amount));
  const source = String(event.source || '').trim();
  const idempotencyKey = String(event.idempotencyKey || '').trim();
  const activityAt = Math.floor(Number(event.activityAt || Date.now() / 1000));
  if (!userId || !source || !idempotencyKey || !Number.isInteger(amount) || amount === 0) {
    throw new Error('XP event requires userId, non-zero integer amount, source, and idempotencyKey.');
  }
  if (!Number.isFinite(activityAt) || activityAt <= 0) throw new Error('Invalid XP activity timestamp.');
  const qualifiesActiveDay = event.qualifiesActiveDay === true;
  const keys = activityPeriodKeys(activityAt);
  return {
    userId, amount, source, idempotencyKey, activityAt,
    awardedAt: Math.floor(Number(event.awardedAt || Date.now() / 1000)),
    ...keys,
    qualifiesActiveDay,
    referenceType: event.referenceType ? String(event.referenceType) : null,
    referenceId: event.referenceId === undefined || event.referenceId === null ? null : String(event.referenceId),
    metadata: event.metadata === undefined ? null : JSON.stringify(event.metadata),
    administratorId: event.administratorId ? String(event.administratorId) : null,
    reason: event.reason ? String(event.reason).trim() : null,
  };
}

const INSERT_EVENT_SQL = `INSERT OR IGNORE INTO xp_events (
  user_id, amount, source, idempotency_key, activity_at, awarded_at,
  activity_date, week_key, month_key, qualifies_active_day,
  reference_type, reference_id, metadata, administrator_id, reason
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;

function eventParams(event) {
  return [event.userId, event.amount, event.source, event.idempotencyKey,
    event.activityAt, event.awardedAt, event.activityDate, event.weekKey, event.monthKey,
    event.qualifiesActiveDay ? 1 : 0, event.referenceType, event.referenceId,
    event.metadata, event.administratorId, event.reason];
}

function insertXPEvent(db, event, callback) {
  let normalized;
  try {
    normalized = normalizeEvent(event);
  } catch (error) {
    if (callback) return callback(error);
    throw error;
  }
  return db.run(INSERT_EVENT_SQL, eventParams(normalized), function onInsert(error) {
    if (callback) callback(error, { awarded: !error && this.changes === 1, eventId: this.lastID || null });
  });
}

async function awardXP(db, event) {
  await initializeProgression(db);
  const normalized = normalizeEvent(event);
  const result = await dbRun(db, INSERT_EVENT_SQL, eventParams(normalized));
  return { awarded: result.changes === 1, eventId: result.lastID || null };
}

async function awardCappedXP(db, event, dailyLimit) {
  await initializeProgression(db);
  const normalized = normalizeEvent(event);
  const limit = Math.max(1, Math.floor(Number(dailyLimit) || 1));
  const sql = `${INSERT_EVENT_SQL.replace(/\) VALUES \([\s\S]+$/, '')})
    SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
     WHERE (SELECT COUNT(*) FROM xp_events
            WHERE user_id = ? AND activity_date = ? AND source = ?) < ?`;
  const result = await dbRun(db, sql, [
    ...eventParams(normalized), normalized.userId, normalized.activityDate, normalized.source, limit,
  ]);
  return { awarded: result.changes === 1, eventId: result.lastID || null };
}

function isGenericVoltSource(source) {
  return XP_CONFIG.genericVoltSources.includes(String(source || '').trim());
}

async function awardGenericVoltXP(db, { userId, volts, source, idempotencyKey, activityAt }) {
  if (!isGenericVoltSource(source)) return { awarded: false, xp: 0, excluded: true };
  const amount = Math.floor(Number(volts));
  if (!userId || !Number.isInteger(amount) || amount <= 0 || !idempotencyKey) {
    throw new Error('Eligible Volt XP requires a positive amount and durable idempotency key.');
  }
  await initializeProgression(db);
  const timestamp = Math.floor(Number(activityAt || Date.now() / 1000));
  const keys = activityPeriodKeys(timestamp);
  await dbRun(db, 'BEGIN IMMEDIATE TRANSACTION');
  try {
    const recorded = await dbRun(db, `INSERT OR IGNORE INTO xp_eligible_volt_events
      (idempotency_key, user_id, source, volts, activity_at, activity_date)
      VALUES (?, ?, ?, ?, ?, ?)`, [String(idempotencyKey), String(userId), String(source), amount, timestamp, keys.activityDate]);
    if (!recorded.changes) {
      await dbRun(db, 'COMMIT');
      return { awarded: false, xp: 0, duplicate: true };
    }
    const totals = await dbGet(db, `SELECT
      COALESCE(SUM(volts), 0) AS volts,
      COALESCE((SELECT SUM(amount) FROM xp_events
        WHERE user_id = ? AND activity_date = ? AND source = 'generic_volt'), 0) AS awarded
      FROM xp_eligible_volt_events WHERE user_id = ? AND activity_date = ?`,
    [userId, keys.activityDate, userId, keys.activityDate]);
    const target = Math.min(XP_CONFIG.limits.genericXpPerDay,
      Math.floor(Number(totals.volts) / XP_CONFIG.limits.genericVoltsPerXp));
    const delta = Math.max(0, target - Number(totals.awarded));
    if (delta > 0) {
      await dbRun(db, INSERT_EVENT_SQL, eventParams(normalizeEvent({
        userId, amount: delta, source: 'generic_volt',
        idempotencyKey: `generic-volt:${idempotencyKey}`,
        activityAt: timestamp, qualifiesActiveDay: true,
        referenceType: 'volt_reward', referenceId: idempotencyKey,
        metadata: { voltSource: source, volts: amount },
      })));
    }
    await dbRun(db, 'COMMIT');
    return { awarded: delta > 0, xp: delta };
  } catch (error) {
    await dbRun(db, 'ROLLBACK').catch(() => {});
    throw error;
  }
}

function dateOrdinal(dateKey) {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  return Math.floor(Date.UTC(year, month - 1, day) / 86400000);
}

function streaksFromDates(dateKeys, todayKey) {
  const ordinals = [...new Set(dateKeys)].map(dateOrdinal).sort((a, b) => a - b);
  let longest = 0;
  let run = 0;
  let previous = null;
  for (const day of ordinals) {
    run = previous !== null && day === previous + 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    previous = day;
  }
  const today = dateOrdinal(todayKey);
  const finalDay = ordinals[ordinals.length - 1];
  let current = 0;
  if (finalDay === today || finalDay === today - 1) {
    current = 1;
    for (let index = ordinals.length - 2; index >= 0; index -= 1) {
      if (ordinals[index] !== ordinals[index + 1] - 1) break;
      current += 1;
    }
  }
  return { current, longest };
}

async function getMemberProgression(db, userId, now = Math.floor(Date.now() / 1000)) {
  await initializeProgression(db);
  const id = String(userId);
  const keys = activityPeriodKeys(now);
  const [total, periods, sources, recent, dates, earnedMilestones] = await Promise.all([
    dbGet(db, 'SELECT COALESCE(SUM(amount), 0) AS xp FROM xp_events WHERE user_id = ?', [id]),
    dbGet(db, `SELECT
      COALESCE(SUM(CASE WHEN activity_date = ? THEN amount ELSE 0 END), 0) AS today,
      COALESCE(SUM(CASE WHEN week_key = ? THEN amount ELSE 0 END), 0) AS week,
      COALESCE(SUM(CASE WHEN month_key = ? THEN amount ELSE 0 END), 0) AS month
      FROM xp_events WHERE user_id = ?`, [keys.activityDate, keys.weekKey, keys.monthKey, id]),
    dbAll(db, 'SELECT source, SUM(amount) AS xp FROM xp_events WHERE user_id = ? GROUP BY source ORDER BY xp DESC', [id]),
    dbAll(db, `SELECT event_id AS eventId, amount, source, activity_at AS activityAt,
      reference_type AS referenceType, reference_id AS referenceId
      FROM xp_events WHERE user_id = ? ORDER BY activity_at DESC, event_id DESC LIMIT 15`, [id]),
    dbAll(db, 'SELECT activity_date AS activityDate FROM xp_active_days WHERE user_id = ? ORDER BY activity_date', [id]),
    dbGet(db, `SELECT
      SUM(CASE WHEN source = 'weekly_consistency' THEN 1 ELSE 0 END) AS weekly,
      SUM(CASE WHEN source = 'monthly_consistency' THEN 1 ELSE 0 END) AS monthly
      FROM xp_events WHERE user_id = ?`, [id]),
  ]);
  const activeDates = dates.map((row) => row.activityDate);
  const streaks = streaksFromDates(activeDates, keys.activityDate);
  const weekActiveDays = activeDates.filter((date) => activityPeriodKeys(
    Math.floor(Date.UTC(...date.split('-').map((value, index) => index === 1 ? Number(value) - 1 : Number(value))) / 1000) + 43200
  ).weekKey === keys.weekKey).length;
  const monthActiveDays = activeDates.filter((date) => date.startsWith(`${keys.monthKey}-`)).length;
  return {
    ...calculateProgression(total?.xp || 0),
    earned: { today: Number(periods?.today || 0), week: Number(periods?.week || 0), month: Number(periods?.month || 0) },
    breakdown: sources.map((row) => ({ source: row.source, xp: Number(row.xp) })),
    recent: recent.map((row) => ({ ...row, amount: Number(row.amount), activityAt: Number(row.activityAt) })),
    activity: {
      lifetimeActiveDays: activeDates.length,
      weekActiveDays,
      monthActiveDays,
      currentStreak: streaks.current,
      longestStreak: streaks.longest,
      weeklyGoal: XP_CONFIG.limits.weeklyActiveDays,
      monthlyGoal: XP_CONFIG.limits.monthlyActiveDays,
      weeklyMilestonesEarned: Number(earnedMilestones?.weekly || 0),
      monthlyMilestonesEarned: Number(earnedMilestones?.monthly || 0),
    },
  };
}

async function getProgressionLeaderboard(db, mode = 'lifetime', limit = 25, offset = 0, now = Math.floor(Date.now() / 1000)) {
  await initializeProgression(db);
  const keys = activityPeriodKeys(now);
  const filters = {
    lifetime: { clause: '1 = 1', params: [] },
    week: { clause: 'x.week_key = ?', params: [keys.weekKey] },
    month: { clause: 'x.month_key = ?', params: [keys.monthKey] },
  };
  const selected = filters[mode] || filters.lifetime;
  const rows = await dbAll(db, `SELECT x.user_id AS userID, SUM(x.amount) AS rankedXP,
      (SELECT COALESCE(SUM(all_x.amount), 0) FROM xp_events all_x WHERE all_x.user_id = x.user_id) AS lifetimeXP,
      e.username
    FROM xp_events x LEFT JOIN economy e ON e.userID = x.user_id
    WHERE ${selected.clause}
    GROUP BY x.user_id, e.username HAVING rankedXP > 0
    ORDER BY rankedXP DESC, lifetimeXP DESC, x.user_id ASC LIMIT ? OFFSET ?`,
  [...selected.params, Math.min(100, Math.max(1, Number(limit) || 25)), Math.max(0, Number(offset) || 0)]);
  return rows.map((row) => ({
    userID: row.userID,
    username: row.username || null,
    rankedXP: Number(row.rankedXP),
    ...calculateProgression(row.lifetimeXP),
  }));
}

async function getAdminProgressionAnalytics(db, since, until) {
  await initializeProgression(db);
  const [period, sources, memberTotals, topRows, orderedEvents] = await Promise.all([
    dbGet(db, `SELECT COALESCE(SUM(amount), 0) AS totalXP,
      COUNT(DISTINCT user_id) AS activeMembers,
      COUNT(DISTINCT CASE WHEN source = 'weekly_consistency' THEN user_id END) AS weeklyCompletions,
      COUNT(DISTINCT CASE WHEN source = 'monthly_consistency' THEN user_id END) AS monthlyCompletions
      FROM xp_events WHERE activity_at >= ? AND activity_at < ?`, [since, until]),
    dbAll(db, `SELECT source, SUM(amount) AS xp FROM xp_events
      WHERE activity_at >= ? AND activity_at < ? GROUP BY source ORDER BY xp DESC`, [since, until]),
    dbAll(db, `SELECT members.userID, COALESCE(totals.lifetimeXP, 0) AS lifetimeXP
      FROM (
        SELECT userID FROM economy
        UNION SELECT user_id AS userID FROM xp_events
      ) members
      LEFT JOIN (
        SELECT user_id, SUM(amount) AS lifetimeXP FROM xp_events GROUP BY user_id
      ) totals ON totals.user_id = members.userID`),
    dbAll(db, `SELECT x.user_id AS userID, COALESCE(e.username, x.user_id) AS username,
      SUM(x.amount) AS xp FROM xp_events x LEFT JOIN economy e ON e.userID = x.user_id
      WHERE x.activity_at >= ? AND x.activity_at < ? GROUP BY x.user_id
      ORDER BY xp DESC LIMIT 10`, [since, until]),
    dbAll(db, `SELECT user_id AS userID, amount, activity_at AS activityAt, event_id AS eventId
      FROM xp_events ORDER BY user_id, activity_at, event_id`),
  ]);
  const distribution = new Map();
  let levelSum = 0;
  memberTotals.forEach((row) => {
    const level = levelForXP(row.lifetimeXP);
    levelSum += level;
    distribution.set(level, (distribution.get(level) || 0) + 1);
  });
  let levelsReached = 0;
  const membersReachingLevels = new Set();
  let activeUser = null;
  let runningXP = 0;
  let previousLevel = 1;
  for (const event of orderedEvents) {
    if (event.userID !== activeUser) {
      activeUser = event.userID;
      runningXP = 0;
      previousLevel = 1;
    }
    runningXP = Math.max(0, runningXP + Number(event.amount));
    const level = levelForXP(runningXP);
    if (Number(event.activityAt) >= since && Number(event.activityAt) < until && level > previousLevel) {
      levelsReached += level - previousLevel;
      membersReachingLevels.add(event.userID);
    }
    previousLevel = level;
  }
  const activeMembers = Number(period?.activeMembers || 0);
  return {
    totalXP: Number(period?.totalXP || 0),
    activeMembers,
    averageLevel: memberTotals.length ? Number((levelSum / memberTotals.length).toFixed(2)) : 1,
    levelsReached,
    membersReachingLevels: membersReachingLevels.size,
    sourceDistribution: sources.map((row) => ({ source: row.source, xp: Number(row.xp) })),
    levelDistribution: [...distribution.entries()].sort((a, b) => a[0] - b[0])
      .map(([level, members]) => ({ level, members })),
    topMembers: topRows.map((row) => ({ ...row, xp: Number(row.xp) })),
    consistencyRates: {
      weekly: activeMembers ? Number(((Number(period.weeklyCompletions) / activeMembers) * 100).toFixed(1)) : 0,
      monthly: activeMembers ? Number(((Number(period.monthlyCompletions) / activeMembers) * 100).toFixed(1)) : 0,
    },
  };
}

async function awardManualXP(db, { userId, amount, administratorId, reason, requestId }) {
  const normalizedReason = String(reason || '').trim();
  if (!administratorId || !normalizedReason) throw new Error('Administrator and reason are required.');
  const xp = Math.trunc(Number(amount));
  if (!Number.isInteger(xp) || xp === 0) throw new Error('Adjustment must be a non-zero whole number.');
  const current = await getMemberProgression(db, userId);
  if (current.lifetimeXP + xp < 0) throw new Error('Adjustment cannot reduce lifetime XP below zero.');
  return awardXP(db, {
    userId, amount: xp, source: 'admin_adjustment',
    idempotencyKey: `admin-xp:${requestId || crypto.randomUUID()}`,
    activityAt: Math.floor(Date.now() / 1000), qualifiesActiveDay: false,
    administratorId, reason: normalizedReason,
  });
}

module.exports = {
  XP_CONFIG,
  INSERT_EVENT_SQL,
  activityPeriodKeys,
  awardCappedXP,
  awardGenericVoltXP,
  awardManualXP,
  awardXP,
  calculateProgression,
  eventParams,
  getMemberProgression,
  getAdminProgressionAnalytics,
  getProgressionLeaderboard,
  initializeProgression,
  insertXPEvent,
  isGenericVoltSource,
  levelForXP,
  milestoneForLevel,
  nextMilestoneForLevel,
  normalizeEvent,
  requiredXP,
  streaksFromDates,
};
