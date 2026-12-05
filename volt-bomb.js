'use strict';

const { recordAnalyticsEvent } = require('./analytics');

const VOLT_BOMB_TRIGGER = 'record_volt_bomb_message';

function parsePositiveInteger(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function resolveVoltBombConfig(env = process.env) {
  const names = [
    'VOLT_BOMB_AMOUNT',
    'VOLT_BOMB_MIN_MESSAGES',
    'VOLT_BOMB_MAX_MESSAGES',
    'VOLT_BOMB_CATEGORY_ID',
  ];
  const configured = names.some((name) => String(env[name] || '').trim() !== '');
  if (!configured) return { enabled: false, reason: 'not configured' };

  const amount = parsePositiveInteger(env.VOLT_BOMB_AMOUNT);
  const minMessages = parsePositiveInteger(env.VOLT_BOMB_MIN_MESSAGES);
  const maxMessages = parsePositiveInteger(env.VOLT_BOMB_MAX_MESSAGES);
  if (!amount || !minMessages || !maxMessages) {
    return {
      enabled: false,
      reason: 'VOLT_BOMB_AMOUNT, VOLT_BOMB_MIN_MESSAGES, and VOLT_BOMB_MAX_MESSAGES must all be positive integers',
    };
  }
  if (minMessages > maxMessages) {
    return { enabled: false, reason: 'VOLT_BOMB_MIN_MESSAGES cannot exceed VOLT_BOMB_MAX_MESSAGES' };
  }

  const categoryId = String(env.VOLT_BOMB_CATEGORY_ID || '').trim();
  if (categoryId && !/^\d{17,20}$/.test(categoryId)) {
    return { enabled: false, reason: 'VOLT_BOMB_CATEGORY_ID must be a Discord category ID' };
  }

  return { enabled: true, amount, minMessages, maxMessages, categoryId: categoryId || null };
}

function isVoltBombChannel(channel, categoryId, fallbackChannelIds) {
  if (!categoryId) return fallbackChannelIds.includes(channel.id);

  const categoryParentId = channel.isThread() ? channel.parent?.parentId : channel.parentId;
  return categoryParentId === categoryId;
}

function randomInteger(min, max, random = Math.random) {
  const sample = Number(random());
  const boundedSample = Number.isFinite(sample) ? Math.min(Math.max(sample, 0), 0.9999999999999999) : 0;
  return min + Math.floor(boundedSample * (max - min + 1));
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) reject(error);
      else resolve(this);
    });
  });
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (error, row) => (error ? reject(error) : resolve(row)));
  });
}

function exec(db, sql) {
  return new Promise((resolve, reject) => {
    db.exec(sql, (error) => (error ? reject(error) : resolve()));
  });
}

function createVoltBombService(db, options = {}) {
  if (!db) throw new Error('A SQLite database is required for the Volt Bomb service.');
  const config = options.config || resolveVoltBombConfig();
  const random = options.random || Math.random;
  const analyticsRecorder = options.recordAnalytics || recordAnalyticsEvent;
  const databaseReady = options.databaseReady || Promise.resolve();

  const chooseTarget = () => randomInteger(config.minMessages, config.maxMessages, random);

  const ready = !config.enabled ? Promise.resolve() : (async () => {
    await databaseReady;
    await exec(db, `
      CREATE TABLE IF NOT EXISTS volt_bomb_state (
        singleton_id INTEGER PRIMARY KEY CHECK(singleton_id = 1),
        sequence_number INTEGER NOT NULL DEFAULT 1,
        message_count INTEGER NOT NULL DEFAULT 0 CHECK(message_count >= 0),
        target_messages INTEGER NOT NULL CHECK(target_messages > 0),
        updated_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
      );

      CREATE TABLE IF NOT EXISTS volt_bomb_messages (
        message_id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        reward_amount INTEGER NOT NULL,
        next_target INTEGER NOT NULL,
        created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
      );

      CREATE TABLE IF NOT EXISTS volt_bomb_awards (
        sequence_number INTEGER PRIMARY KEY,
        message_id TEXT NOT NULL UNIQUE,
        user_id TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        amount INTEGER NOT NULL CHECK(amount > 0),
        target_messages INTEGER NOT NULL,
        awarded_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
      );

      DROP TRIGGER IF EXISTS ${VOLT_BOMB_TRIGGER};
      CREATE TRIGGER ${VOLT_BOMB_TRIGGER}
      AFTER INSERT ON volt_bomb_messages
      BEGIN
        UPDATE volt_bomb_state
        SET message_count = message_count + 1,
            updated_at = NEW.created_at
        WHERE singleton_id = 1;

        INSERT INTO economy (userID, wallet)
        SELECT NEW.user_id, NEW.reward_amount
        FROM volt_bomb_state
        WHERE singleton_id = 1 AND message_count >= target_messages
        ON CONFLICT(userID) DO UPDATE
        SET wallet = COALESCE(wallet, 0) + excluded.wallet;

        INSERT INTO volt_bomb_awards
          (sequence_number, message_id, user_id, channel_id, amount, target_messages, awarded_at)
        SELECT sequence_number, NEW.message_id, NEW.user_id, NEW.channel_id,
               NEW.reward_amount, target_messages, NEW.created_at
        FROM volt_bomb_state
        WHERE singleton_id = 1 AND message_count >= target_messages;

        UPDATE volt_bomb_state
        SET sequence_number = sequence_number + 1,
            message_count = 0,
            target_messages = NEW.next_target,
            updated_at = NEW.created_at
        WHERE singleton_id = 1 AND message_count >= target_messages;

        DELETE FROM volt_bomb_messages
        WHERE message_id <> NEW.message_id
          AND EXISTS (
            SELECT 1 FROM volt_bomb_awards WHERE message_id = NEW.message_id
          );
      END;
    `);

    const initialTarget = chooseTarget();
    await run(db, `INSERT OR IGNORE INTO volt_bomb_state
      (singleton_id, sequence_number, message_count, target_messages)
      VALUES (1, 1, 0, ?)`, [initialTarget]);

    // If operators change the configured range and the armed target is no longer
    // valid, start a fresh sequence rather than firing at an out-of-range count.
    await run(db, `UPDATE volt_bomb_state
      SET sequence_number = sequence_number + 1,
          message_count = 0,
          target_messages = ?,
          updated_at = strftime('%s', 'now')
      WHERE singleton_id = 1
        AND (target_messages < ? OR target_messages > ?)`,
    [chooseTarget(), config.minMessages, config.maxMessages]);
  })();

  async function recordMessage({ messageId, userId, channelId, createdAt }) {
    if (!config.enabled) return { enabled: false, awarded: false };
    if (!messageId || !userId || !channelId) {
      throw new Error('Volt Bomb messages require messageId, userId, and channelId.');
    }
    await ready;

    const timestamp = Number.isFinite(Number(createdAt))
      ? Math.floor(Number(createdAt))
      : Math.floor(Date.now() / 1000);
    const insert = await run(db, `INSERT OR IGNORE INTO volt_bomb_messages
      (message_id, user_id, channel_id, reward_amount, next_target, created_at)
      VALUES (?, ?, ?, ?, ?, ?)`, [
      String(messageId), String(userId), String(channelId), config.amount, chooseTarget(), timestamp,
    ]);

    const state = await get(db, `SELECT sequence_number, message_count, target_messages
      FROM volt_bomb_state WHERE singleton_id = 1`);
    if (insert.changes === 0) {
      const previousAward = await get(db, `SELECT sequence_number, amount, target_messages
        FROM volt_bomb_awards WHERE message_id = ?`, [String(messageId)]);
      return {
        enabled: true,
        duplicate: true,
        awarded: Boolean(previousAward),
        award: previousAward || null,
        state,
      };
    }

    const award = await get(db, `SELECT sequence_number, amount, target_messages
      FROM volt_bomb_awards WHERE message_id = ?`, [String(messageId)]);
    if (award) {
      await analyticsRecorder(db, {
        uniqueKey: `volt-bomb:${messageId}`,
        eventType: 'earned',
        userId: String(userId),
        amount: award.amount,
        source: 'volt_bomb',
        createdAt: timestamp,
        metadata: {
          channelId: String(channelId),
          messageId: String(messageId),
          sequenceNumber: award.sequence_number,
          targetMessages: award.target_messages,
        },
      });
    }

    return { enabled: true, duplicate: false, awarded: Boolean(award), award: award || null, state };
  }

  return { config, ready, recordMessage };
}

module.exports = {
  createVoltBombService,
  isVoltBombChannel,
  randomInteger,
  resolveVoltBombConfig,
};
