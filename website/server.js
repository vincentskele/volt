// server.js
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const express = require('express');
const cors = require('cors');
const sqlite3 = require('sqlite3').verbose();
const fs = require('fs'); // Needed to read the console.json file
const multer = require("multer");
const { ChannelType, EmbedBuilder, REST, Routes } = require("discord.js");
const { points, formatCurrency } = require("../points");
const dbHelpers = require("../db");
const {
  postTitleGiveaway,
  readConfiguredTitles,
  validateTitleGiveawayPrize,
} = require('../commands/giveaway/title-giveaway');
const { initializeAnalytics, getTriviaAnalytics, getSpecialItemDistribution } = require('../analytics');
const { registerDirectMessages } = require('./direct-messages');
const { registerRpsChallenges } = require('./rps-challenges');
const { createRpsResults } = require('../utils/rpsResults');
const { sendChatPage, ensureChatColumn } = require('./chat-pagination');
const { resolveAnalyticsRange } = require('../analytics-range');
const { resolveAnnouncementChannels } = require('../announcement-config');
const { createWeeklyAnalyticsChart, normalizeSources, PALETTE } = require('../weekly-analytics-chart');
const {
  DEFAULT_TIME_ZONE,
  resolveReviewPeriod,
  resolveNextReviewSend,
  resolveCustomReviewSend,
  normalizeQueuedWeeklySend,
  buildReviewTemplate,
  refreshReviewMetrics,
} = require('../review-report');
const roboCheckAccountStore = require(path.resolve(__dirname, '..', '..', 'robo-check', 'src', 'accountStore.js'));

const SUBMISSION_EMBED_COLORS = {
  jobSubmission: 0x3b82f6,
  questComplete: 0x22c55e,
  itemRedemption: 0x8b5cf6,
  adminChange: 0xf59e0b,
};

const QUEST_SUBMISSION_CHANNEL_ID = process.env.QUEST_SUBMISSION_CHANNEL_ID || process.env.SUBMISSION_CHANNEL_ID;
const WEB_ADMIN_EDITS_CHANNEL_ID = process.env.WEB_ADMIN_EDITS_CHANNEL_ID || process.env.SUBMISSION_CHANNEL_ID;
const ITEM_REDEMPTION_CHANNEL_ID = process.env.ITEM_REDEMPTION_CHANNEL_ID || process.env.SUBMISSION_CHANNEL_ID;
const {
  channelIds: ANNOUNCEMENT_CHANNEL_IDS,
  defaultChannelId: DEFAULT_ANNOUNCEMENT_CHANNEL_ID,
} = resolveAnnouncementChannels();
const ANNOUNCEMENT_CHANNEL_ID_SET = new Set(ANNOUNCEMENT_CHANNEL_IDS);
const REVIEW_TIME_ZONE = process.env.REVIEW_TIME_ZONE || DEFAULT_TIME_ZONE;
const REVIEW_SEND_HOUR = Number.isInteger(Number(process.env.REVIEW_SEND_HOUR))
  ? Math.min(23, Math.max(0, Number(process.env.REVIEW_SEND_HOUR)))
  : 12;
const REVIEW_SEND_MINUTE = Number.isInteger(Number(process.env.REVIEW_SEND_MINUTE))
  ? Math.min(59, Math.max(0, Number(process.env.REVIEW_SEND_MINUTE)))
  : 0;
const REVIEW_SCHEDULE = { timeZone: REVIEW_TIME_ZONE, hour: REVIEW_SEND_HOUR, minute: REVIEW_SEND_MINUTE };
const X_SUBMISSION_ACTIONS = new Set(['posted', 'comment', 'retweet', 'like']);

function normalizeXSubmissionActions(value) {
  const requested = Array.isArray(value) ? value : [value];
  const normalized = requested.map((action) => String(action || '').trim().toLowerCase());
  if (!normalized.length || normalized.some((action) => !X_SUBMISSION_ACTIONS.has(action))) return [];
  return [...X_SUBMISSION_ACTIONS].filter((action) => normalized.includes(action));
}

function normalizeTweetUrl(value) {
  try {
    const url = new URL(String(value || '').trim());
    const hostname = url.hostname.toLowerCase().replace(/^www\./, '');
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    if (!['x.com', 'twitter.com'].includes(hostname)) return null;
    if (!/^\/[^/]+\/status\/\d+(?:\/|$)/i.test(url.pathname)) return null;
    url.search = '';
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

function getSolanaExplorerUrl(walletAddress) {
  if (!walletAddress) return null;
  return `https://solscan.io/account/${walletAddress}`;
}

function formatSolanaWalletMessage(walletAddress) {
  if (!walletAddress) return null;
  return `${walletAddress}`;
}



// Import the lightweight Discord client used for lookups from the web process.
const { client } = require('../info-bot'); 

const DISCORD_API_BASE = 'https://discord.com/api/v10';
const VOLT_BOT_TOKEN = process.env.TOKEN;

async function sendVoltBotMessage(channelId, { content, embeds = [], files = [] } = {}) {
  if (!VOLT_BOT_TOKEN) {
    throw new Error('Missing TOKEN in .env file.');
  }

  const url = `${DISCORD_API_BASE}/channels/${channelId}/messages`;
  const payloadEmbeds = embeds.map((embed) => (typeof embed?.toJSON === 'function' ? embed.toJSON() : embed));

  if (!files.length) {
    const response = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bot ${VOLT_BOT_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content, embeds: payloadEmbeds }),
    });

    if (!response.ok) {
      throw new Error(`Discord API message send failed (${response.status}): ${await response.text()}`);
    }

    return response.json();
  }

  const form = new FormData();
  form.append('payload_json', JSON.stringify({ content, embeds: payloadEmbeds }));

  for (let i = 0; i < files.length; i += 1) {
    const file = files[i];
    const buffer = file.buffer ? Buffer.from(file.buffer) : await fs.promises.readFile(file.path);
    form.append(`files[${i}]`, new Blob([buffer]), file.name);
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bot ${VOLT_BOT_TOKEN}`,
    },
    body: form,
  });

  if (!response.ok) {
    throw new Error(`Discord API message send failed (${response.status}): ${await response.text()}`);
  }

  return response.json();
}

async function addVoltBotReaction(channelId, messageId, emoji) {
  if (!VOLT_BOT_TOKEN) {
    throw new Error('Missing TOKEN in .env file.');
  }

  const response = await fetch(
    `${DISCORD_API_BASE}/channels/${channelId}/messages/${messageId}/reactions/${encodeURIComponent(emoji)}/@me`,
    {
      method: 'PUT',
      headers: {
        Authorization: `Bot ${VOLT_BOT_TOKEN}`,
      },
    }
  );

  if (!response.ok) {
    throw new Error(`Discord API reaction add failed (${response.status}): ${await response.text()}`);
  }
}

let announcementChannelCache = { expiresAt: 0, channels: [] };
async function getConfiguredAnnouncementChannels() {
  if (announcementChannelCache.expiresAt > Date.now()) return announcementChannelCache.channels;
  const channels = await Promise.all(ANNOUNCEMENT_CHANNEL_IDS.map(async (id) => {
    let channel = client.channels.cache.get(id);
    if (!channel && VOLT_BOT_TOKEN) {
      const response = await fetch(`${DISCORD_API_BASE}/channels/${id}`, {
        headers: { Authorization: `Bot ${VOLT_BOT_TOKEN}` },
        signal: AbortSignal.timeout(3000),
      }).catch(() => null);
      if (response?.ok) channel = await response.json();
    }
    const rawName = String(channel?.name || '').trim();
    return {
      id,
      name: rawName ? `#${rawName.replace(/^#/, '')}` : `Configured channel …${id.slice(-4)}`,
    };
  }));
  announcementChannelCache = { channels, expiresAt: Date.now() + (5 * 60 * 1000) };
  return channels;
}

function analyticsLabel(value) {
  return String(value || 'other').replaceAll('_', ' ').replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function buildWeeklyAnalyticsEmbed(period, rewardSources) {
  const entries = normalizeSources(rewardSources);
  const markers = ['🟩', '🟦', '🟪', '🟧', '🟥', '🔵', '🟨'];
  const breakdown = entries.length
    ? entries.map((entry, index) => `${markers[index % markers.length]} **${analyticsLabel(entry.source)}:** ${entry.amount.toLocaleString('en-US')} Volts`).join('\n')
    : 'No Volt rewards were recorded during this period.';
  return {
    title: 'Weekly analytics · Reward sources',
    description: `Period: <t:${period.since}:D> – <t:${Math.max(period.since, period.until - 1)}:D>\n\n${breakdown}`,
    color: 0x2dd4bf,
    image: { url: 'attachment://weekly-analytics.png' },
    footer: { text: 'Generated from the same period as this announcement' },
  };
}

const app = express();
const PORT = Number(process.env.SERVER_PORT) || 3000;


// Enable CORS and JSON parsing
app.use(cors());
app.use(express.json());

// Serve static files from "public"
app.use(express.static(path.join(__dirname, 'public')));

// Connect to SQLite database (adjust path as needed)
const dbPath = path.join(__dirname, '..', 'points.db');
const db = new sqlite3.Database(dbPath, (err) => {
  if (err) {
    console.error('Error connecting to SQLite DB:', err.message);
  } else {
    console.log(`Connected to SQLite database at ${dbPath}`);
  }
});
initializeAnalytics(db);

const reviewAnnouncementSchemaReady = new Promise((resolve, reject) => {
  const finish = (error) => {
    if (error) {
      console.error('❌ Error initializing review announcements:', error);
      reject(error);
    } else {
      console.log('✅ Review announcement queue is ready.');
      resolve();
    }
  };
  db.exec(
    `CREATE TABLE IF NOT EXISTS review_announcements (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK(type IN ('weekly', 'monthly')),
      period_since INTEGER NOT NULL,
      period_until INTEGER NOT NULL,
      content TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'queued' CHECK(status IN ('queued', 'sending', 'sent', 'failed')),
      scheduled_at INTEGER NOT NULL,
      custom_schedule INTEGER NOT NULL DEFAULT 0,
      channel_id TEXT,
      approved_by TEXT NOT NULL,
      approved_at INTEGER NOT NULL,
      sent_at INTEGER,
      message_id TEXT,
      last_error TEXT,
      created_at INTEGER DEFAULT (strftime('%s', 'now'))
    );
    CREATE TABLE IF NOT EXISTS review_drafts (
      type TEXT NOT NULL CHECK(type IN ('weekly', 'monthly')),
      slot INTEGER NOT NULL CHECK(slot BETWEEN 1 AND 3),
      content TEXT NOT NULL,
      period_since INTEGER,
      period_until INTEGER,
      scheduled_at INTEGER,
      saved_by TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (type, slot)
    );`,
    (err) => {
      if (err) return finish(err);
      db.all('PRAGMA table_info(review_announcements)', (infoError, columns) => {
        if (infoError) return finish(infoError);
        const missing = [];
        if (!columns.some((column) => column.name === 'custom_schedule')) {
          missing.push('ALTER TABLE review_announcements ADD COLUMN custom_schedule INTEGER NOT NULL DEFAULT 0');
        }
        if (!columns.some((column) => column.name === 'channel_id')) {
          missing.push('ALTER TABLE review_announcements ADD COLUMN channel_id TEXT');
        }
        const addNext = () => {
          const statement = missing.shift();
          if (statement) return db.run(statement, (alterError) => (alterError ? finish(alterError) : addNext()));
          if (!DEFAULT_ANNOUNCEMENT_CHANNEL_ID) return finish();
          return db.run(
            'UPDATE review_announcements SET channel_id = ? WHERE channel_id IS NULL',
            [DEFAULT_ANNOUNCEMENT_CHANNEL_ID],
            finish
          );
        };
        return addNext();
      });
    }
  );
});

// ✅ Admin/Quest submissions table (for pending review)
db.run(
  `CREATE TABLE IF NOT EXISTS job_submissions (
    submission_id INTEGER PRIMARY KEY AUTOINCREMENT,
    userID TEXT NOT NULL,
    jobID INTEGER,
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    image_url TEXT,
    status TEXT DEFAULT 'pending',
    created_at INTEGER DEFAULT (strftime('%s', 'now'))
  )`,
  (err) => {
    if (err) console.error('❌ Error creating job_submissions table:', err);
    else console.log('✅ Job submissions table is ready.');
  }
);

db.run(
  `CREATE TABLE IF NOT EXISTS x_quest_submissions (
    submission_id INTEGER PRIMARY KEY AUTOINCREMENT,
    userID TEXT NOT NULL,
    action TEXT NOT NULL,
    tweet_url TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    reward_amount INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER DEFAULT (strftime('%s', 'now')),
    completed_at INTEGER,
    completed_by TEXT
  )`,
  (err) => {
    if (err) console.error('❌ Error creating X quest submissions table:', err);
    else console.log('✅ X quest submissions table is ready.');
  }
);

db.run(
  `CREATE INDEX IF NOT EXISTS idx_x_quest_submissions_pending
   ON x_quest_submissions(status, userID, created_at)`,
  (err) => {
    if (err) console.error('❌ Error creating X quest submissions index:', err);
  }
);

// ✅ Job system tables (used by admin + quest list)
db.run(
  `CREATE TABLE IF NOT EXISTS joblist (
    jobID INTEGER PRIMARY KEY AUTOINCREMENT,
    description TEXT NOT NULL,
    cooldown_value INTEGER,
    cooldown_unit TEXT
  )`,
  (err) => {
    if (err) console.error('❌ Error creating joblist table:', err);
    else console.log('✅ Joblist table is ready.');
  }
);

db.run(
  `CREATE TABLE IF NOT EXISTS job_assignees (
    jobID INTEGER,
    userID TEXT,
    PRIMARY KEY(jobID, userID)
  )`,
  (err) => {
    if (err) console.error('❌ Error creating job_assignees table:', err);
    else console.log('✅ Job assignees table is ready.');
  }
);

// ✅ Item redemptions audit log
db.run(
  `CREATE TABLE IF NOT EXISTS item_redemptions (
    redemption_id INTEGER PRIMARY KEY AUTOINCREMENT,
    userID TEXT NOT NULL,
    user_tag TEXT,
    item_name TEXT NOT NULL,
    wallet_address TEXT NOT NULL,
    source TEXT NOT NULL,
    channel_name TEXT,
    channel_id TEXT,
    message_link TEXT,
    command_text TEXT,
    inventory_before INTEGER,
    inventory_after INTEGER,
    created_at INTEGER DEFAULT (strftime('%s', 'now'))
  )`,
  (err) => {
    if (err) console.error('❌ Error creating item_redemptions table:', err);
    else console.log('✅ Item redemptions table is ready.');
  }
);

// ✅ Simple Chat Messages table
const chatSchemaReady = new Promise((resolve) => db.exec(
  `CREATE TABLE IF NOT EXISTS chat_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    userID TEXT NOT NULL,
    username TEXT NOT NULL,
    message TEXT NOT NULL,
    is_admin INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT (strftime('%s', 'now'))
  );
  CREATE TABLE IF NOT EXISTS chat_message_removals (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_rooms (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    deleted_at INTEGER
  );
  CREATE UNIQUE INDEX IF NOT EXISTS active_chat_room_name
    ON chat_rooms (name COLLATE NOCASE) WHERE deleted_at IS NULL;`,
  (err) => {
    if (err) console.error('❌ Error creating chat_messages table:', err);
    else console.log('✅ Chat messages table is ready.');
    resolve(!err);
  }
)).then(async (ready) => {
  if (!ready) return false;
  await ensureChatColumn(db, 'chat_messages', 'room_id', 'INTEGER NOT NULL DEFAULT 0');
  await ensureChatColumn(db, 'chat_messages', 'reply_to', 'INTEGER');
  await ensureChatColumn(db, 'chat_message_removals', 'room_id', 'INTEGER NOT NULL DEFAULT 0');
  const exec = require('node:util').promisify(db.exec).bind(db);
  await exec(`
    CREATE INDEX IF NOT EXISTS chat_messages_by_room ON chat_messages (room_id, id);
    CREATE INDEX IF NOT EXISTS chat_removals_by_room ON chat_message_removals (room_id, id);
    CREATE TRIGGER IF NOT EXISTS record_chat_room_message_removal AFTER DELETE ON chat_messages
    BEGIN
      INSERT INTO chat_message_removals (message_id, room_id) VALUES (OLD.id, OLD.room_id);
    END;
    DROP TRIGGER IF EXISTS record_chat_message_removal;
  `);
  return true;
}).catch((error) => {
  console.error('Failed to initialize chat rooms:', error);
  return false;
});

// ✅ Chat presence table
db.run(
  `CREATE TABLE IF NOT EXISTS chat_presence (
    userID TEXT PRIMARY KEY,
    username TEXT NOT NULL,
    last_seen INTEGER NOT NULL
  )`,
  (err) => {
    if (err) console.error('❌ Error creating chat_presence table:', err);
    else console.log('✅ Chat presence table is ready.');
  }
);

db.all(`PRAGMA table_info(items)`, (err, columns) => {
  if (err) {
    console.error('❌ Error checking items schema:', err);
    return;
  }
  if (!Array.isArray(columns) || columns.length === 0) return;
  const hasIsHidden = columns.some((col) => col.name === 'isHidden');
  if (!hasIsHidden) {
    console.log("➕ Adding missing 'isHidden' column to items table...");
    db.run("ALTER TABLE items ADD COLUMN isHidden BOOLEAN DEFAULT 0", (alterErr) => {
      if (alterErr) console.error("❌ Error adding 'isHidden' column:", alterErr);
      else console.log("✅ 'isHidden' column added successfully.");
    });
  }
  const hasIsRedeemable = columns.some((col) => col.name === 'isRedeemable');
  if (!hasIsRedeemable) {
    console.log("➕ Adding missing 'isRedeemable' column to items table...");
    db.run("ALTER TABLE items ADD COLUMN isRedeemable BOOLEAN DEFAULT 1", (alterErr) => {
      if (alterErr) console.error("❌ Error adding 'isRedeemable' column:", alterErr);
      else console.log("✅ 'isRedeemable' column added successfully.");
    });
  }
});

function ensureJobSubmissionColumn(columnName, ddl) {
  return new Promise((resolve, reject) => {
    db.all(`PRAGMA table_info(job_submissions)`, (err, columns) => {
      if (err) {
        console.error('❌ Error checking job_submissions schema:', err);
        return reject(err);
      }
      const exists = columns.some((col) => col.name === columnName);
      if (exists) return resolve();

      db.run(`ALTER TABLE job_submissions ADD COLUMN ${ddl}`, (alterErr) => {
        if (alterErr) {
          console.error(`❌ Failed adding ${columnName} to job_submissions:`, alterErr);
          return reject(alterErr);
        }
        console.log(`✅ Added ${columnName} to job_submissions.`);
        return resolve();
      });
    });
  });
}

let jobSubmissionSchemaError = null;
const jobSubmissionSchemaReady = Promise.all([
  ensureJobSubmissionColumn('reward_amount', 'reward_amount INTEGER DEFAULT 0'),
  ensureJobSubmissionColumn('completed_at', 'completed_at INTEGER'),
  ensureJobSubmissionColumn('jobID', 'jobID INTEGER'),
  ensureJobSubmissionColumn('request_id', 'request_id TEXT'),
]).then(() => new Promise((resolve, reject) => {
  db.run(
    `CREATE UNIQUE INDEX IF NOT EXISTS idx_job_submissions_request_id
     ON job_submissions(request_id)
     WHERE request_id IS NOT NULL`,
    (err) => (err ? reject(err) : resolve())
  );
})).catch((err) => {
  jobSubmissionSchemaError = err;
  console.error('❌ Failed preparing quest-submission uniqueness safeguards:', err);
});

function ensureJoblistColumn(columnName, ddl) {
  db.all(`PRAGMA table_info(joblist)`, (err, columns) => {
    if (err) {
      console.error('❌ Error checking joblist schema:', err);
      return;
    }
    const exists = columns.some((col) => col.name === columnName);
    if (!exists) {
      db.run(`ALTER TABLE joblist ADD COLUMN ${ddl}`, (alterErr) => {
        if (alterErr) {
          console.error(`❌ Failed adding ${columnName} to joblist:`, alterErr);
        } else {
          console.log(`✅ Added ${columnName} to joblist.`);
        }
      });
    }
  });
}

ensureJoblistColumn('cooldown_value', 'cooldown_value INTEGER');
ensureJoblistColumn('cooldown_unit', 'cooldown_unit TEXT');

function normalizeCooldownInput(valueRaw, unitRaw) {
  const allowedUnits = new Set(['minute', 'hour', 'day', 'month']);
  const hasValue = valueRaw !== null && valueRaw !== undefined && valueRaw !== '';
  const hasUnit = unitRaw !== null && unitRaw !== undefined && String(unitRaw).trim() !== '';

  if (!hasValue && !hasUnit) {
    return { cooldownValue: null, cooldownUnit: null };
  }
  if (!hasValue) {
    throw new Error('Cooldown value is required when cooldown unit is set.');
  }
  const parsedValue = Number(valueRaw);
  if (!Number.isFinite(parsedValue) || parsedValue <= 0) {
    throw new Error('Cooldown value must be a positive number.');
  }
  if (!hasUnit) {
    throw new Error('Cooldown unit is required when cooldown value is set.');
  }
  const unit = String(unitRaw).trim().toLowerCase().replace(/s$/, '');
  if (!allowedUnits.has(unit)) {
    throw new Error('Cooldown unit must be minute, hour, day, or month.');
  }
  return { cooldownValue: Math.floor(parsedValue), cooldownUnit: unit };
}

const ROBO_CHECK_HOLDERS_PATH =
  process.env.ROBO_CHECK_HOLDERS_PATH ||
  path.resolve(__dirname, '..', '..', 'robo-check', 'src', 'data', 'holders.json');

const ROBO_CHECK_VERIFIED_PATH =
  process.env.ROBO_CHECK_VERIFIED_PATH ||
  path.resolve(__dirname, '..', '..', 'robo-check', 'src', 'data', 'verified.json');

function readRoboCheckHolders() {
  try {
    if (!fs.existsSync(ROBO_CHECK_HOLDERS_PATH)) {
      return [];
    }
    const raw = fs.readFileSync(ROBO_CHECK_HOLDERS_PATH, 'utf8');
    return raw ? JSON.parse(raw) : [];
  } catch (error) {
    console.error('❌ Error reading Robo-Check holders file:', error);
    return [];
  }
}

function readRoboCheckAccounts() {
  try {
    if (!fs.existsSync(ROBO_CHECK_VERIFIED_PATH)) {
      return new Map();
    }
    return roboCheckAccountStore.buildVerifiedAccountIndex(roboCheckAccountStore.readVerifiedEntries());
  } catch (error) {
    console.error('❌ Error reading Robo-Check verified file:', error);
    return new Map();
  }
}

function getPrimaryWalletAddressFromHolder(holder) {
  if (!holder) return null;
  const walletList = Array.isArray(holder.wallets) ? holder.wallets : [];
  const primaryWallet = walletList.find((wallet) => wallet?.isPrimary && wallet?.walletAddress);
  return primaryWallet?.walletAddress || holder.primaryWalletAddress || holder.walletAddress || null;
}

function buildResolvedRoboCheckHolder(holder, account = null, fallbackDiscordId = null) {
  const discordId = String(holder?.discordId || account?.discordId || fallbackDiscordId || '').trim();
  if (!discordId && !holder && !account) return null;

  const wallets = Array.isArray(account?.wallets) && account.wallets.length
    ? account.wallets
    : (Array.isArray(holder?.wallets) && holder.wallets.length
      ? holder.wallets
      : (getPrimaryWalletAddressFromHolder(holder)
        ? [{ walletAddress: getPrimaryWalletAddressFromHolder(holder), isPrimary: true }]
        : []));
  const walletAddress = account?.primaryWalletAddress || account?.walletAddress || getPrimaryWalletAddressFromHolder(holder);

  return {
    ...(holder || { discordId, tokens: [] }),
    discordId,
    walletAddress: walletAddress || null,
    primaryWalletAddress: walletAddress || null,
    wallets,
    walletCount: wallets.length,
    twitterHandle: account?.twitterHandle || holder?.twitterHandle || null,
  };
}

function buildRoboCheckHolderMap() {
  const holderMap = new Map();
  const accounts = readRoboCheckAccounts();
  readRoboCheckHolders().forEach((holder) => {
    const discordId = String(holder?.discordId || '').trim();
    if (!discordId) return;
    const resolvedHolder = buildResolvedRoboCheckHolder(holder, accounts.get(discordId), discordId);
    holderMap.set(discordId, resolvedHolder);
  });
  accounts.forEach((account, discordId) => {
    if (!holderMap.has(discordId)) {
      holderMap.set(discordId, buildResolvedRoboCheckHolder(null, account, discordId));
    }
  });
  return holderMap;
}

function normalizeWalletAddress(walletAddress) {
  return String(walletAddress || '').trim().toLowerCase();
}

function normalizeTwitterHandle(twitterHandle) {
  return String(twitterHandle || '').trim().replace(/^@+/, '').toLowerCase();
}

function normalizeProfileLookupValue(value) {
  return String(value || '')
    .trim()
    .replace(/^@+/, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function getEditDistance(left, right, maxDistance = 3) {
  const a = String(left || '');
  const b = String(right || '');
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;

  let previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    let rowMin = current[0];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost
      );
      rowMin = Math.min(rowMin, current[j]);
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    previous = current;
  }
  return previous[b.length];
}

function scoreProfileLookupCandidate(query, candidate) {
  const normalizedQuery = normalizeProfileLookupValue(query);
  const normalizedCandidate = normalizeProfileLookupValue(candidate);
  if (!normalizedQuery || !normalizedCandidate) return null;

  if (normalizedCandidate === normalizedQuery) return 0;
  if (normalizedCandidate.startsWith(normalizedQuery)) return 1;
  if (normalizedCandidate.includes(normalizedQuery)) return 2;
  if (normalizedQuery.includes(normalizedCandidate)) return 3;

  const distance = getEditDistance(normalizedQuery, normalizedCandidate, 2);
  if (distance <= 2) return 10 + distance;

  return null;
}

function findBestProfileLookupMatch(query, entries, getCandidateValue) {
  let bestEntry = null;
  let bestScore = null;
  let tied = false;

  (entries || []).forEach((entry) => {
    const score = scoreProfileLookupCandidate(query, getCandidateValue(entry));
    if (score === null) return;
    if (bestScore === null || score < bestScore) {
      bestEntry = entry;
      bestScore = score;
      tied = false;
      return;
    }
    if (score === bestScore) {
      tied = true;
    }
  });

  if (!bestEntry || tied) return null;
  return bestEntry;
}

function findHolderByDiscordId(discordId) {
  const normalizedDiscordId = String(discordId || '').trim();
  if (!normalizedDiscordId) return null;
  const holder = readRoboCheckHolders().find((entry) => String(entry?.discordId || '').trim() === normalizedDiscordId) || null;
  return buildResolvedRoboCheckHolder(holder, readRoboCheckAccounts().get(normalizedDiscordId), normalizedDiscordId);
}

function findHolderByWalletAddress(walletAddress) {
  const normalizedWallet = normalizeWalletAddress(walletAddress);
  if (!normalizedWallet) return null;
  const accountEntry = roboCheckAccountStore.findAccountByWalletAddress(normalizedWallet, roboCheckAccountStore.readVerifiedEntries());
  if (accountEntry) {
    return findHolderByDiscordId(accountEntry.discordId);
  }

  const holder = readRoboCheckHolders().find((entry) => {
    if (normalizeWalletAddress(entry?.walletAddress) === normalizedWallet) return true;
    if (normalizeWalletAddress(entry?.primaryWalletAddress) === normalizedWallet) return true;
    return Array.isArray(entry?.wallets) && entry.wallets.some(
      (wallet) => normalizeWalletAddress(wallet?.walletAddress) === normalizedWallet
    );
  }) || null;
  return holder ? buildResolvedRoboCheckHolder(holder, null, holder.discordId) : null;
}

function findHolderByTwitterHandle(twitterHandle) {
  const normalizedHandle = normalizeProfileLookupValue(twitterHandle);
  if (!normalizedHandle) return null;
  return findBestProfileLookupMatch(
    normalizedHandle,
    [...buildRoboCheckHolderMap().values()],
    (entry) => entry?.twitterHandle
  );
}

async function findHolderByUsername(username) {
  const normalizedUsername = normalizeProfileLookupValue(username);
  if (!normalizedUsername) return null;

  const rows = await dbAll(
    `SELECT userID, username FROM economy WHERE username IS NOT NULL AND username != ''`
  );
  const userRow = findBestProfileLookupMatch(
    normalizedUsername,
    rows,
    (entry) => entry?.username
  );
  if (!userRow?.userID) return null;

  return findHolderByDiscordId(userRow.userID) || buildResolvedRoboCheckHolder(null, null, userRow.userID) || { discordId: userRow.userID, tokens: [] };
}

async function getEconomyProfileDetails(discordId) {
  const normalizedDiscordId = String(discordId || '').trim();
  if (!normalizedDiscordId) return null;

  try {
    return await dbGet(
      `SELECT username,
              profile_about_me AS aboutMe,
              profile_specialties AS specialties,
              profile_location AS location
       FROM economy
       WHERE userID = ?`,
      [normalizedDiscordId]
    );
  } catch (error) {
    console.error(`Error loading profile details for ${normalizedDiscordId}:`, error);
    return null;
  }
}

async function mergeHolderWithProfileDetails(holder, fallbackDiscordId = null) {
  const discordId = String(holder?.discordId || fallbackDiscordId || '').trim();
  if (!discordId) return holder || null;

  const profileDetails = await getEconomyProfileDetails(discordId);
  if (!holder && !profileDetails) return null;

  return {
    ...(buildResolvedRoboCheckHolder(holder, readRoboCheckAccounts().get(discordId), discordId) || { discordId, tokens: [] }),
    username: profileDetails?.username || holder?.username || null,
    aboutMe: profileDetails?.aboutMe || holder?.aboutMe || holder?.about || holder?.about_me || holder?.bio || holder?.description || null,
    specialties: profileDetails?.specialties || holder?.specialties || holder?.specialty || holder?.skills || holder?.interests || null,
    location: profileDetails?.location || holder?.location || holder?.city || holder?.country || holder?.region || null,
  };
}

function normalizeVoltUsernameInput(value) {
  const normalizedValue = String(value || '').trim().replace(/\s+/g, ' ');
  if (!normalizedValue) {
    throw new Error('Display name is required.');
  }
  if (normalizedValue.length > 32) {
    throw new Error('Display name must be 32 characters or fewer.');
  }
  if (!/^[A-Za-z0-9._ -]+$/.test(normalizedValue)) {
    throw new Error('Display name can only use letters, numbers, spaces, periods, underscores, and hyphens.');
  }
  return normalizedValue;
}

function normalizeProfileDetailInput(value, maxLength) {
  const normalizedValue = String(value || '').trim().replace(/\s+/g, ' ');
  if (normalizedValue.length > maxLength) {
    throw new Error(`Profile field exceeds ${maxLength} characters.`);
  }
  return normalizedValue;
}



/**
 * Adds a user to a giveaway.
 * Ensures there are no duplicate entries.
 */
async function addGiveawayEntry(giveawayId, userId) {
  try {
    // Check if the user is already entered
    const existingEntry = await dbGet(
      `SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?`,
      [giveawayId, userId]
    );

    if (existingEntry) {
      console.log(`⚠️ User ${userId} already entered in giveaway ${giveawayId}. Skipping duplicate.`);
      return;
    }

    // Insert entry into giveaway_entries
    await dbRun(`INSERT INTO giveaway_entries (giveaway_id, user_id) VALUES (?, ?)`, [giveawayId, userId]);
    void dbHelpers.trackAnalyticsEvent({
      uniqueKey: `giveaway-entry:${giveawayId}:${userId}`,
      eventType: 'giveaway_entry', userId, source: 'giveaway',
      metadata: { giveawayId, channel: 'web' },
    });
    console.log(`✅ Added new giveaway entry for user ${userId} in giveaway ${giveawayId}`);
  } catch (error) {
    console.error(`❌ Error adding giveaway entry:`, error);
  }
}

/**
 * Helper: fetch a user’s Discord tag from their user ID.
 * If it fails, return something like "UnknownUser(1234)".
 */
async function resolveUsername(userId) {
  try {
    const user = await client.users.fetch(userId);
    return user.globalName || user.username || user.tag;
  } catch (err) {
    console.error(`Error fetching user for ID ${userId}: ${err.message}`);
    return `UnknownUser(${userId})`;
  }
}

function hasUsableProfileName(username, userId) {
  const normalizedName = String(username || '').trim();
  const normalizedId = String(userId || '').trim();
  return Boolean(normalizedName && normalizedName !== normalizedId && !/^\d{15,22}$/.test(normalizedName));
}

async function resolveAnalyticsNames(topMembers, recent, triviaWinners) {
  const profileNames = new Map();
  for (const member of topMembers) {
    if (hasUsableProfileName(member.username, member.userID)) {
      profileNames.set(String(member.userID), String(member.username).trim());
    }
  }

  const userIds = [...new Set(
    [...topMembers, ...recent, ...triviaWinners]
      .map((row) => String(row.userID || '').trim())
      .filter(Boolean)
  )];

  const missingProfileIds = userIds.filter((userId) => !profileNames.has(userId));
  if (missingProfileIds.length) {
    const placeholders = missingProfileIds.map(() => '?').join(',');
    const rows = await dbAll(
      `SELECT userID, username FROM economy WHERE userID IN (${placeholders})`,
      missingProfileIds
    );
    for (const row of rows) {
      if (hasUsableProfileName(row.username, row.userID)) {
        profileNames.set(String(row.userID), String(row.username).trim());
      }
    }
  }

  const resolvedNames = new Map(profileNames);
  await Promise.all(userIds.map(async (userId) => {
    if (resolvedNames.has(userId)) return;
    const discordName = await resolveUsername(userId);
    if (discordName && !discordName.startsWith('UnknownUser(')) {
      resolvedNames.set(userId, discordName);
    }
  }));

  const addDisplayName = (row) => ({
    ...row,
    displayName: resolvedNames.get(String(row.userID || '')) || String(row.userID || 'System'),
  });
  return {
    topMembers: topMembers.map(addDisplayName),
    recent: recent.map(addDisplayName),
    triviaWinners: triviaWinners.map(addDisplayName),
  };
}

/**
 * Helper: fetch Discord user info (username, tag, avatar URL).
 */
async function fetchDiscordUserInfo(userId) {
  try {
    const user = await client.users.fetch(userId);
    if (!user) return null;
    return {
      userId: user.id,
      username: user.username,
      tag: user.tag,
      avatarUrl: user.displayAvatarURL({ extension: 'png', size: 128 }),
    };
  } catch (err) {
    console.error(`Error fetching Discord user info for ID ${userId}: ${err.message}`);
    return null;
  }
}

/**
 * GET /api/leaderboard
 * Return top users by wallet balance, plus userTag in place of userID.
 */
app.get('/api/leaderboard', async (req, res) => {
  try {
    const requestedMode = String(req.query.mode || 'volts').toLowerCase();
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 10));
    const offset = Math.max(0, Number(req.query.offset) || 0);
    if (requestedMode === 'volts') {
      const rows = await dbAll(
        `SELECT userID, COALESCE(wallet, 0) AS wallet,
                COALESCE(wallet, 0) AS totalBalance
         FROM economy ORDER BY totalBalance DESC LIMIT ? OFFSET ?`,
        [limit, offset]
      );
      const withTags = await Promise.all(rows.map(async (row) => {
        const [userTag, xp] = await Promise.all([
          resolveUsername(row.userID),
          dbHelpers.getMemberProgression(row.userID),
        ]);
        return { ...row, userTag, level: xp.level, title: xp.title, lifetimeXP: xp.lifetimeXP };
      }));
      return res.json(withTags);
    }
    const mode = ({ xp: 'lifetime', lifetime: 'lifetime', week: 'week', month: 'month' })[requestedMode];
    if (!mode) return res.status(400).json({ error: 'Invalid leaderboard mode.' });
    const rows = await dbHelpers.getProgressionLeaderboard(mode, limit, offset);
    const withTags = await Promise.all(rows.map(async (row) => ({
      ...row,
      userTag: row.username || await resolveUsername(row.userID),
    })));
    return res.json(withTags);
  } catch (err) {
    console.error('Error in /api/leaderboard route:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

app.get('/api/progression/:userId', authenticateToken, async (req, res) => {
  try {
    return res.json(await dbHelpers.getMemberProgression(req.params.userId));
  } catch (error) {
    console.error('Error loading member progression:', error);
    return res.status(500).json({ message: 'Failed to load member progression.' });
  }
});

/**
 * GET /api/admins
 * Return a list of admins from 'admins' table, with userID and userTag resolved.
 */
app.get('/api/admins', async (req, res) => {
  try {
    db.all(`SELECT userID FROM admins`, [], async (err, rows) => {
      if (err) {
        console.error('Error fetching admins:', err);
        return res.status(500).json({ error: 'Failed to fetch admins' });
      }
      const adminData = await Promise.all(
        rows.map(async (row) => {
          const userTag = await resolveUsername(row.userID);
          return { userID: row.userID, userTag };
        })
      );
      res.json(adminData);
    });
  } catch (err) {
    console.error('Error in /api/admins route:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/admin/check
 * Returns whether the current user is an admin.
 */
app.get('/api/admin/check', authenticateToken, async (req, res) => {
  try {
    const admin = await isAdmin(req.user?.userId);
    return res.json({ isAdmin: admin });
  } catch (err) {
    console.error('Error in /api/admin/check:', err);
    return res.status(500).json({ message: 'Failed to check admin.' });
  }
});

app.post('/api/admin/xp-adjustments', authenticateToken, requireAdmin, async (req, res) => {
  const userId = String(req.body?.userId || '').trim();
  const amount = Number(req.body?.amount);
  const reason = String(req.body?.reason || '').trim();
  const requestId = String(req.get('Idempotency-Key') || req.body?.requestId || '').trim();
  if (!/^\d{17,20}$/.test(userId)) return res.status(400).json({ message: 'A valid Discord user ID is required.' });
  if (!Number.isInteger(amount) || amount === 0) return res.status(400).json({ message: 'XP must be a non-zero whole number.' });
  if (!reason) return res.status(400).json({ message: 'A reason is required.' });
  if (!requestId || requestId.length > 200) return res.status(400).json({ message: 'A valid Idempotency-Key is required.' });
  try {
    const result = await dbHelpers.awardManualXP({
      userId,
      amount,
      reason,
      administratorId: String(req.user.userId),
      requestId,
    });
    const member = await dbHelpers.getMemberProgression(userId);
    return res.status(result.awarded ? 201 : 200).json({ ...result, progression: member });
  } catch (error) {
    return res.status(400).json({ message: error.message || 'Failed to adjust XP.' });
  }
});

/**
 * Read-only admin analytics. Historical audit tables remain the source of truth;
 * the append-only analytics journal fills gaps going forward.
 */
function getRewardSources({ since, until }) {
  return dbAll(
    `SELECT source, SUM(amount) AS amount FROM (
       SELECT 'quest' AS source, reward_amount AS amount FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?
       UNION ALL SELECT 'x_quest', reward_amount FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?
       UNION ALL SELECT 'dao_call', reward_amount FROM dao_call_attendance WHERE rewarded_at >= ? AND rewarded_at < ?
       UNION ALL SELECT source, amount FROM analytics_events
         WHERE event_type = 'earned' AND source NOT IN ('quest', 'x_quest', 'dao_call') AND created_at >= ? AND created_at < ?
     ) GROUP BY source ORDER BY amount DESC`,
    Array(4).fill([since, until]).flat()
  );
}

app.get('/api/admin/analytics', authenticateToken, requireAdmin, async (req, res) => {
  const now = Math.floor(Date.now() / 1000);
  let period;
  try {
    period = resolveAnalyticsRange(req.query, now);
  } catch (error) {
    return res.status(400).json({ message: error.message });
  }
  const { range, since, until } = period;

  try {
    const [balances, native, journal, redemptions, redemptionItems, activity, rewardSources, trendRows, topMembers, recent, meta, rafflePerformance, trivia, specialItems] = await Promise.all([
      dbGet(`SELECT COUNT(*) AS members, COALESCE(SUM(wallet), 0) AS circulation FROM economy`),
      dbGet(
        `SELECT
           (SELECT COALESCE(SUM(reward_amount), 0) FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?) AS questEarned,
           (SELECT COALESCE(SUM(reward_amount), 0) FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?) AS xQuestEarned,
           (SELECT COALESCE(SUM(reward_amount), 0) FROM dao_call_attendance WHERE rewarded_at >= ? AND rewarded_at < ?) AS callEarned,
           (SELECT COUNT(*) FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?) AS quests,
           (SELECT COUNT(*) FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?) AS xQuests,
           (SELECT COUNT(*) FROM (
              SELECT userID FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?
              UNION SELECT userID FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?
              UNION SELECT userID FROM dao_call_attendance WHERE rewarded_at >= ? AND rewarded_at < ?
              UNION SELECT user_id FROM analytics_events WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL
              UNION SELECT userID FROM item_redemptions WHERE created_at >= ? AND created_at < ?
            )) AS activeMembers`,
        Array(10).fill([since, until]).flat()
      ),
      dbGet(
        `SELECT
           COALESCE(SUM(CASE WHEN event_type = 'earned' AND source NOT IN ('quest', 'x_quest', 'dao_call') THEN amount ELSE 0 END), 0) AS earned,
           COALESCE(SUM(CASE WHEN event_type = 'spent' THEN amount ELSE 0 END), 0) AS spent,
           COALESCE(SUM(CASE WHEN event_type = 'transferred' THEN amount ELSE 0 END), 0) AS transferred,
           COALESCE(SUM(CASE WHEN event_type = 'shop_purchase' OR source = 'shop_purchase' THEN quantity ELSE 0 END), 0) AS shopPurchases,
           COALESCE(SUM(CASE WHEN event_type = 'giveaway_entry' THEN 1 ELSE 0 END), 0) AS giveawayEntries,
           COALESCE(SUM(CASE WHEN event_type IN ('raffle_entry', 'raffle_ticket_purchase') THEN quantity ELSE 0 END), 0) AS raffleEntries,
           COALESCE(SUM(CASE WHEN event_type = 'earned' AND source = 'assigned_quest' THEN 1 ELSE 0 END), 0) AS assignedQuests,
           COUNT(DISTINCT CASE WHEN user_id IS NOT NULL THEN user_id END) AS activeMembers
         FROM analytics_events WHERE created_at >= ? AND created_at < ?`,
        [since, until]
      ),
      dbGet(`SELECT COUNT(*) AS count FROM item_redemptions WHERE created_at >= ? AND created_at < ?`, [since, until]),
      dbAll(
        `SELECT item_name AS name, COUNT(*) AS quantity
         FROM item_redemptions
         WHERE created_at >= ? AND created_at < ?
         GROUP BY item_name
         ORDER BY quantity DESC, item_name COLLATE NOCASE ASC`,
        [since, until]
      ),
      dbGet(
        range === 'all'
          ? `SELECT
               (SELECT COUNT(*) FROM giveaway_entries) AS historicalGiveawayEntries,
               (SELECT COALESCE(SUM(purchased_count), 0) FROM raffle_ticket_purchases) AS historicalRafflePurchases`
          : `SELECT 0 AS historicalGiveawayEntries, 0 AS historicalRafflePurchases`
      ),
      getRewardSources({ since, until }),
      dbAll(
        `SELECT day, SUM(earned) AS earned, SUM(spent) AS spent FROM (
           SELECT date(completed_at, 'unixepoch') AS day, SUM(reward_amount) AS earned, 0 AS spent
             FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ? GROUP BY day
           UNION ALL SELECT date(completed_at, 'unixepoch'), SUM(reward_amount), 0
             FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ? GROUP BY 1
           UNION ALL SELECT date(rewarded_at, 'unixepoch'), SUM(reward_amount), 0
             FROM dao_call_attendance WHERE rewarded_at >= ? AND rewarded_at < ? GROUP BY 1
           UNION ALL SELECT date(created_at, 'unixepoch'),
             SUM(CASE WHEN event_type = 'earned' AND source NOT IN ('quest', 'x_quest', 'dao_call') THEN amount ELSE 0 END),
             SUM(CASE WHEN event_type = 'spent' THEN amount ELSE 0 END)
             FROM analytics_events WHERE created_at >= ? AND created_at < ? GROUP BY 1
         ) WHERE day IS NOT NULL GROUP BY day ORDER BY day`,
        Array(4).fill([since, until]).flat()
      ),
      dbAll(
        `SELECT a.userID AS userID, COALESCE(e.username, a.userID) AS username, SUM(actions) AS actions, SUM(volts) AS volts FROM (
           SELECT userID, COUNT(*) AS actions, SUM(reward_amount) AS volts FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ? GROUP BY userID
           UNION ALL SELECT userID, COUNT(*), SUM(reward_amount) FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ? GROUP BY userID
           UNION ALL SELECT userID, COUNT(*), SUM(reward_amount) FROM dao_call_attendance WHERE rewarded_at >= ? AND rewarded_at < ? GROUP BY userID
           UNION ALL SELECT user_id, COUNT(*), SUM(CASE WHEN event_type = 'earned' THEN amount ELSE 0 END) FROM analytics_events WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL AND source NOT IN ('quest', 'x_quest', 'dao_call') GROUP BY user_id
           UNION ALL SELECT userID, COUNT(*), 0 FROM item_redemptions WHERE created_at >= ? AND created_at < ? GROUP BY userID
         ) a LEFT JOIN economy e ON e.userID = a.userID GROUP BY a.userID ORDER BY actions DESC, volts DESC LIMIT 10`,
        Array(5).fill([since, until]).flat()
      ),
      dbAll(
        `SELECT * FROM (
           SELECT completed_at AS createdAt, userID, 'Quest completed' AS label, reward_amount AS amount FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?
           UNION ALL SELECT completed_at, userID, 'X quest completed', reward_amount FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?
           UNION ALL SELECT rewarded_at, userID, 'DAO call reward', reward_amount FROM dao_call_attendance WHERE rewarded_at >= ? AND rewarded_at < ?
           UNION ALL SELECT created_at, user_id, REPLACE(source, '_', ' '), CASE WHEN event_type IN ('earned','spent','transferred') THEN amount ELSE 0 END FROM analytics_events WHERE created_at >= ? AND created_at < ? AND source NOT IN ('quest','x_quest','dao_call') AND event_type <> 'trivia_question_asked'
           UNION ALL SELECT created_at, userID, 'Item redeemed', 0 FROM item_redemptions WHERE created_at >= ? AND created_at < ?
         ) ORDER BY createdAt DESC LIMIT 20`,
        Array(5).fill([since, until]).flat()
      ),
      dbGet(`SELECT value FROM analytics_meta WHERE key = 'collection_started_at'`),
      dbAll(
        `SELECT
           r.id,
           r.name,
           r.prize,
           r.cost,
           r.cost_item_id AS costItemId,
           payment.name AS costItemName,
           r.quantity AS capacity,
           r.winners,
           r.end_time AS endTime,
           COALESCE(r.is_completed, 0) AS isCompleted,
           completion.created_at AS completedAt,
           CASE WHEN json_valid(completion.metadata_json)
             THEN completion.metadata_json END AS completionMetadata,
           COALESCE(SUM(rtp.purchased_count), 0) AS ticketsSold,
           COUNT(DISTINCT CASE WHEN rtp.purchased_count > 0 THEN rtp.user_id END) AS uniqueBuyers,
           COALESCE(SUM(
             rtp.bonus_10_given + (2 * rtp.bonus_25_given) + (3 * rtp.bonus_50_given)
           ), 0) AS bonusTickets
         FROM raffles r
         LEFT JOIN items payment ON payment.itemID = r.cost_item_id
         LEFT JOIN raffle_ticket_purchases rtp ON rtp.raffle_id = r.id
         LEFT JOIN analytics_events completion
           ON completion.unique_key = 'raffle-completed:' || r.id
         GROUP BY r.id
         ORDER BY isCompleted, COALESCE(completion.created_at * 1000, r.end_time) DESC, r.id DESC`
      ),
      getTriviaAnalytics(db, period),
      getSpecialItemDistribution(db),
    ]);

    const nativeEarned = Number(native.questEarned) + Number(native.xQuestEarned) + Number(native.callEarned);
    const collectionStartedAt = Number(meta?.value || now);
    const namedActivity = await resolveAnalyticsNames(topMembers, recent, trivia.winners);
    const progressionAnalytics = await dbHelpers.getAdminProgressionAnalytics(since, until);
    return res.json({
      range,
      period: { from: period.from || null, to: period.to || null, since, until },
      generatedAt: now,
      collectionStartedAt,
      trivia: { questionsAsked: trivia.questionsAsked, winners: namedActivity.triviaWinners },
      summary: {
        earned: nativeEarned + Number(journal.earned),
        spent: Number(journal.spent),
        transferred: Number(journal.transferred),
        redeemed: Number(redemptions.count),
        circulation: Number(balances.circulation),
        members: Number(balances.members),
        activeMembers: Number(native.activeMembers),
      },
      activity: {
        quests: Number(native.quests) + Number(native.xQuests) + Number(journal.assignedQuests),
        shopPurchases: Number(journal.shopPurchases),
        giveawayEntries: range === 'all' ? Math.max(Number(activity.historicalGiveawayEntries), Number(journal.giveawayEntries)) : Number(journal.giveawayEntries),
        raffleTickets: range === 'all' ? Math.max(Number(activity.historicalRafflePurchases), Number(journal.raffleEntries)) : Number(journal.raffleEntries),
      },
      raffles: rafflePerformance.map((row) => {
        const snapshot = JSON.parse(row.completionMetadata ?? 'null') || {};
        const ticketsSold = Number(snapshot.ticketsSold ?? row.ticketsSold);
        const capacity = Number(snapshot.capacity ?? row.capacity);
        const bonusTickets = Number(snapshot.bonusTickets ?? row.bonusTickets);
        const ticketCost = Number(snapshot.ticketCost ?? row.cost);
        const ticketCostItemName = snapshot.ticketCostItemName ?? row.costItemName ?? null;
        return {
          id: Number(row.id),
          name: snapshot.raffleName ?? row.name,
          prize: snapshot.prize ?? row.prize,
          ticketCost,
          ticketCostItemName,
          capacity,
          endTime: Number(snapshot.endTime ?? row.endTime),
          completedAt: row.completedAt == null ? null : Number(row.completedAt) * 1000,
          status: Number(row.isCompleted) ? 'completed' : (Number(row.endTime) > Date.now() ? 'live' : 'ending'),
          ticketsSold,
          bonusTickets,
          totalEntries: ticketsSold + bonusTickets,
          drawEntries: snapshot.tickets ?? null,
          drawParticipants: snapshot.participants ?? null,
          winnersDrawn: snapshot.winners ?? null,
          uniqueBuyers: Number(snapshot.uniqueBuyers ?? row.uniqueBuyers),
          revenue: ticketsSold * ticketCost,
          sellThrough: capacity > 0 ? Math.min(100, (ticketsSold / capacity) * 100) : 0,
        };
      }),
      rewardSources: rewardSources.map((row) => ({ source: row.source, amount: Number(row.amount) })),
      redemptionItems: redemptionItems.map((row) => ({ name: row.name, quantity: Number(row.quantity) })),
      specialItems,
      trends: trendRows.map((row) => ({ day: row.day, earned: Number(row.earned), spent: Number(row.spent) })),
      topMembers: namedActivity.topMembers.map((row) => ({ ...row, actions: Number(row.actions), volts: Number(row.volts) })),
      recent: namedActivity.recent.map((row) => ({ ...row, amount: Number(row.amount || 0), createdAt: Number(row.createdAt) })),
      progression: progressionAnalytics,
    });
  } catch (error) {
    console.error('Error loading admin analytics:', error);
    return res.status(500).json({ message: 'Failed to load analytics.' });
  }
});

async function getReviewData(period) {
  const { since, until } = period;
  const rangeParams = [since, until];
  const [native, journal, redemptions, topMembers, rewardSources, trivia] = await Promise.all([
    dbGet(
      `SELECT
         (SELECT COALESCE(SUM(reward_amount), 0) FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?) AS questEarned,
         (SELECT COALESCE(SUM(reward_amount), 0) FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?) AS xQuestEarned,
         (SELECT COALESCE(SUM(reward_amount), 0) FROM dao_call_attendance WHERE rewarded_at >= ? AND rewarded_at < ?) AS callEarned,
         (SELECT COUNT(*) FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?) +
         (SELECT COUNT(*) FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?) AS quests,
         (SELECT COUNT(*) FROM (
            SELECT userID FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?
            UNION SELECT userID FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ?
            UNION SELECT userID FROM dao_call_attendance WHERE rewarded_at >= ? AND rewarded_at < ?
            UNION SELECT user_id FROM analytics_events WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL
            UNION SELECT userID FROM item_redemptions WHERE created_at >= ? AND created_at < ?
          )) AS activeMembers`,
      Array(10).fill(rangeParams).flat()
    ),
    dbGet(
      `SELECT
         COALESCE(SUM(CASE WHEN event_type = 'earned' AND source NOT IN ('quest', 'x_quest', 'dao_call') THEN amount ELSE 0 END), 0) AS earned,
         COALESCE(SUM(CASE WHEN event_type = 'spent' THEN amount ELSE 0 END), 0) AS spent,
         COALESCE(SUM(CASE WHEN event_type = 'shop_purchase' OR source = 'shop_purchase' THEN quantity ELSE 0 END), 0) AS shopPurchases,
         COALESCE(SUM(CASE WHEN event_type = 'giveaway_entry' THEN 1 ELSE 0 END), 0) AS giveawayEntries,
         COALESCE(SUM(CASE WHEN event_type IN ('raffle_entry', 'raffle_ticket_purchase') THEN quantity ELSE 0 END), 0) AS raffleTickets,
         COALESCE(SUM(CASE WHEN event_type = 'earned' AND source = 'assigned_quest' THEN 1 ELSE 0 END), 0) AS assignedQuests
       FROM analytics_events WHERE created_at >= ? AND created_at < ?`,
      rangeParams
    ),
    dbGet(`SELECT COUNT(*) AS count FROM item_redemptions WHERE created_at >= ? AND created_at < ?`, rangeParams),
    dbAll(
      `SELECT activity.userID, COALESCE(e.username, activity.userID) AS username,
              SUM(activity.actions) AS actions
       FROM (
         SELECT userID, COUNT(*) AS actions FROM job_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ? GROUP BY userID
         UNION ALL SELECT userID, COUNT(*) FROM x_quest_submissions WHERE status = 'completed' AND COALESCE(completed_at, 0) >= ? AND completed_at < ? GROUP BY userID
         UNION ALL SELECT userID, COUNT(*) FROM dao_call_attendance WHERE rewarded_at >= ? AND rewarded_at < ? GROUP BY userID
         UNION ALL SELECT user_id, COUNT(*) FROM analytics_events WHERE created_at >= ? AND created_at < ? AND user_id IS NOT NULL AND source NOT IN ('quest', 'x_quest', 'dao_call') GROUP BY user_id
         UNION ALL SELECT userID, COUNT(*) FROM item_redemptions WHERE created_at >= ? AND created_at < ? GROUP BY userID
       ) activity
       LEFT JOIN economy e ON e.userID = activity.userID
       GROUP BY activity.userID ORDER BY actions DESC LIMIT 3`,
      Array(5).fill(rangeParams).flat()
    ),
    getRewardSources({ since, until }),
    getTriviaAnalytics(db, period),
  ]);

  const topTriviaWins = trivia.winners[0]?.wins ?? 0;
  const triviaLeaders = trivia.winners.filter((winner) => winner.wins === topTriviaWins);
  const [namedMembers, namedTrivia] = await Promise.all([
    Promise.all(topMembers.map(async (member) => ({
      ...member,
      displayName: await resolveUsername(member.userID),
    }))),
    resolveAnalyticsNames([], [], triviaLeaders.slice(0, 3)),
  ]);
  return {
    activeMembers: Number(native.activeMembers),
    earned: Number(native.questEarned) + Number(native.xQuestEarned) + Number(native.callEarned) + Number(journal.earned),
    spent: Number(journal.spent),
    quests: Number(native.quests) + Number(journal.assignedQuests),
    shopPurchases: Number(journal.shopPurchases),
    redemptions: Number(redemptions.count),
    giveawayEntries: Number(journal.giveawayEntries),
    raffleTickets: Number(journal.raffleTickets),
    topMembers: namedMembers,
    triviaLeaders: namedTrivia.triviaWinners,
    additionalTriviaLeaders: triviaLeaders.length - namedTrivia.triviaWinners.length,
    rewardSources: rewardSources.map((row) => ({ source: row.source, amount: Number(row.amount) })),
  };
}

app.get('/api/admin/reviews/draft', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const now = Math.floor(Date.now() / 1000);
    const period = resolveReviewPeriod(String(req.query.type || 'weekly'), now, REVIEW_SCHEDULE);
    const data = await getReviewData(period);
    const content = buildReviewTemplate(period.type, period, data);
    const scheduledAt = resolveNextReviewSend(period.type, now, REVIEW_SCHEDULE);
    const channels = await getConfiguredAnnouncementChannels();
    return res.json({
      type: period.type,
      period,
      data,
      content,
      scheduledAt,
      channels,
      defaultChannelId: DEFAULT_ANNOUNCEMENT_CHANNEL_ID,
      channelConfigured: channels.length > 0,
    });
  } catch (error) {
    const status = error.message.includes('must be weekly') ? 400 : 500;
    console.error('Error generating review draft:', error);
    return res.status(status).json({ message: status === 400 ? error.message : 'Failed to generate review draft.' });
  }
});

app.get('/api/admin/reviews/chart-preview', authenticateToken, requireAdmin, async (req, res) => {
  const since = Number(req.query.since);
  const until = Number(req.query.until);
  if (!Number.isSafeInteger(since) || !Number.isSafeInteger(until)
      || since <= 0 || until <= since || until - since > 8 * 86400) {
    return res.status(400).json({ message: 'Choose a valid weekly announcement period.' });
  }

  try {
    const sources = normalizeSources(await getRewardSources({ since, until }));
    const png = createWeeklyAnalyticsChart(sources);
    res.set('Cache-Control', 'no-store');
    return res.json({
      image: `data:image/png;base64,${png.toString('base64')}`,
      sources: sources.map((entry, index) => ({
        label: analyticsLabel(entry.source),
        amount: entry.amount,
        color: `rgb(${PALETTE[index % PALETTE.length].join(', ')})`,
      })),
    });
  } catch (error) {
    console.error('Failed to load weekly announcement chart preview:', error);
    return res.status(500).json({ message: 'Could not load the reward-source chart.' });
  }
});

app.get('/api/admin/reviews/queue', authenticateToken, requireAdmin, async (req, res) => {
  try {
    await reviewAnnouncementSchemaReady;
    const rows = await dbAll(
      `SELECT id, type, period_since AS periodSince, period_until AS periodUntil, content,
              status, scheduled_at AS scheduledAt, sent_at AS sentAt, message_id AS messageId,
              channel_id AS channelId, last_error AS lastError
       FROM review_announcements
       ORDER BY created_at DESC LIMIT 12`
    );
    const channels = await getConfiguredAnnouncementChannels();
    const channelNames = new Map(channels.map((channel) => [channel.id, channel.name]));
    const announcements = rows.map((row) => ({
      ...row,
      channelName: channelNames.get(row.channelId) || (row.channelId ? `Configured channel …${row.channelId.slice(-4)}` : 'No channel'),
    }));
    return res.json({ announcements, channels, defaultChannelId: DEFAULT_ANNOUNCEMENT_CHANNEL_ID, timeZone: REVIEW_TIME_ZONE });
  } catch (error) {
    console.error('Failed to load review announcement queue:', error);
    return res.status(500).json({ message: 'Could not load the announcement queue.' });
  }
});

app.get('/api/admin/reviews/drafts', authenticateToken, requireAdmin, async (req, res) => {
  const type = String(req.query.type || 'weekly');
  if (!['weekly', 'monthly'].includes(type)) return res.status(400).json({ message: 'Invalid review type.' });
  try {
    await reviewAnnouncementSchemaReady;
    const drafts = await dbAll(
      `SELECT slot, content, period_since AS periodSince, period_until AS periodUntil,
              scheduled_at AS scheduledAt, updated_at AS updatedAt
       FROM review_drafts WHERE type = ? ORDER BY slot`,
      [type]
    );
    const now = Math.floor(Date.now() / 1000);
    return res.json({
      type,
      drafts,
      period: resolveReviewPeriod(type, now, REVIEW_SCHEDULE),
      scheduledAt: resolveNextReviewSend(type, now, REVIEW_SCHEDULE),
    });
  } catch (error) {
    console.error('Failed to load review drafts:', error);
    return res.status(500).json({ message: 'Could not load saved drafts.' });
  }
});

app.put('/api/admin/reviews/drafts/:slot', authenticateToken, requireAdmin, async (req, res) => {
  const slot = Number(req.params.slot);
  const type = String(req.body?.type || 'weekly');
  const content = String(req.body?.content || '').trim();
  if (!Number.isInteger(slot) || slot < 1 || slot > 3) return res.status(400).json({ message: 'Draft slot must be 1, 2, or 3.' });
  if (!['weekly', 'monthly'].includes(type)) return res.status(400).json({ message: 'Invalid review type.' });
  if (!content) return res.status(400).json({ message: 'Draft cannot be empty.' });
  if (content.length > 2000) return res.status(400).json({ message: 'Draft must be 2,000 characters or fewer.' });
  const periodSince = Number.isInteger(Number(req.body?.periodSince)) ? Number(req.body.periodSince) : null;
  const periodUntil = Number.isInteger(Number(req.body?.periodUntil)) ? Number(req.body.periodUntil) : null;
  const scheduledAt = Number.isInteger(Number(req.body?.scheduledAt)) ? Number(req.body.scheduledAt) : null;
  const now = Math.floor(Date.now() / 1000);
  try {
    await reviewAnnouncementSchemaReady;
    await dbRun(
      `INSERT INTO review_drafts
       (type, slot, content, period_since, period_until, scheduled_at, saved_by, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(type, slot) DO UPDATE SET
         content = excluded.content, period_since = excluded.period_since,
         period_until = excluded.period_until, scheduled_at = excluded.scheduled_at,
         saved_by = excluded.saved_by, updated_at = excluded.updated_at`,
      [type, slot, content, periodSince, periodUntil, scheduledAt, req.user.userId, now]
    );
    return res.json({ message: `Saved to ${type} draft slot ${slot}.`, slot, updatedAt: now });
  } catch (error) {
    console.error('Failed to save review draft:', error);
    return res.status(500).json({ message: 'Could not save the draft.' });
  }
});

app.delete('/api/admin/reviews/drafts/:slot', authenticateToken, requireAdmin, async (req, res) => {
  const slot = Number(req.params.slot);
  const type = String(req.query.type || 'weekly');
  if (!Number.isInteger(slot) || slot < 1 || slot > 3) return res.status(400).json({ message: 'Draft slot must be 1, 2, or 3.' });
  if (!['weekly', 'monthly'].includes(type)) return res.status(400).json({ message: 'Invalid review type.' });
  try {
    await reviewAnnouncementSchemaReady;
    await dbRun(`DELETE FROM review_drafts WHERE type = ? AND slot = ?`, [type, slot]);
    return res.json({ message: `Cleared ${type} draft slot ${slot}.` });
  } catch (error) {
    console.error('Failed to clear review draft:', error);
    return res.status(500).json({ message: 'Could not clear the draft slot.' });
  }
});

app.post('/api/admin/reviews/queue', authenticateToken, requireAdmin, async (req, res) => {
  const content = String(req.body?.content || '').trim();
  const type = String(req.body?.type || 'weekly');
  const channelId = String(req.body?.channelId || DEFAULT_ANNOUNCEMENT_CHANNEL_ID || '').trim();
  if (!['weekly', 'monthly'].includes(type)) return res.status(400).json({ message: 'Invalid review type.' });
  if (!content) return res.status(400).json({ message: 'Announcement cannot be empty.' });
  if (content.length > 2000) return res.status(400).json({ message: 'Announcement must be 2,000 characters or fewer.' });
  if (!ANNOUNCEMENT_CHANNEL_IDS.length) {
    return res.status(503).json({ message: 'Set ANNOUNCEMENT_CHANNEL_IDS before sending.' });
  }
  if (!ANNOUNCEMENT_CHANNEL_ID_SET.has(channelId)) {
    return res.status(400).json({ message: 'Choose one of the configured announcement channels.' });
  }

  try {
    await reviewAnnouncementSchemaReady;
    const now = Math.floor(Date.now() / 1000);
    const currentPeriod = resolveReviewPeriod(type, now, REVIEW_SCHEDULE);
    const requestedSince = Number(req.body?.periodSince);
    const requestedUntil = Number(req.body?.periodUntil);
    const hasPeriod = req.body?.periodSince != null || req.body?.periodUntil != null;
    if (hasPeriod && (!Number.isSafeInteger(requestedSince) || !Number.isSafeInteger(requestedUntil)
        || requestedSince <= 0 || requestedUntil <= requestedSince)) {
      return res.status(400).json({ message: 'The draft has an invalid reporting period.' });
    }
    const period = hasPeriod ? { since: requestedSince, until: requestedUntil } : currentPeriod;
    const customSchedule = Object.hasOwn(req.body || {}, 'customDateTime');
    const scheduledAt = customSchedule
      ? resolveCustomReviewSend(req.body.customDateTime, REVIEW_TIME_ZONE)
      : resolveNextReviewSend(type, now, REVIEW_SCHEDULE);
    if (customSchedule && (scheduledAt === null || scheduledAt <= now)) {
      return res.status(400).json({ message: `Choose a valid future date and time in ${REVIEW_TIME_ZONE}.` });
    }
    if (!customSchedule && req.body?.scheduledAt != null && req.body.scheduledAt !== scheduledAt) {
      return res.status(409).json({
        message: 'The send time changed. Review the updated time and approve again.',
        scheduledAt,
      });
    }
    if (type === 'weekly') {
      // A saved announcement can cover an earlier week, independently of its send date.
      const coveredWeek = period.until <= currentPeriod.until
        ? resolveReviewPeriod('weekly', period.until, REVIEW_SCHEDULE)
        : null;
      if (coveredWeek?.since !== period.since || coveredWeek?.until !== period.until) {
        return res.status(400).json({ message: 'The draft must cover a Saturday-through-Friday reporting week.' });
      }
      if (!refreshReviewMetrics(content, {})) {
        return res.status(400).json({ message: 'Keep the generated statistics and Highlights heading so the counts can be refreshed before sending.' });
      }
    }
    const result = await dbRunWithChanges(
      `INSERT INTO review_announcements
       (type, period_since, period_until, content, scheduled_at, approved_by, approved_at, custom_schedule, channel_id)
       SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE NOT EXISTS (
         SELECT 1 FROM review_announcements
         WHERE type = ? AND period_since = ? AND status IN ('queued', 'sending', 'sent')
       )`,
      [type, period.since, period.until, content, scheduledAt, req.user.userId, now, Number(customSchedule), channelId, type, period.since]
    );
    if (!result.changes) {
      return res.status(409).json({ message: `This ${type} period already has a queued or sent announcement.` });
    }
    void logAdminChange(req.user.userId, `${type === 'weekly' ? 'Weekly' : 'Monthly'} review queued`, [
      `Queue entry: ${result.lastID}`,
      `Scheduled: ${new Date(scheduledAt * 1000).toISOString()}`,
      `Channel: ${channelId}`,
    ], {
      actionUrl: getReviewAnnouncementPreviewUrl(result.lastID),
      actionLabel: 'View announcement preview',
    });
    return res.status(201).json({ message: 'Announcement approved and queued.', id: result.lastID, scheduledAt, channelId });
  } catch (error) {
    console.error('Failed to queue review announcement:', error);
    return res.status(500).json({ message: 'Could not queue the announcement.' });
  }
});

app.patch('/api/admin/reviews/queue/:id', authenticateToken, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  const content = String(req.body?.content || '').trim();
  const channelId = String(req.body?.channelId || '').trim();
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid announcement ID.' });
  if (!content) return res.status(400).json({ message: 'Announcement cannot be empty.' });
  if (content.length > 2000) return res.status(400).json({ message: 'Announcement must be 2,000 characters or fewer.' });
  if (!ANNOUNCEMENT_CHANNEL_ID_SET.has(channelId)) {
    return res.status(400).json({ message: 'Choose one of the configured announcement channels.' });
  }
  try {
    await reviewAnnouncementSchemaReady;
    const announcement = await dbGet(`SELECT id, type, status FROM review_announcements WHERE id = ?`, [id]);
    if (!announcement) return res.status(404).json({ message: 'Announcement not found.' });
    if (announcement.status !== 'queued') return res.status(409).json({ message: 'Only queued announcements can be edited.' });
    if (announcement.type === 'weekly' && !refreshReviewMetrics(content, {})) {
      return res.status(400).json({ message: 'Keep the generated statistics and Highlights heading so the final counts can be refreshed before sending.' });
    }
    const result = await dbRunWithChanges(
      `UPDATE review_announcements SET content = ?, channel_id = ?, last_error = NULL WHERE id = ? AND status = 'queued'`,
      [content, channelId, id]
    );
    if (!result.changes) return res.status(409).json({ message: 'This announcement is no longer queued.' });
    await logAdminChange(req.user.userId, `Review announcement edited (#${id})`, ['Queued content updated'], {
      actionUrl: getReviewAnnouncementPreviewUrl(id),
      actionLabel: 'View announcement preview',
    });
    return res.json({ message: 'Queued announcement updated.' });
  } catch (error) {
    console.error(`Failed to edit queued review announcement #${id}:`, error);
    return res.status(500).json({ message: 'Could not update the queued announcement.' });
  }
});

app.delete('/api/admin/reviews/queue/:id', authenticateToken, requireAdmin, async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ message: 'Invalid announcement ID.' });
  try {
    await reviewAnnouncementSchemaReady;
    const result = await dbRunWithChanges(`DELETE FROM review_announcements WHERE id = ? AND status = 'queued'`, [id]);
    if (!result.changes) {
      const existing = await dbGet(`SELECT status FROM review_announcements WHERE id = ?`, [id]);
      return res.status(existing ? 409 : 404).json({
        message: existing ? 'Only queued announcements can be deleted.' : 'Announcement not found.',
      });
    }
    await logAdminChange(req.user.userId, `Review announcement deleted (#${id})`, ['Removed from queue']);
    return res.json({ message: 'Queued announcement deleted.' });
  } catch (error) {
    console.error(`Failed to delete queued review announcement #${id}:`, error);
    return res.status(500).json({ message: 'Could not delete the queued announcement.' });
  }
});

/**
 * Personal analytics. The member identity always comes from the verified token;
 * no browser-supplied user ID is accepted by this route.
 */
app.get('/api/analytics/me', authenticateToken, async (req, res) => {
  const userId = String(req.user.userId);
  const now = Math.floor(Date.now() / 1000);
  const thirtyDaysAgo = now - (30 * 86400);

  try {
    const [balance, nativeTotals, journalTotals, quests, rewardSources, recent, redemptions, redemptionItems, meta] = await Promise.all([
      dbGet(
        `SELECT COALESCE(wallet, 0) AS wallet,
                COALESCE(wallet, 0) AS total
         FROM economy WHERE userID = ?`,
        [userId]
      ),
      dbGet(
        `SELECT
           (SELECT COALESCE(SUM(reward_amount), 0) FROM job_submissions WHERE userID = ? AND status = 'completed') AS questEarned,
           (SELECT COALESCE(SUM(reward_amount), 0) FROM x_quest_submissions WHERE userID = ? AND status = 'completed') AS xQuestEarned,
           (SELECT COALESCE(SUM(reward_amount), 0) FROM dao_call_attendance WHERE userID = ?) AS callEarned,
           (SELECT COALESCE(SUM(reward_amount), 0) FROM job_submissions WHERE userID = ? AND status = 'completed' AND completed_at >= ?) AS questEarned30,
           (SELECT COALESCE(SUM(reward_amount), 0) FROM x_quest_submissions WHERE userID = ? AND status = 'completed' AND completed_at >= ?) AS xQuestEarned30,
           (SELECT COALESCE(SUM(reward_amount), 0) FROM dao_call_attendance WHERE userID = ? AND rewarded_at >= ?) AS callEarned30`,
        [userId, userId, userId, userId, thirtyDaysAgo, userId, thirtyDaysAgo, userId, thirtyDaysAgo]
      ),
      dbGet(
        `SELECT
           COALESCE(SUM(CASE WHEN event_type = 'earned' AND source NOT IN ('quest','x_quest','dao_call') THEN amount ELSE 0 END), 0) AS earned,
           COALESCE(SUM(CASE WHEN event_type = 'spent' THEN amount ELSE 0 END), 0) AS spent,
           COALESCE(SUM(CASE WHEN event_type = 'transferred' THEN amount ELSE 0 END), 0) AS sent,
           COALESCE(SUM(CASE WHEN event_type = 'earned' AND source NOT IN ('quest','x_quest','dao_call') AND created_at >= ? THEN amount ELSE 0 END), 0) AS earned30,
           COALESCE(SUM(CASE WHEN event_type = 'spent' AND created_at >= ? THEN amount ELSE 0 END), 0) AS spent30,
           COALESCE(SUM(CASE WHEN source = 'shop_purchase' THEN quantity ELSE 0 END), 0) AS purchases
         FROM analytics_events WHERE user_id = ?`,
        [thirtyDaysAgo, thirtyDaysAgo, userId]
      ),
      dbGet(
        `SELECT
           (SELECT COUNT(*) FROM job_submissions WHERE userID = ? AND status = 'completed') AS completed,
           (SELECT COUNT(*) FROM job_submissions WHERE userID = ? AND status = 'completed' AND completed_at >= ?) AS completed30,
           (SELECT COUNT(*) FROM x_quest_submissions WHERE userID = ? AND status = 'completed') AS xCompleted,
           (SELECT COUNT(*) FROM x_quest_submissions WHERE userID = ? AND status = 'completed' AND completed_at >= ?) AS xCompleted30,
           (SELECT COUNT(*) FROM dao_call_attendance WHERE userID = ?) AS callsAttended,
           (SELECT COUNT(*) FROM analytics_events WHERE user_id = ? AND source = 'assigned_quest' AND event_type = 'earned') AS assignedCompleted,
           (SELECT COUNT(*) FROM analytics_events WHERE user_id = ? AND source = 'assigned_quest' AND event_type = 'earned' AND created_at >= ?) AS assignedCompleted30,
           (SELECT MIN(completedAt) FROM (
              SELECT completed_at AS completedAt FROM job_submissions WHERE userID = ? AND status = 'completed' AND completed_at IS NOT NULL
              UNION ALL SELECT completed_at FROM x_quest_submissions WHERE userID = ? AND status = 'completed' AND completed_at IS NOT NULL
              UNION ALL SELECT created_at FROM analytics_events WHERE user_id = ? AND source = 'assigned_quest' AND event_type = 'earned'
            )) AS firstCompletedAt`,
        [userId, userId, thirtyDaysAgo, userId, userId, thirtyDaysAgo, userId, userId, userId, thirtyDaysAgo, userId, userId, userId]
      ),
      dbAll(
        `SELECT source, SUM(amount) AS amount FROM (
           SELECT 'quest' AS source, reward_amount AS amount FROM job_submissions WHERE userID = ? AND status = 'completed'
           UNION ALL SELECT 'x_quest', reward_amount FROM x_quest_submissions WHERE userID = ? AND status = 'completed'
           UNION ALL SELECT 'dao_call', reward_amount FROM dao_call_attendance WHERE userID = ?
           UNION ALL SELECT source, amount FROM analytics_events
             WHERE user_id = ? AND event_type = 'earned' AND source NOT IN ('quest','x_quest','dao_call')
         ) GROUP BY source HAVING SUM(amount) > 0 ORDER BY amount DESC`,
        [userId, userId, userId, userId]
      ),
      dbAll(
        `SELECT * FROM (
           SELECT completed_at AS createdAt, 'Quest completed' AS label, reward_amount AS amount, 'earned' AS kind
             FROM job_submissions WHERE userID = ? AND status = 'completed'
           UNION ALL SELECT completed_at, 'X quest completed', reward_amount, 'earned'
             FROM x_quest_submissions WHERE userID = ? AND status = 'completed'
           UNION ALL SELECT rewarded_at, 'DAO call reward', reward_amount, 'earned'
             FROM dao_call_attendance WHERE userID = ?
           UNION ALL SELECT created_at,
             CASE WHEN event_type = 'transferred' AND counterparty_id = ? THEN 'Transfer received' ELSE REPLACE(source, '_', ' ') END,
             amount,
             CASE WHEN event_type = 'transferred' AND counterparty_id = ? THEN 'received' ELSE event_type END
             FROM analytics_events
             WHERE user_id = ? OR (event_type = 'transferred' AND counterparty_id = ?)
           UNION ALL SELECT created_at, 'Item redeemed', 0, 'redeemed'
             FROM item_redemptions WHERE userID = ?
         ) WHERE createdAt IS NOT NULL ORDER BY createdAt DESC LIMIT 15`,
        [userId, userId, userId, userId, userId, userId, userId, userId]
      ),
      dbGet(`SELECT COUNT(*) AS count FROM item_redemptions WHERE userID = ?`, [userId]),
      dbAll(
        `SELECT item_name AS name, COUNT(*) AS quantity
         FROM item_redemptions
         WHERE userID = ?
         GROUP BY item_name
         ORDER BY quantity DESC, item_name COLLATE NOCASE ASC`,
        [userId]
      ),
      dbGet(`SELECT value FROM analytics_meta WHERE key = 'collection_started_at'`),
    ]);

    const historicalEarned = Number(nativeTotals.questEarned) + Number(nativeTotals.xQuestEarned) + Number(nativeTotals.callEarned);
    const earned30 = Number(nativeTotals.questEarned30) + Number(nativeTotals.xQuestEarned30) + Number(nativeTotals.callEarned30) + Number(journalTotals.earned30);
    const collectionStartedAt = Number(meta?.value || now);
    const completedAllTime = Number(quests.completed) + Number(quests.xCompleted) + Number(quests.assignedCompleted);
    const completedLast30 = Number(quests.completed30) + Number(quests.xCompleted30) + Number(quests.assignedCompleted30);
    const firstCompletedDate = quests.firstCompletedAt ? new Date(Number(quests.firstCompletedAt) * 1000) : null;
    const currentDate = new Date(now * 1000);
    const activeMonths = firstCompletedDate
      ? Math.max(1, ((currentDate.getUTCFullYear() - firstCompletedDate.getUTCFullYear()) * 12)
        + currentDate.getUTCMonth() - firstCompletedDate.getUTCMonth() + 1)
      : 1;
    const progressionStats = await dbHelpers.getMemberProgression(userId, now);

    return res.json({
      generatedAt: now,
      collectionStartedAt,
      balance: {
        wallet: Number(balance?.wallet || 0),
        total: Number(balance?.total || 0),
      },
      summary: {
        earned: historicalEarned + Number(journalTotals.earned),
        earned30,
        spent: Number(journalTotals.spent),
        spent30: Number(journalTotals.spent30),
        transferred: Number(journalTotals.sent),
        redemptions: Number(redemptions.count),
        purchases: Number(journalTotals.purchases),
      },
      quests: {
        last30: completedLast30,
        allTime: completedAllTime,
        monthlyAverage: Number((completedAllTime / activeMonths).toFixed(1)),
        callsAttended: Number(quests.callsAttended),
      },
      rewardSources: rewardSources.map((row) => ({ source: row.source, amount: Number(row.amount) })),
      redemptionItems: redemptionItems.map((row) => ({ name: row.name, quantity: Number(row.quantity) })),
      recent: recent.map((row) => ({ ...row, amount: Number(row.amount || 0), createdAt: Number(row.createdAt) })),
      progression: progressionStats,
    });
  } catch (error) {
    console.error('Error loading personal analytics:', error);
    return res.status(500).json({ message: 'Failed to load your stats.' });
  }
});

/**
 * GET /api/admin/submissions
 * Returns pending job submissions (admin only).
 */
app.get('/api/admin/submissions', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT s.submission_id, s.userID, e.username, s.title, s.description, s.image_url, s.status, s.created_at
       FROM job_submissions s
       LEFT JOIN economy e ON e.userID = s.userID
       WHERE s.status = 'pending'
       ORDER BY s.created_at DESC`
    );
    return res.json(rows || []);
  } catch (err) {
    console.error('Error in /api/admin/submissions:', err);
    return res.status(500).json({ message: 'Failed to load submissions.' });
  }
});

app.get('/api/admin/x-submissions', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT x.submission_id, x.userID, e.username, x.action, x.tweet_url,
              x.status, x.created_at
       FROM x_quest_submissions x
       LEFT JOIN economy e ON e.userID = x.userID
       WHERE x.status = 'pending'
       ORDER BY x.created_at DESC, x.submission_id DESC`
    );
    return res.json(rows || []);
  } catch (err) {
    console.error('Error in /api/admin/x-submissions:', err);
    return res.status(500).json({ message: 'Failed to load X quest submissions.' });
  }
});

/**
 * GET /api/admin/redemptions
 * Returns item redemption logs (admin only).
 */
app.get('/api/admin/redemptions', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT redemption_id, userID, user_tag, item_name, wallet_address, source,
              channel_name, channel_id, message_link, command_text,
              inventory_before, inventory_after, created_at
       FROM item_redemptions
       ORDER BY created_at DESC
       LIMIT 200`
    );
    return res.json(rows || []);
  } catch (err) {
    console.error('Error in /api/admin/redemptions:', err);
    return res.status(500).json({ message: 'Failed to load redemptions.' });
  }
});

/**
 * GET /api/admin/call-attendance
 * Returns DAO call attendance records (admin only).
 */
app.get('/api/admin/call-attendance', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT d.attendance_id,
              d.userID,
              e.username,
              d.meeting_started_at,
              d.rewarded_at,
              d.minutes_attended,
              d.reward_amount
       FROM dao_call_attendance d
       LEFT JOIN economy e ON e.userID = d.userID
       ORDER BY d.rewarded_at DESC, d.attendance_id DESC
       LIMIT 500`
    );
    return res.json(rows || []);
  } catch (err) {
    console.error('Error in /api/admin/call-attendance:', err);
    return res.status(500).json({ message: 'Failed to load call attendance.' });
  }
});

/**
 * GET /api/admin/users
 * Returns all users (admin only).
 */
app.get('/api/admin/users', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const holderMap = buildRoboCheckHolderMap();
    const rows = await dbAll(
      `SELECT userID, username
       FROM economy
       WHERE username IS NOT NULL AND username != ''
       ORDER BY LOWER(username) ASC`
    );
    const users = (rows || []).map((row) => {
      const holderInfo = holderMap.get(String(row.userID)) || {};
      return {
        ...row,
        userTag: row.username,
        walletAddress: holderInfo.walletAddress || null,
        primaryWalletAddress: holderInfo.primaryWalletAddress || holderInfo.walletAddress || null,
        wallets: holderInfo.wallets || [],
        twitterHandle: holderInfo.twitterHandle || null,
      };
    });
    return res.json(users);
  } catch (err) {
    console.error('Error in /api/admin/users:', err);
    return res.status(500).json({ message: 'Failed to load users.' });
  }
});

/**
 * GET /api/admin/giveaways
 */
app.get('/api/admin/giveaways', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT id, giveaway_name, prize, winners, end_time, repeat
       FROM giveaways
       ORDER BY id DESC`
    );
    return res.json(rows || []);
  } catch (err) {
    console.error('Error in /api/admin/giveaways:', err);
    return res.status(500).json({ message: 'Failed to load giveaways.' });
  }
});

app.post('/api/admin/giveaways/create', authenticateToken, requireAdmin, async (req, res) => {
  const {
    giveaway_name,
    prize,
    winners,
    end_time,
    repeat,
    channel_id,
  } = req.body || {};

  const name = String(giveaway_name || '').trim();
  const finalPrize = String(prize || '').trim();
  const finalWinners = Number(winners) || 1;
  const finalEnd = Number(end_time) || (Date.now() + 24 * 60 * 60 * 1000);
  const finalRepeat = Number(repeat) || 0;
  const finalChannel = String(
    channel_id ||
    process.env.WEBUI_GIVEAWAY_CHANNELID ||
    process.env.SUBMISSION_CHANNEL_ID ||
    'admin'
  );

  if (!name || !finalPrize) {
    return res.status(400).json({ message: 'Name and prize are required.' });
  }

  try {
    // Match create-giveaway.js: if prize is not numeric, it must be a valid shop item.
    if (Number.isNaN(Number(finalPrize))) {
      const shopItem = await getAnyShopItemByName(finalPrize);
      if (!shopItem) {
        return res.status(400).json({ message: `Invalid prize. "${finalPrize}" is not a valid shop item.` });
      }
    }

    let messageId = `admin-${Date.now()}`;
    try {
      await waitForClientReady();
      const channel = await client.channels.fetch(finalChannel).catch(() => null);
      if (channel) {
        const remainingMs = Math.max(0, finalEnd - Date.now());
        const totalMinutes = Math.max(1, Math.round(remainingMs / 60000));
        let durationValue = totalMinutes;
        let timeUnit = 'minutes';
        if (totalMinutes % (60 * 24) === 0) {
          durationValue = totalMinutes / (60 * 24);
          timeUnit = 'days';
        } else if (totalMinutes % 60 === 0) {
          durationValue = totalMinutes / 60;
          timeUnit = 'hours';
        }

        const bannerPath = path.join(__dirname, '..', 'commands', 'banner.png');
        const files = [];
        const giveawayEmbed = new EmbedBuilder()
          .setTitle(`🎉 GIVEAWAY: ${name} 🎉`)
          .setDescription(
            `**Duration:** ${durationValue} ${timeUnit}\n` +
            `**Winners:** ${finalWinners}\n` +
            `**Prize:** ${finalPrize}\n\n` +
            `*React with 🎉 or use the online dashboard to enter!*`
          )
          .setColor(0xffa500);

        if (fs.existsSync(bannerPath)) {
          files.push({ path: bannerPath, name: 'banner.png' });
          giveawayEmbed.setImage('attachment://banner.png');
        } else {
          console.warn(`[WARN] banner.png not found at: ${bannerPath} (sending without image)`);
        }

        const adminTag = await resolveUsername(req.user.userId);
        const giveawayMessage = await sendVoltBotMessage(finalChannel, {
          content: `Started by ${adminTag} (<@${req.user.userId}>)`,
          embeds: [giveawayEmbed],
          files,
        });
        await addVoltBotReaction(finalChannel, giveawayMessage.id, '🎉');
        messageId = giveawayMessage.id;
      } else {
        console.warn(`[WARN] Giveaway channel ${finalChannel} not found. Proceeding without Discord announcement.`);
      }
    } catch (announceErr) {
      console.error('❌ Failed to announce giveaway in Discord:', announceErr);
    }

    await saveGiveaway(messageId, finalChannel, finalEnd, finalPrize, finalWinners, name, finalRepeat);
    await logAdminChange(req.user.userId, 'Giveaway created', [
      `Name: "${name}"`,
      `Prize: "${finalPrize}"`,
      `Winners: ${finalWinners}`,
      `End: ${finalEnd}`,
      `Repeat: ${finalRepeat}`,
    ]);
    return res.json({ message: 'Giveaway created.' });
  } catch (err) {
    console.error('Error creating giveaway:', err);
    return res.status(500).json({ message: 'Failed to create giveaway.' });
  }
});

/**
 * GET /api/admin/title-giveaways
 */
app.get('/api/admin/title-giveaways', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT id, giveaway_name, prize, winners, end_time, repeat, is_completed
       FROM title_giveaways
       ORDER BY id DESC`
    );
    return res.json(rows || []);
  } catch (err) {
    console.error('Error in /api/admin/title-giveaways:', err);
    return res.status(500).json({ message: 'Failed to load title giveaways.' });
  }
});

/**
 * GET /api/admin/raffles
 */
app.get('/api/admin/raffles', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT r.id, r.name, r.prize, r.cost, r.cost_item_id,
              payment.name AS cost_item_name, r.quantity, r.winners, r.end_time
       FROM raffles r
       LEFT JOIN items payment ON payment.itemID = r.cost_item_id
       ORDER BY r.id DESC`
    );
    return res.json(rows || []);
  } catch (err) {
    console.error('Error in /api/admin/raffles:', err);
    return res.status(500).json({ message: 'Failed to load raffles.' });
  }
});

app.post('/api/admin/raffles/create', authenticateToken, requireAdmin, async (req, res) => {
  const { name, prize, cost, cost_item_name, quantity, winners, end_time, channel_id } = req.body || {};

  const finalName = String(name || '').trim();
  const finalPrize = String(prize || '').trim();
  const finalCost = Number(cost) || 1;
  const finalCostItemName = String(cost_item_name || '').trim();
  const finalQty = Number(quantity) || 1;
  const finalWinners = Number(winners) || 1;
  const finalEnd = Number(end_time) || (Date.now() + 24 * 60 * 60 * 1000);
  const finalChannel = String(
    channel_id ||
    process.env.WEBUI_RAFFLE_CHANNELID ||
    process.env.SUBMISSION_CHANNEL_ID ||
    'admin'
  );

  if (!finalName || !finalPrize) {
    return res.status(400).json({ message: 'Name and prize are required.' });
  }

  try {
    if (!Number.isSafeInteger(finalCost) || !Number.isSafeInteger(finalQty) ||
        !Number.isSafeInteger(finalWinners) || finalCost <= 0 || finalQty <= 0 ||
        finalWinners <= 0 || finalEnd <= Date.now()) {
      return res.status(400).json({ message: 'Invalid values. Ensure all inputs are positive.' });
    }

    const costItem = finalCostItemName
      ? await getAnyShopItemByName(finalCostItemName)
      : null;
    if (finalCostItemName && !costItem) {
      return res.status(400).json({ message: `Payment item "${finalCostItemName}" does not exist.` });
    }
    if (costItem?.name.toLowerCase() === `${finalName} Raffle Ticket`.toLowerCase()) {
      return res.status(400).json({ message: 'A raffle ticket cannot be priced in itself.' });
    }

    const activeRaffles = await getActiveRaffles();
    if (activeRaffles.some((raffle) => raffle.name === finalName)) {
      return res.status(400).json({ message: `A raffle named "${finalName}" is already running.` });
    }

    // Match create-raffle.js: if prize is not numeric, it must be a valid shop item.
    if (Number.isNaN(Number(finalPrize))) {
      const shopItem = await getAnyShopItemByName(finalPrize);
      if (!shopItem) {
        return res.status(400).json({ message: `Invalid prize. "${finalPrize}" is not a valid shop item.` });
      }
    }

    const raffleId = await createRaffle(
      finalChannel, finalName, finalPrize, finalCost, finalQty, finalWinners, finalEnd, costItem?.itemID || null
    );
    try {
      await waitForClientReady();
      const channel = await client.channels.fetch(finalChannel).catch(() => null);
      if (channel) {
        const endDate = new Date(finalEnd);
        const formattedEndDate = endDate.toUTCString().replace(' GMT', ' UTC');
        const bannerPath = path.join(__dirname, '..', 'commands', 'banner_title.png');
        const files = [];
        const embed = new EmbedBuilder()
          .setTitle(`🎟️ Raffle Started: ${finalName}`)
          .setDescription(
            `Prize: **${finalPrize}**\n` +
            `Ticket Cost: **${costItem ? `${finalCost} × ${costItem.name}` : formatCurrency(finalCost)}**\n` +
            `Total Tickets: **${finalQty}**\n` +
            `🎉 Ends at **${formattedEndDate}**\n` +
            `🏆 Winners: **${finalWinners}**`
          )
          .setColor(0xFFD700)
          .setTimestamp(endDate);

        if (fs.existsSync(bannerPath)) {
          files.push({ path: bannerPath, name: 'banner_title.png' });
          embed.setImage('attachment://banner_title.png');
        } else {
          console.warn(`[WARN] banner_title.png not found at: ${bannerPath} (sending without image)`);
        }

        const adminTag = await resolveUsername(req.user.userId);
        await sendVoltBotMessage(finalChannel, {
          content: `Started by ${adminTag} (<@${req.user.userId}>)`,
          embeds: [embed],
          files,
        });
      } else {
        console.warn(`[WARN] Raffle channel ${finalChannel} not found. Proceeding without Discord announcement.`);
      }
    } catch (announceErr) {
      console.error('❌ Failed to announce raffle in Discord:', announceErr);
    }

    await logAdminChange(req.user.userId, 'Raffle created', [
      `Name: "${finalName}"`,
      `Prize: "${finalPrize}"`,
      `Cost: ${finalCost}${costItem ? ` × ${costItem.name}` : ' Volts'}`,
      `Quantity: ${finalQty}`,
      `Winners: ${finalWinners}`,
      `End: ${finalEnd}`,
    ]);
    return res.json({ message: 'Raffle created.' });
  } catch (err) {
    console.error('Error creating raffle:', err);
    return res.status(500).json({ message: 'Failed to create raffle.' });
  }
});

/**
 * GET /api/admin/joblist
 */
app.get('/api/admin/joblist', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT jobID, description, cooldown_value, cooldown_unit
       FROM joblist
       ORDER BY jobID ASC`
    );
    return res.json(rows || []);
  } catch (err) {
    console.error('Error in /api/admin/joblist:', err);
    return res.status(500).json({ message: 'Failed to load job list.' });
  }
});

app.get('/api/admin/shop-items', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT i.itemID, i.name, i.description, i.price, i.price_item_id,
              payment.name AS price_item_name, i.quantity, i.isAvailable,
              COALESCE(i.isHidden, 0) AS isHidden,
              COALESCE(i.isRedeemable, 1) AS isRedeemable
       FROM items i
       LEFT JOIN items payment ON payment.itemID = i.price_item_id
       ORDER BY i.name ASC`
    );
    return res.json(rows || []);
  } catch (err) {
    console.error('Error in /api/admin/shop-items:', err);
    return res.status(500).json({ message: 'Failed to load shop items.' });
  }
});

app.get('/api/admin/unclaimed-items', authenticateToken, requireAdmin, async (req, res) => {
  const targets = [
    { label: 'Solarian', aliases: ['solarian'] },
    { label: 'Food Party Voucher', aliases: ['food party', 'food party voucher'] },
    { label: 'Collector coupons', aliases: ['collector coupon', 'collector coupons'] },
  ];
  const aliasToLabel = new Map(
    targets.flatMap((target) => target.aliases.map((alias) => [alias, target.label]))
  );
  const aliases = Array.from(aliasToLabel.keys());
  const placeholders = aliases.map(() => '?').join(', ');

  try {
    const rows = await dbAll(
      `SELECT LOWER(i.name) AS item_key,
              i.name AS item_name,
              inv.userID,
              e.username,
              SUM(inv.quantity) AS quantity
       FROM inventory inv
       JOIN items i ON inv.itemID = i.itemID
       LEFT JOIN economy e ON e.userID = inv.userID
       WHERE LOWER(i.name) IN (${placeholders})
         AND inv.quantity > 0
       GROUP BY LOWER(i.name), inv.userID
       ORDER BY LOWER(i.name), quantity DESC, LOWER(COALESCE(e.username, inv.userID)) ASC`,
      aliases
    );

    const byLabel = new Map(targets.map((target) => [
      target.label,
      { name: target.label, totalQuantity: 0, holderCount: 0, holders: [] },
    ]));

    await Promise.all((rows || []).map(async (row) => {
      const label = aliasToLabel.get(row.item_key) || row.item_name;
      if (!byLabel.has(label)) {
        byLabel.set(label, { name: label, totalQuantity: 0, holderCount: 0, holders: [] });
      }

      const item = byLabel.get(label);
      const quantity = Number(row.quantity) || 0;
      const userTag = row.username || await resolveUsername(row.userID);
      item.totalQuantity += quantity;
      const existingHolder = item.holders.find((holder) => holder.userID === row.userID);
      if (existingHolder) {
        existingHolder.quantity += quantity;
        if (!existingHolder.userTag && userTag) existingHolder.userTag = userTag;
      } else {
        item.holders.push({
          userID: row.userID,
          userTag,
          quantity,
        });
      }
    }));

    const payload = targets.map((target) => {
      const item = byLabel.get(target.label);
      item.holders.sort((left, right) => {
        const quantityDiff = Number(right.quantity || 0) - Number(left.quantity || 0);
        if (quantityDiff !== 0) return quantityDiff;
        return String(left.userTag || left.userID).localeCompare(String(right.userTag || right.userID));
      });
      item.holderCount = item.holders.length;
      return item;
    });

    return res.json(payload);
  } catch (err) {
    console.error('Error in /api/admin/unclaimed-items:', err);
    return res.status(500).json({ message: 'Failed to load unclaimed items.' });
  }
});

app.post('/api/admin/shop-items/create', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const rawName = String(req.body?.name || '').trim();
    const rawDescription = String(req.body?.description || '').trim();
    const price = Number(req.body?.price);
    const priceItemName = String(req.body?.priceItemName || '').trim();
    const quantity = Number.isFinite(Number(req.body?.quantity)) ? Number(req.body?.quantity) : 1;
    const isHidden = req.body?.isHidden ? 1 : 0;
    const isRedeemable = req.body?.isRedeemable === false || req.body?.isRedeemable === 0 ? 0 : 1;
    const requestedAvailability = req.body?.isAvailable;
    const isAvailable = isHidden
      ? 0
      : (requestedAvailability === false || requestedAvailability === 0 ? 0 : 1);

    if (!rawName || !rawDescription || !Number.isSafeInteger(price) || price <= 0 || !Number.isSafeInteger(quantity) || quantity < 0) {
      return res.status(400).json({ message: 'Invalid item data.' });
    }

    const priceItem = priceItemName
      ? await dbGet(`SELECT itemID, name FROM items WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))`, [priceItemName])
      : null;
    if (priceItemName && !priceItem) {
      return res.status(400).json({ message: `Payment item "${priceItemName}" does not exist.` });
    }
    if (priceItem && priceItem.name.toLowerCase() === rawName.toLowerCase()) {
      return res.status(400).json({ message: 'An item cannot be priced in itself.' });
    }

    await dbRun(
      `INSERT INTO items (name, description, price, price_item_id, quantity, isAvailable, isHidden, isRedeemable)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [rawName, rawDescription, price, priceItem?.itemID || null, quantity, isAvailable, isHidden, isRedeemable]
    );

    await logAdminChange(req.user.userId, 'Shop item created', [
      `Name: "${rawName}"`,
      `Price: ${price}${priceItem ? ` × ${priceItem.name}` : ' Volts'}`,
      `Quantity: ${quantity}`,
      `Available: ${isAvailable ? 'Yes' : 'No'}`,
      `Hidden: ${isHidden ? 'Yes' : 'No'}`,
      `Redeemable: ${isRedeemable ? 'Yes' : 'No'}`,
    ]);

    return res.json({ message: 'Shop item created.' });
  } catch (err) {
    console.error('Error creating shop item:', err);
    const message = err?.message?.includes('UNIQUE')
      ? 'Item name already exists.'
      : 'Failed to create shop item.';
    return res.status(500).json({ message });
  }
});

app.post('/api/admin/shop-items/:id/update', authenticateToken, requireAdmin, async (req, res) => {
  try {
    const itemId = Number(req.params.id);
    if (!Number.isFinite(itemId)) {
      return res.status(400).json({ message: 'Invalid item ID.' });
    }

    const existing = await dbGet(`SELECT * FROM items WHERE itemID = ?`, [itemId]);
    if (!existing) {
      return res.status(404).json({ message: 'Item not found.' });
    }

    const rawName = String(req.body?.name || '').trim();
    const rawDescription = String(req.body?.description || '').trim();
    const price = Number(req.body?.price);
    const hasPriceItemUpdate = Object.prototype.hasOwnProperty.call(req.body || {}, 'priceItemName');
    const priceItemName = String(req.body?.priceItemName || '').trim();
    const quantity = Number.isFinite(Number(req.body?.quantity)) ? Number(req.body?.quantity) : existing.quantity;
    const isHidden = req.body?.isHidden ? 1 : 0;
    const isRedeemable = req.body?.isRedeemable === false || req.body?.isRedeemable === 0 ? 0 : 1;
    const requestedAvailability = req.body?.isAvailable;
    const isAvailable = isHidden
      ? 0
      : (requestedAvailability === false || requestedAvailability === 0 ? 0 : 1);

    if (!rawName || !rawDescription || !Number.isSafeInteger(price) || price <= 0 || !Number.isSafeInteger(quantity) || quantity < 0) {
      return res.status(400).json({ message: 'Invalid item data.' });
    }

    const priceItem = priceItemName
      ? await dbGet(`SELECT itemID, name FROM items WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))`, [priceItemName])
      : null;
    if (hasPriceItemUpdate && priceItemName && !priceItem) {
      return res.status(400).json({ message: `Payment item "${priceItemName}" does not exist.` });
    }
    if (priceItem?.itemID === itemId) {
      return res.status(400).json({ message: 'An item cannot be priced in itself.' });
    }
    const finalPriceItemId = hasPriceItemUpdate ? (priceItem?.itemID || null) : (existing.price_item_id || null);

    await dbRun(
      `UPDATE items
       SET name = ?, description = ?, price = ?, price_item_id = ?, quantity = ?, isAvailable = ?, isHidden = ?, isRedeemable = ?
       WHERE itemID = ?`,
      [rawName, rawDescription, price, finalPriceItemId, quantity, isAvailable, isHidden, isRedeemable, itemId]
    );

    const changes = [];
    if (existing.name !== rawName) changes.push(`Name: "${existing.name}" -> "${rawName}"`);
    if (existing.description !== rawDescription) changes.push('Description updated');
    if (Number(existing.price) !== price) changes.push(`Price: ${existing.price} -> ${price}`);
    if ((existing.price_item_id || null) !== finalPriceItemId) {
      changes.push(`Payment: ${existing.price_item_id ? 'item' : 'Volts'} -> ${priceItem?.name || 'Volts'}`);
    }
    if (Number(existing.quantity) !== quantity) changes.push(`Quantity: ${existing.quantity} -> ${quantity}`);
    if (Number(existing.isAvailable) !== isAvailable) changes.push(`Available: ${existing.isAvailable ? 'Yes' : 'No'} -> ${isAvailable ? 'Yes' : 'No'}`);
    if (Number(existing.isHidden || 0) !== isHidden) changes.push(`Hidden: ${existing.isHidden ? 'Yes' : 'No'} -> ${isHidden ? 'Yes' : 'No'}`);
    if (Number(existing.isRedeemable ?? 1) !== isRedeemable) changes.push(`Redeemable: ${existing.isRedeemable ? 'Yes' : 'No'} -> ${isRedeemable ? 'Yes' : 'No'}`);

    await logAdminChange(req.user.userId, `Shop item updated (#${itemId})`, changes);

    return res.json({ message: 'Shop item updated.' });
  } catch (err) {
    console.error('Error updating shop item:', err);
    const message = err?.message?.includes('UNIQUE')
      ? 'Item name already exists.'
      : 'Failed to update shop item.';
    return res.status(500).json({ message });
  }
});

app.post('/api/admin/shop-items/:id/delete', authenticateToken, requireAdmin, async (req, res) => {
  const itemId = Number(req.params.id);
  if (!Number.isFinite(itemId)) {
    return res.status(400).json({ message: 'Invalid item ID.' });
  }

  try {
    const existing = await dbGet(`SELECT name FROM items WHERE itemID = ?`, [itemId]);
    if (!existing) {
      return res.status(404).json({ message: 'Item not found.' });
    }

    const priceReference = await dbGet(
      `SELECT (SELECT COUNT(*) FROM items WHERE price_item_id = ?) +
              (SELECT COUNT(*) FROM raffles WHERE cost_item_id = ?) AS count`,
      [itemId, itemId]
    );
    if (Number(priceReference?.count) > 0) {
      return res.status(409).json({ message: 'This item is used as a price and cannot be deleted.' });
    }

    await dbRun('BEGIN TRANSACTION');
    await dbRun(`DELETE FROM inventory WHERE itemID = ?`, [itemId]);
    await dbRun(`DELETE FROM items WHERE itemID = ?`, [itemId]);
    await dbRun('COMMIT');

    await logAdminChange(req.user.userId, `Shop item deleted (#${itemId})`, [
      `Name: "${existing.name}"`,
    ]);

    return res.json({ message: 'Shop item deleted.' });
  } catch (err) {
    console.error('Error deleting shop item:', err);
    try { await dbRun('ROLLBACK'); } catch (rollbackErr) {}
    return res.status(500).json({ message: 'Failed to delete shop item.' });
  }
});

/**
 * GET /api/quest-status
 * Returns quest status for current user.
 */
app.get('/api/quest-status', authenticateToken, async (req, res) => {
  const userId = req.user?.userId;
  if (!userId) {
    return res.status(401).json({ message: 'User not authenticated.' });
  }

  try {
    const pending = await dbGet(
      `SELECT submission_id FROM job_submissions
       WHERE userID = ? AND status = 'pending'
       ORDER BY created_at DESC
       LIMIT 1`,
      [userId]
    );

    if (pending) {
      return res.json({ status: 'awaiting_submission' });
    }

    const activeJob = await dbGet(
      `SELECT jobID FROM job_assignees WHERE userID = ?`,
      [userId]
    );

    if (activeJob) {
      return res.json({ status: 'active_quest' });
    }

    return res.json({ status: 'no_quest' });
  } catch (err) {
    console.error('Error in /api/quest-status:', err);
    return res.status(500).json({ message: 'Failed to fetch quest status.' });
  }
});

/**
 * GET /api/chat/messages
 * Returns recent chat messages (authenticated).
 */
async function requireChatRoom(req, res, next) {
  const room = req.query.room ?? '0';
  if (typeof room !== 'string' || !/^\d+$/.test(room) || !Number.isSafeInteger(Number(room))) {
    return res.status(400).json({ message: 'Invalid chat room.' });
  }
  try {
    if (!(await chatSchemaReady)) return res.status(503).json({ message: 'Chat is unavailable.' });
    req.chatRoom = Number(room);
    if (req.chatRoom && !(await dbGet('SELECT id FROM chat_rooms WHERE id = ? AND deleted_at IS NULL', [req.chatRoom]))) {
      return res.status(404).json({ message: 'This chat room is no longer available.' });
    }
    return next();
  } catch (error) {
    console.error('Failed to load chat room:', error);
    return res.status(500).json({ message: 'Could not load this chat room.' });
  }
}

app.get('/api/chat/rooms', authenticateToken, async (req, res) => {
  try {
    if (!(await chatSchemaReady)) return res.status(503).json({ message: 'Chat is unavailable.' });
    res.set('Cache-Control', 'no-store');
    const rooms = await dbAll('SELECT id, name FROM chat_rooms WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE');
    return res.json([{ id: 0, name: 'Robo Lounge' }, ...rooms]);
  } catch (error) {
    return res.status(500).json({ message: 'Could not load chat rooms.' });
  }
});

app.post('/api/chat/rooms', authenticatePrivateChat, requireAdmin, async (req, res) => {
  const name = typeof req.body?.name === 'string' ? req.body.name.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 48 || /[\u0000-\u001f\u007f]/.test(name) || name.toLowerCase() === 'robo lounge') {
    return res.status(400).json({ message: 'Choose a room name of up to 48 characters. Robo Lounge is reserved.' });
  }
  try {
    if (!(await chatSchemaReady)) return res.status(503).json({ message: 'Chat is unavailable.' });
    const result = await dbRunWithChanges('INSERT INTO chat_rooms (name) VALUES (?)', [name]);
    return res.status(201).json({ id: result.lastID, name });
  } catch (error) {
    if (error.code === 'SQLITE_CONSTRAINT') return res.status(409).json({ message: 'That room name is already in use.' });
    console.error('Failed to create chat room:', error);
    return res.status(500).json({ message: 'Could not create the room.' });
  }
});

app.delete('/api/chat/rooms/:id', authenticatePrivateChat, requireAdmin, async (req, res) => {
  const room = Number(req.params.id);
  if (!/^\d+$/.test(req.params.id) || !Number.isSafeInteger(room) || room < 1) {
    return res.status(400).json({ message: 'Choose a room other than Robo Lounge.' });
  }
  try {
    if (!(await chatSchemaReady)) return res.status(503).json({ message: 'Chat is unavailable.' });
    const result = await dbRunWithChanges(
      "UPDATE chat_rooms SET deleted_at = strftime('%s', 'now') WHERE id = ? AND deleted_at IS NULL", [room]);
    return result.changes ? res.json({ success: true }) : res.status(404).json({ message: 'Room unavailable.' });
  } catch (error) {
    console.error('Failed to delete chat room:', error);
    return res.status(500).json({ message: 'Could not delete the room.' });
  }
});

app.get('/api/chat/messages', authenticateToken, requireChatRoom, async (req, res) => {
  const requestedLimit = Number(req.query.limit);
  const limit = Number.isInteger(requestedLimit) && requestedLimit > 0 ? Math.min(requestedLimit, 200) : 50;
  try {
    return await sendChatPage(req, res, {
      dbGet, dbAll, legacyLimit: limit,
      messages: (filter, direction, params) => dbAll(`
        SELECT m.id, m.userID, m.username, m.message, m.is_admin, m.created_at, m.reply_to AS replyTo,
               substr(p.message, 1, 120) AS replyMessage, p.username AS replyAuthor
        FROM chat_messages m LEFT JOIN chat_messages p ON p.id = m.reply_to AND p.room_id = m.room_id
        WHERE m.room_id = ? ${filter}
        ORDER BY m.id ${direction} LIMIT ?
      `, [req.chatRoom, ...params]),
      changes: {
        latest: 'SELECT COALESCE(MAX(id), 0) AS id FROM chat_message_removals WHERE room_id = ?',
        sql: 'SELECT id, message_id AS messageId, 1 AS removed FROM chat_message_removals WHERE room_id = ? AND id > ? ORDER BY id LIMIT ?',
        params: [req.chatRoom],
      },
    });
  } catch (err) {
    console.error('Error in /api/chat/messages:', err);
    return res.status(500).json({ message: 'Failed to load chat.' });
  }
});

/**
 * POST /api/chat/messages
 * Creates a chat message (authenticated).
 */
app.post('/api/chat/messages', authenticateToken, requireChatRoom, async (req, res) => {
  const userId = req.user?.userId;
  const username = req.user?.username || 'Unknown';
  const message = typeof req.body?.message === 'string' ? req.body.message.trim() : '';
  const replyTo = req.body?.replyTo ?? null;
  if (replyTo !== null && (!Number.isSafeInteger(replyTo) || replyTo < 1)) {
    return res.status(400).json({ message: 'Invalid reply target.' });
  }

  if (!userId) return res.status(401).json({ message: 'User not authenticated.' });
  if (!message) return res.status(400).json({ message: 'Message is required.' });
  if (message.length > 500) return res.status(400).json({ message: 'Message too long.' });

  try {
    const admin = await isAdmin(userId);
    const room = req.chatRoom;
    const result = await dbRunWithChanges(`
      INSERT INTO chat_messages (userID, username, message, is_admin, room_id, reply_to)
      SELECT ?, ?, ?, ?, ?, ?
      WHERE (? = 0 OR EXISTS (SELECT 1 FROM chat_rooms WHERE id = ? AND deleted_at IS NULL))
        AND (? IS NULL OR EXISTS (SELECT 1 FROM chat_messages WHERE id = ? AND room_id = ?))
    `, [userId, username, message, admin ? 1 : 0, room, replyTo, room, room, replyTo, replyTo, room]);
    if (!result.changes) return res.status(404).json({ message: 'The room or message you are replying to is unavailable.' });
    return res.json({ success: true });
  } catch (err) {
    console.error('Error in /api/chat/messages:', err);
    return res.status(500).json({ message: 'Failed to send message.' });
  }
});

app.delete('/api/chat/messages/:id', authenticatePrivateChat, requireAdmin, async (req, res) => {
  const { id } = req.params;
  if (!/^\d+$/.test(id) || !Number.isSafeInteger(Number(id)) || Number(id) < 1) {
    return res.status(400).json({ message: 'Invalid message ID.' });
  }
  try {
    if (!(await chatSchemaReady)) return res.status(503).json({ message: 'Chat is unavailable.' });
    const result = await dbRunWithChanges('DELETE FROM chat_messages WHERE id = ?', [Number(id)]);
    if (!result.changes) return res.status(404).json({ message: 'Message has already been removed.' });
    return res.json({ success: true });
  } catch (error) {
    console.error('Failed to remove public chat message:', error);
    return res.status(500).json({ message: 'Could not remove this message.' });
  }
});

/**
 * POST /api/chat/ping
 * Updates chat presence (authenticated).
 */
app.post('/api/chat/ping', authenticateToken, async (req, res) => {
  const userId = req.user?.userId;
  const username = req.user?.username || 'Unknown';
  if (!userId) return res.status(401).json({ message: 'User not authenticated.' });

  try {
    await dbRun(
      `INSERT INTO chat_presence (userID, username, last_seen)
       VALUES (?, ?, ?)
       ON CONFLICT(userID) DO UPDATE SET
         username = excluded.username,
         last_seen = excluded.last_seen`,
      [userId, username, Math.floor(Date.now() / 1000)]
    );
    return res.json({ success: true });
  } catch (err) {
    console.error('Error in /api/chat/ping:', err);
    return res.status(500).json({ message: 'Failed to update presence.' });
  }
});

/**
 * GET /api/chat/presence
 * Returns who is online now and who was seen in last 9 minutes.
 */
app.get('/api/chat/presence', authenticateToken, async (req, res) => {
  try {
    const now = Math.floor(Date.now() / 1000);
    const cutoff = now - 15;
    const rows = await dbAll(
      `SELECT userID, username, last_seen
       FROM chat_presence
       WHERE last_seen >= ?
       ORDER BY last_seen DESC`,
      [cutoff]
    );

    const online = (rows || []).map((row) => ({
      userID: row.userID,
      username: row.username,
    }));

    return res.json({ online });
  } catch (err) {
    console.error('Error in /api/chat/presence:', err);
    return res.status(500).json({ message: 'Failed to load presence.' });
  }
});

/**
 * POST /api/admin/submissions/:submissionId/complete
 * Marks a submission complete and rewards volts (admin only).
 */
app.post('/api/admin/submissions/:submissionId/complete', authenticateToken, requireAdmin, async (req, res) => {
  const { submissionId } = req.params;
  const rewardAmount = Number(req.body?.rewardAmount);

  if (!Number.isFinite(rewardAmount) || rewardAmount < 0) {
    return res.status(400).json({ message: 'Invalid reward amount.' });
  }

  try {
    const submission = await dbGet(
      `SELECT submission_id, userID, title, description, image_url, status
       FROM job_submissions
       WHERE submission_id = ?`,
      [submissionId]
    );

    if (!submission) {
      return res.status(404).json({ message: 'Submission not found.' });
    }

    if (submission.status !== 'pending') {
      return res.status(400).json({ message: 'Submission already processed.' });
    }

    const completionResult = await dbHelpers.completePendingJobSubmissions(
      submission.userID,
      [submission.submission_id],
      rewardAmount
    );

    if (!completionResult.success) {
      return res.status(400).json({ message: 'Submission already processed.' });
    }

    try {
      const channelId = QUEST_SUBMISSION_CHANNEL_ID;
      if (channelId) {
        const channel = await client.channels.fetch(channelId);
        if (channel) {
          const userTag = await resolveUsername(submission.userID);
          const adminTag = await resolveUsername(req.user.userId);
          const embed = new EmbedBuilder()
            .setTitle('✅ Quest Marked Complete')
            .setColor(SUBMISSION_EMBED_COLORS.questComplete)
            .addFields(
              { name: 'User', value: userTag, inline: true },
              { name: 'Marked By', value: adminTag, inline: true },
              { name: 'Volts Awarded', value: String(rewardAmount), inline: true },
              { name: 'Title', value: submission.title || '—', inline: false },
              { name: 'Description', value: submission.description || '—', inline: false }
            )
            .setTimestamp();
          if (submission.image_url) {
            embed.setImage(submission.image_url);
            embed.addFields({
              name: 'Image',
              value: `[View Image](${submission.image_url})`,
              inline: false,
            });
          }
          await channel.send({ embeds: [embed] });
        }
      }
    } catch (notifyErr) {
      console.error('❌ Failed to send completion message:', notifyErr);
    }

    return res.json({ message: 'Submission completed.', rewardAmount });
  } catch (err) {
    console.error('Error completing submission:', err);
    return res.status(500).json({ message: 'Failed to complete submission.' });
  }
});

app.post('/api/admin/submissions/:submissionId/fail', authenticateToken, requireAdmin, async (req, res) => {
  const submissionId = Number(req.params.submissionId);
  if (!/^\d+$/.test(req.params.submissionId) || !Number.isSafeInteger(submissionId) || submissionId < 1) {
    return res.status(400).json({ message: 'Invalid submission ID.' });
  }

  try {
    const result = await dbRunWithChanges(
      `UPDATE job_submissions SET status = 'failed'
       WHERE submission_id = ? AND status = 'pending'`,
      [submissionId]
    );
    if (!result.changes) {
      return res.status(404).json({ message: 'This submission is no longer pending.' });
    }
    return res.json({ message: 'Quest marked failed and removed from pending review.' });
  } catch (error) {
    console.error('Error failing submission:', error);
    return res.status(500).json({ message: 'Failed to update submission.' });
  }
});

app.post('/api/admin/x-submissions/:userID/complete', authenticateToken, requireAdmin, async (req, res) => {
  const userID = String(req.params.userID || '').trim();
  const totalReward = Number(req.body?.totalReward);

  if (!/^\d{17,20}$/.test(userID)) {
    return res.status(400).json({ message: 'Invalid Discord user ID.' });
  }
  if (!Number.isInteger(totalReward) || totalReward < 0) {
    return res.status(400).json({ message: 'Enter a valid whole-number Volt amount.' });
  }

  try {
    const submissions = await dbHelpers.getPendingXQuestSubmissions(userID);
    if (!submissions.length) {
      return res.status(404).json({ message: 'No pending X quests found for this user.' });
    }

    const result = await dbHelpers.completePendingXQuestSubmissions(userID, totalReward, req.user.userId);
    if (!result.success) {
      return res.status(400).json({ message: 'These X quests were already processed.' });
    }

    try {
      if (QUEST_SUBMISSION_CHANNEL_ID) {
        const [userTag, adminTag] = await Promise.all([
          resolveUsername(userID),
          resolveUsername(req.user.userId),
        ]);
        const links = submissions
          .map((submission, index) => `• ${submission.action} — [View Tweet ${index + 1}](${submission.tweet_url})`)
          .join('\n')
          .slice(0, 1024);
        const embed = new EmbedBuilder()
          .setTitle('✅ X Quests Marked Complete')
          .setColor(SUBMISSION_EMBED_COLORS.questComplete)
          .addFields(
            { name: 'User', value: userTag, inline: true },
            { name: 'Marked By', value: adminTag, inline: true },
            { name: 'Total Volts Awarded', value: String(result.totalReward), inline: true },
            { name: 'Completed X Quests', value: links || '—' }
          )
          .setTimestamp();
        await sendVoltBotMessage(QUEST_SUBMISSION_CHANNEL_ID, { embeds: [embed] });
      }
    } catch (notifyErr) {
      console.error('❌ Failed to send X quest completion message:', notifyErr);
    }

    return res.json({
      message: `Completed ${result.completedCount} X quest(s).`,
      completedCount: result.completedCount,
      totalReward: result.totalReward,
    });
  } catch (err) {
    console.error('Error completing X quest submissions:', err);
    return res.status(500).json({ message: 'Failed to complete X quest submissions.' });
  }
});

/**
 * POST /api/admin/giveaways/:id/update
 */
app.post('/api/admin/giveaways/:id/update', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { giveaway_name, prize, winners, end_time, repeat } = req.body || {};

  try {
    const existing = await dbGet(`SELECT * FROM giveaways WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Giveaway not found.' });

    const updates = [];
    const params = [];
    const changes = [];

    if (giveaway_name !== undefined && giveaway_name !== existing.giveaway_name) {
      updates.push('giveaway_name = ?'); params.push(giveaway_name);
      changes.push(`Name: "${existing.giveaway_name}" -> "${giveaway_name}"`);
    }
    if (prize !== undefined && prize !== existing.prize) {
      updates.push('prize = ?'); params.push(prize);
      changes.push(`Prize: "${existing.prize}" -> "${prize}"`);
    }
    if (winners !== undefined && Number(winners) !== existing.winners) {
      updates.push('winners = ?'); params.push(Number(winners));
      changes.push(`Winners: ${existing.winners} -> ${Number(winners)}`);
    }
    if (end_time !== undefined && Number(end_time) !== existing.end_time) {
      updates.push('end_time = ?'); params.push(Number(end_time));
      changes.push(`End: ${existing.end_time} -> ${Number(end_time)}`);
    }
    if (repeat !== undefined && Number(repeat) !== existing.repeat) {
      updates.push('repeat = ?'); params.push(Number(repeat));
      changes.push(`Repeat: ${existing.repeat} -> ${Number(repeat)}`);
    }

    if (!updates.length) return res.json({ message: 'No changes.' });
    params.push(id);
    await dbRun(`UPDATE giveaways SET ${updates.join(', ')} WHERE id = ?`, params);

    await logAdminChange(req.user.userId, `Giveaway #${id} updated`, changes);
    return res.json({ message: 'Giveaway updated.' });
  } catch (err) {
    console.error('Error updating giveaway:', err);
    return res.status(500).json({ message: 'Failed to update giveaway.' });
  }
});

app.post('/api/admin/giveaways/:id/stop', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await dbGet(`SELECT * FROM giveaways WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Giveaway not found.' });
    const now = Date.now();
    await dbRun(`UPDATE giveaways SET end_time = ? WHERE id = ?`, [now, id]);
    await logAdminChange(req.user.userId, `Giveaway #${id} stopped`, [`End set to ${now}`]);
    return res.json({ message: 'Giveaway stopped.' });
  } catch (err) {
    console.error('Error stopping giveaway:', err);
    return res.status(500).json({ message: 'Failed to stop giveaway.' });
  }
});

app.post('/api/admin/giveaways/:id/start', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const durationHours = Number(req.body?.durationHours) || 24;
  try {
    const existing = await dbGet(`SELECT * FROM giveaways WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Giveaway not found.' });
    const end = Date.now() + durationHours * 60 * 60 * 1000;
    await dbRun(`UPDATE giveaways SET end_time = ? WHERE id = ?`, [end, id]);
    await logAdminChange(req.user.userId, `Giveaway #${id} started`, [`End set to ${end}`]);
    return res.json({ message: 'Giveaway started.' });
  } catch (err) {
    console.error('Error starting giveaway:', err);
    return res.status(500).json({ message: 'Failed to start giveaway.' });
  }
});

/**
 * Title Giveaways admin
 */
app.post('/api/admin/title-giveaways/:id/update', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { giveaway_name, prize, winners, end_time, repeat, is_completed } = req.body || {};
  try {
    const existing = await dbGet(`SELECT * FROM title_giveaways WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Title giveaway not found.' });

    const updates = [];
    const params = [];
    const changes = [];

    if (giveaway_name !== undefined && giveaway_name !== existing.giveaway_name) {
      updates.push('giveaway_name = ?'); params.push(giveaway_name);
      changes.push(`Name: "${existing.giveaway_name}" -> "${giveaway_name}"`);
    }
    if (prize !== undefined && prize !== existing.prize) {
      updates.push('prize = ?'); params.push(prize);
      changes.push(`Prize: "${existing.prize}" -> "${prize}"`);
    }
    if (winners !== undefined && Number(winners) !== existing.winners) {
      updates.push('winners = ?'); params.push(Number(winners));
      changes.push(`Winners: ${existing.winners} -> ${Number(winners)}`);
    }
    if (end_time !== undefined && Number(end_time) !== existing.end_time) {
      updates.push('end_time = ?'); params.push(Number(end_time));
      changes.push(`End: ${existing.end_time} -> ${Number(end_time)}`);
    }
    if (repeat !== undefined && Number(repeat) !== existing.repeat) {
      updates.push('repeat = ?'); params.push(Number(repeat));
      changes.push(`Repeat: ${existing.repeat} -> ${Number(repeat)}`);
    }
    if (is_completed !== undefined && Number(is_completed) !== existing.is_completed) {
      updates.push('is_completed = ?'); params.push(Number(is_completed));
      changes.push(`Completed: ${existing.is_completed} -> ${Number(is_completed)}`);
    }

    if (!updates.length) return res.json({ message: 'No changes.' });
    params.push(id);
    await dbRun(`UPDATE title_giveaways SET ${updates.join(', ')} WHERE id = ?`, params);

    await logAdminChange(req.user.userId, `Title Giveaway #${id} updated`, changes);
    return res.json({ message: 'Title giveaway updated.' });
  } catch (err) {
    console.error('Error updating title giveaway:', err);
    return res.status(500).json({ message: 'Failed to update title giveaway.' });
  }
});

app.post('/api/admin/title-giveaways/:id/stop', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await dbGet(`SELECT * FROM title_giveaways WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Title giveaway not found.' });
    await dbRun(`UPDATE title_giveaways SET is_completed = 1 WHERE id = ?`, [id]);
    await logAdminChange(req.user.userId, `Title Giveaway #${id} stopped`, ['Completed set to 1']);
    return res.json({ message: 'Title giveaway stopped.' });
  } catch (err) {
    console.error('Error stopping title giveaway:', err);
    return res.status(500).json({ message: 'Failed to stop title giveaway.' });
  }
});

app.post('/api/admin/title-giveaways/:id/start', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const durationHours = Number(req.body?.durationHours) || 24;
  try {
    const existing = await dbGet(`SELECT * FROM title_giveaways WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Title giveaway not found.' });
    const end = Date.now() + durationHours * 60 * 60 * 1000;
    await dbRun(`UPDATE title_giveaways SET is_completed = 0, end_time = ? WHERE id = ?`, [end, id]);
    await logAdminChange(req.user.userId, `Title Giveaway #${id} started`, [`End set to ${end}`]);
    return res.json({ message: 'Title giveaway started.' });
  } catch (err) {
    console.error('Error starting title giveaway:', err);
    return res.status(500).json({ message: 'Failed to start title giveaway.' });
  }
});

/**
 * POST /api/admin/title-giveaways/create
 */
app.post('/api/admin/title-giveaways/create', authenticateToken, requireAdmin, async (req, res) => {
  const {
    giveaway_name,
    prize,
    winners = 1,
    end_time,
    repeat = 0,
  } = req.body || {};

  const name = String(giveaway_name || '').trim();
  const finalPrize = String(prize || '').trim();
  const finalWinners = Number(winners);
  const now = Date.now();
  const finalEnd = Number(end_time ?? now + 86_400_000);
  const finalRepeat = Number(repeat);
  if (!name || name.length > 200 || !finalPrize || finalPrize.length > 100 ||
      !Number.isSafeInteger(finalWinners) || finalWinners < 1 ||
      !Number.isSafeInteger(finalRepeat) || finalRepeat < 0 ||
      !Number.isSafeInteger(finalEnd) || finalEnd <= now || finalEnd > 8.64e15) {
    return res.status(400).json({ message: 'Enter a valid name, prize, winner count, duration, and repeat count.' });
  }

  let titles;
  try {
    titles = readConfiguredTitles();
  } catch (err) {
    return res.status(400).json({ message: err.message });
  }

  const created = [];
  const missingReactions = [];
  try {
    const prizeError = await validateTitleGiveawayPrize(finalPrize);
    if (prizeError) return res.status(400).json({ message: prizeError });
    if (!VOLT_BOT_TOKEN) return res.status(503).json({ message: 'The Volt bot token is not configured.' });
    const discord = new REST({ version: '10' }).setToken(VOLT_BOT_TOKEN);
    const postableTypes = new Set([
      ChannelType.GuildText, ChannelType.GuildAnnouncement, ChannelType.GuildVoice, ChannelType.GuildStageVoice,
      ChannelType.AnnouncementThread, ChannelType.PublicThread, ChannelType.PrivateThread,
    ]);
    const destinations = await Promise.all(titles.map(async title => ({
      title,
      channel: await discord.get(Routes.channel(title.channelId)).catch(() => null),
    })));
    const guildId = process.env.GUILD_ID?.trim() || destinations.find(({ channel }) => channel?.guild_id)?.channel.guild_id;
    const invalid = destinations.filter(({ channel }) =>
      !channel?.guild_id || channel.guild_id !== guildId || !postableTypes.has(channel.type)
    );
    if (invalid.length) {
      const names = invalid.map(({ title }) => title.env).join(', ');
      return res.status(400).json({ message: `Check the configured Discord channels for ${names}.` });
    }

    for (const { title, channel } of destinations) {
      const channelId = channel.id;
      try {
        const giveaway = await postTitleGiveaway({
          id: channelId,
          async send({ embeds, files }) {
            const message = await sendVoltBotMessage(channelId, {
              embeds,
              files: files.map(file => ({ path: file.attachment, name: file.name })),
            });
            return {
              id: message.id,
              react: emoji => addVoltBotReaction(channelId, message.id, emoji),
              delete: () => discord.delete(Routes.channelMessage(channelId, message.id)),
            };
          },
        }, {
          giveaway_name: `${name} — ${title.name}`,
          prize: finalPrize,
          winners: finalWinners,
          repeat: finalRepeat,
          duration_ms: finalEnd - now,
        }, finalEnd);
        created.push(title.name);
        if (!giveaway.reactionAdded) missingReactions.push(title.name);
      } catch (err) {
        console.error(`Error posting title giveaway to ${title.env}:`, err);
        const posted = created.length ? ` Already posted: ${created.join(', ')}.` : '';
        return res.status(502).json({
          message: `Could not post the ${title.name} giveaway. Check the bot's channel permissions.${posted}`,
          created,
        });
      }
    }

    await logAdminChange(req.user.userId, 'Title Giveaways created', [
      `Name: "${name}"`, `Prize: "${finalPrize}"`, `Winners per title: ${finalWinners}`,
      `End: ${finalEnd}`, `Repeats per title: ${finalRepeat}`,
    ]).catch(err => console.error('Error logging title giveaway creation:', err));
    const reactionWarning = missingReactions.length
      ? ` Could not add 🏷️ in ${missingReactions.join(', ')}. Check the bot's Add Reactions permission or add it manually.`
      : '';
    return res.json({ message: `Posted ${created.length} title giveaways to Discord.${reactionWarning}`, created });
  } catch (err) {
    console.error('Error creating title giveaway:', err);
    return res.status(500).json({ message: 'Failed to create title giveaway.' });
  }
});

/**
 * Raffles admin
 */
app.post('/api/admin/raffles/:id/update', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const { name, prize, cost, cost_item_name, quantity, winners, end_time } = req.body || {};
  try {
    const existing = await dbGet(`SELECT * FROM raffles WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Raffle not found.' });

    const updates = [];
    const params = [];
    const changes = [];
    const hasCostItemUpdate = Object.prototype.hasOwnProperty.call(req.body || {}, 'cost_item_name');
    const finalCostItemName = String(cost_item_name || '').trim();
    const costItem = finalCostItemName
      ? await getAnyShopItemByName(finalCostItemName)
      : null;
    if (hasCostItemUpdate && finalCostItemName && !costItem) {
      return res.status(400).json({ message: `Payment item "${finalCostItemName}" does not exist.` });
    }
    const finalCostItemId = hasCostItemUpdate ? (costItem?.itemID || null) : (existing.cost_item_id || null);

    if (cost !== undefined && (!Number.isSafeInteger(Number(cost)) || Number(cost) <= 0)) {
      return res.status(400).json({ message: 'Cost must be a positive whole number.' });
    }
    if (quantity !== undefined && (!Number.isSafeInteger(Number(quantity)) || Number(quantity) <= 0)) {
      return res.status(400).json({ message: 'Quantity must be a positive whole number.' });
    }
    if (winners !== undefined && (!Number.isSafeInteger(Number(winners)) || Number(winners) <= 0)) {
      return res.status(400).json({ message: 'Winners must be a positive whole number.' });
    }
    if (end_time !== undefined && (!Number.isFinite(Number(end_time)) || Number(end_time) <= Date.now())) {
      return res.status(400).json({ message: 'End time must be in the future.' });
    }

    if (name !== undefined && name !== existing.name) {
      updates.push('name = ?'); params.push(name);
      changes.push(`Name: "${existing.name}" -> "${name}"`);
    }
    if (prize !== undefined && prize !== existing.prize) {
      updates.push('prize = ?'); params.push(prize);
      changes.push(`Prize: "${existing.prize}" -> "${prize}"`);
    }
    if (cost !== undefined && Number(cost) !== existing.cost) {
      updates.push('cost = ?'); params.push(Number(cost));
      changes.push(`Cost: ${existing.cost} -> ${Number(cost)}`);
    }
    if (hasCostItemUpdate && finalCostItemId !== (existing.cost_item_id || null)) {
      updates.push('cost_item_id = ?'); params.push(finalCostItemId);
      changes.push(`Payment item changed to ${costItem?.name || 'Volts'}`);
    }
    if (quantity !== undefined && Number(quantity) !== existing.quantity) {
      updates.push('quantity = ?'); params.push(Number(quantity));
      changes.push(`Quantity: ${existing.quantity} -> ${Number(quantity)}`);
    }
    if (winners !== undefined && Number(winners) !== existing.winners) {
      updates.push('winners = ?'); params.push(Number(winners));
      changes.push(`Winners: ${existing.winners} -> ${Number(winners)}`);
    }
    if (end_time !== undefined && Number(end_time) !== existing.end_time) {
      updates.push('end_time = ?'); params.push(Number(end_time));
      changes.push(`End: ${existing.end_time} -> ${Number(end_time)}`);
    }

    if (!updates.length) return res.json({ message: 'No changes.' });
    params.push(id);
    await dbRun(`UPDATE raffles SET ${updates.join(', ')} WHERE id = ?`, params);

    const finalRaffleName = name !== undefined ? String(name).trim() : existing.name;
    const finalTicketName = `${finalRaffleName} Raffle Ticket`;
    await dbRun(
      `UPDATE items
       SET name = ?, price = ?, price_item_id = ?
       WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))`,
      [finalTicketName, cost === undefined ? existing.cost : Number(cost), finalCostItemId, `${existing.name} Raffle Ticket`]
    );

    await logAdminChange(req.user.userId, `Raffle #${id} updated`, changes);
    return res.json({ message: 'Raffle updated.' });
  } catch (err) {
    console.error('Error updating raffle:', err);
    return res.status(500).json({ message: 'Failed to update raffle.' });
  }
});

app.post('/api/admin/raffles/:id/stop', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await dbGet(`SELECT * FROM raffles WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Raffle not found.' });
    const now = Date.now();
    await dbRun(`UPDATE raffles SET end_time = ? WHERE id = ?`, [now, id]);
    await logAdminChange(req.user.userId, `Raffle #${id} stopped`, [`End set to ${now}`]);
    return res.json({ message: 'Raffle stopped.' });
  } catch (err) {
    console.error('Error stopping raffle:', err);
    return res.status(500).json({ message: 'Failed to stop raffle.' });
  }
});

app.post('/api/admin/raffles/:id/start', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const durationHours = Number(req.body?.durationHours) || 24;
  try {
    const existing = await dbGet(`SELECT * FROM raffles WHERE id = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Raffle not found.' });
    const end = Date.now() + durationHours * 60 * 60 * 1000;
    await dbRun(`UPDATE raffles SET end_time = ? WHERE id = ?`, [end, id]);
    await logAdminChange(req.user.userId, `Raffle #${id} started`, [`End set to ${end}`]);
    return res.json({ message: 'Raffle started.' });
  } catch (err) {
    console.error('Error starting raffle:', err);
    return res.status(500).json({ message: 'Failed to start raffle.' });
  }
});

/**
 * Job list admin
 */
app.post('/api/admin/joblist', authenticateToken, requireAdmin, async (req, res) => {
  const description = String(req.body?.description || '').trim();
  if (!description) return res.status(400).json({ message: 'Description required.' });
  try {
    const { cooldownValue, cooldownUnit } = normalizeCooldownInput(
      req.body?.cooldown_value,
      req.body?.cooldown_unit
    );
    await dbRun(
      `INSERT INTO joblist (description, cooldown_value, cooldown_unit) VALUES (?, ?, ?)`,
      [description, cooldownValue, cooldownUnit]
    );
    await renumberJobs();
    const cooldownLabel = cooldownValue && cooldownUnit ? ` (Cooldown: ${cooldownValue} ${cooldownUnit}${cooldownValue === 1 ? '' : 's'})` : '';
    await logAdminChange(req.user.userId, 'Job list updated', [`Added quest: "${description}"${cooldownLabel}`]);
    return res.json({ message: 'Job added.' });
  } catch (err) {
    console.error('Error adding job:', err);
    const status = err?.message && err.message.toLowerCase().includes('cooldown') ? 400 : 500;
    return res.status(status).json({ message: err?.message || 'Failed to add job.' });
  }
});

app.post('/api/admin/joblist/:id/update', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  const description = String(req.body?.description || '').trim();
  if (!description) return res.status(400).json({ message: 'Description required.' });
  try {
    const existing = await dbGet(
      `SELECT description, cooldown_value, cooldown_unit FROM joblist WHERE jobID = ?`,
      [id]
    );
    if (!existing) return res.status(404).json({ message: 'Job not found.' });
    const { cooldownValue, cooldownUnit } = normalizeCooldownInput(
      req.body?.cooldown_value,
      req.body?.cooldown_unit
    );
    await dbRun(
      `UPDATE joblist SET description = ?, cooldown_value = ?, cooldown_unit = ? WHERE jobID = ?`,
      [description, cooldownValue, cooldownUnit, id]
    );
    const beforeCooldown = existing.cooldown_value && existing.cooldown_unit
      ? `${existing.cooldown_value} ${existing.cooldown_unit}${existing.cooldown_value === 1 ? '' : 's'}`
      : 'None';
    const afterCooldown = cooldownValue && cooldownUnit
      ? `${cooldownValue} ${cooldownUnit}${cooldownValue === 1 ? '' : 's'}`
      : 'None';
    await logAdminChange(req.user.userId, 'Job list updated', [
      `Updated quest #${id}: "${existing.description}" -> "${description}"`,
      `Cooldown: ${beforeCooldown} -> ${afterCooldown}`,
    ]);
    return res.json({ message: 'Job updated.' });
  } catch (err) {
    console.error('Error updating job:', err);
    const status = err?.message && err.message.toLowerCase().includes('cooldown') ? 400 : 500;
    return res.status(status).json({ message: err?.message || 'Failed to update job.' });
  }
});

app.post('/api/admin/joblist/:id/delete', authenticateToken, requireAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const existing = await dbGet(`SELECT description FROM joblist WHERE jobID = ?`, [id]);
    if (!existing) return res.status(404).json({ message: 'Job not found.' });
    await dbRun(`DELETE FROM job_assignees WHERE jobID = ?`, [id]);
    await dbRun(`DELETE FROM joblist WHERE jobID = ?`, [id]);
    await renumberJobs();
    await logAdminChange(req.user.userId, 'Job list updated', [
      `Deleted quest #${id}: "${existing.description}"`,
    ]);
    return res.json({ message: 'Job deleted.' });
  } catch (err) {
    console.error('Error deleting job:', err);
    return res.status(500).json({ message: 'Failed to delete job.' });
  }
});

/**
 * GET /api/shop
 */
app.get('/api/shop', (req, res) => {
  db.all(
    `SELECT i.itemID AS id, i.name, i.price, i.price_item_id,
            payment.name AS price_item_name, i.description, i.quantity
     FROM items i
     LEFT JOIN items payment ON payment.itemID = i.price_item_id
     WHERE i.isAvailable = 1
       AND i.quantity > 0
       AND COALESCE(i.isHidden, 0) = 0`,
    [],
    (err, rows) => {
      if (err) {
        console.error('Error fetching shop items:', err);
        return res.status(500).json({ error: 'Failed to fetch shop items.' });
      }
      if (!rows || rows.length === 0) {
        return res.status(404).json({ message: 'No items found in the shop.' });
      }
      res.json(rows);
    }
  );
});

/**
 * GET /api/raffles/active
 * Returns active raffles (end_time > now) for client filtering.
 */
app.get('/api/raffles/active', async (req, res) => {
  try {
    const rows = await getActiveRaffles();
    return res.json(rows || []);
  } catch (err) {
    console.error('Error fetching active raffles:', err);
    return res.status(500).json({ message: 'Failed to fetch active raffles.' });
  }
});

/**
 * GET /api/jobs
 * Return a list of jobs with user mappings resolved,
 * including assignee links to their Discord profiles.
 */
app.get('/api/jobs', async (req, res) => {
  try {
    db.all(
      `
      SELECT j.jobID, j.description, j.cooldown_value, j.cooldown_unit, GROUP_CONCAT(ja.userID) as assignees
      FROM joblist j
      LEFT JOIN job_assignees ja ON j.jobID = ja.jobID
      GROUP BY j.jobID
      `,
      [],
      (err, rows) => {
        if (err) {
          console.error('Error fetching jobs:', err);
          return res.status(500).json({ error: 'Failed to fetch jobs.' });
        }

        const jobs = rows.map((job) => ({
          jobID: job.jobID,
          description: job.description,
          cooldown_value: job.cooldown_value ?? null,
          cooldown_unit: job.cooldown_unit ?? null,
          assignees: job.assignees ? job.assignees.split(',') : [],
        }));

        res.json(jobs);
      }
    );
  } catch (err) {
    console.error('Error in /api/jobs route:', err);
    res.status(500).json({ error: 'Internal server error' });
  }
});

/**
 * GET /api/resolveUser/:userId
 * Resolve a user ID to a username.
 */
app.get('/api/resolveUser/:userId', authenticateToken, async (req, res) => {
  const { userId } = req.params;
  try {
    const username = await resolveUsername(userId); // Your database or API logic here
    res.json({ username });
  } catch (error) {
    console.error(`Error resolving user ID ${userId}:`, error);
    res.json({ username: null });
  }
});

/**
 * GET /api/discord-user/:userId
 * Return Discord profile info, including avatar URL.
 */
app.get('/api/discord-user/:userId', authenticateToken, async (req, res) => {
  const { userId } = req.params;
  if (!userId) {
    return res.status(400).json({ message: 'User ID is required.' });
  }

  try {
    const info = await fetchDiscordUserInfo(userId);
    if (!info) {
      return res.status(404).json({ message: 'Discord user not found.' });
    }
    return res.json(info);
  } catch (error) {
    console.error(`Error fetching Discord user info for ID ${userId}:`, error);
    return res.status(500).json({ message: 'Failed to fetch Discord user info.' });
  }
});

/**
 * GET /api/resolveChannel/:channelId
 * Resolve a channel ID to a channel name.
 */
app.get('/api/resolveChannel/:channelId', async (req, res) => {
  const { channelId } = req.params;
  try {
    const channelName = await resolveChannelName(channelId);
    res.json({ channelName });
  } catch (error) {
    console.error(`Error resolving channel ID ${channelId}:`, error);
    res.json({ channelName: `UnknownChannel (${channelId})` });
  }
});

/**
 * GET /api/holder/:discordId
 * Return a single holder profile from Robo-Check holders.json.
 */
app.get('/api/holder/wallet/:walletAddress', authenticateToken, async (req, res) => {
  const { walletAddress } = req.params;
  res.json(await mergeHolderWithProfileDetails(findHolderByWalletAddress(walletAddress)));
});

app.get('/api/holder/twitter/:twitterHandle', authenticateToken, async (req, res) => {
  const { twitterHandle } = req.params;
  res.json(await mergeHolderWithProfileDetails(findHolderByTwitterHandle(twitterHandle)));
});

app.get('/api/holder/username/:username', authenticateToken, async (req, res) => {
  try {
    const { username } = req.params;
    res.json(await mergeHolderWithProfileDetails(await findHolderByUsername(username)));
  } catch (error) {
    console.error('Error in /api/holder/username route:', error);
    res.status(500).json({ message: 'Failed to load holder profile.' });
  }
});

app.get('/api/holder/:discordId', authenticateToken, async (req, res) => {
  const { discordId } = req.params;
  res.json(await mergeHolderWithProfileDetails(findHolderByDiscordId(discordId), discordId));
});

/**
 * Example implementation of resolveChannelName.
 * Replace with your actual logic to resolve channel names.
 */
async function resolveChannelName(channelId) {
  const mockChannelMap = {
    '1027625627983028265': 'robo-culture',
    '1015078531526574141': 'robo-chat',
    '1336779333641179146': 'playground',
  };
  return mockChannelMap[channelId] || `UnknownChannel (${channelId})`;
}

/**
 * GET /api/giveaways
 * If you want *all* giveaways, do:
 */
app.get('/api/giveaways', (req, res) => {
  db.all(`SELECT * FROM giveaways`, [], (err, rows) => {
    if (err) {
      console.error('Error fetching giveaways:', err);
      return res.status(500).json({ error: 'Failed to fetch giveaways.' });
    }
    res.json(rows);
  });
});

/**
 * GET /api/giveaways/active
 * Only return those that haven't ended yet (assuming end_time is a numeric ms timestamp).
 */
app.get('/api/giveaways/active', (req, res) => {
  const now = Date.now();
  db.all(`SELECT * FROM giveaways WHERE end_time > ?`, [now], (err, rows) => {
    if (err) {
      console.error('Error fetching active giveaways:', err);
      return res.status(500).json({ error: 'Failed to fetch active giveaways.' });
    }
    res.json(rows);
  });
});

/**
 * GET /api/console
 * Serve a compact, normalized log feed for the dashboard.
 */
app.get('/api/console', (req, res) => {
  const consoleFilePath = path.join(__dirname, '..', 'console.json');
  const requestedLimit = Number.parseInt(req.query.limit, 10);
  const limit = Number.isFinite(requestedLimit)
    ? Math.max(10, Math.min(requestedLimit, 160))
    : 80;

  fs.readFile(consoleFilePath, 'utf8', (err, data) => {
    if (err) {
      console.error('Error reading console.json:', err);
      return res.status(500).json({ error: 'Failed to read console logs.' });
    }

    try {
      let logs = JSON.parse(data);

      // Ensure logs is an array before processing
      if (!Array.isArray(logs)) {
        throw new Error('console.json does not contain an array.');
      }

      const normalizedLogs = logs.slice(-limit).map((entry) => {
        const rawMessage = String(entry?.message || entry?.msg || 'Unknown message');
        const [summary, ...detailLines] = rawMessage.split('\n');
        let message = summary.trim() || 'Unknown message';
        let details = detailLines.join('\n').trim();
        let level = String(entry?.level || '').toLowerCase();
        if (!['debug', 'info', 'warn', 'error'].includes(level)) {
          if (/\[debug\]|\bdebug:/i.test(message)) level = 'debug';
          else if (/\[warn\]|⚠️|\bwarn(?:ing)?:/i.test(message)) level = 'warn';
          else if (/\[error\]|❌|🚨|\berror:/i.test(message)) level = 'error';
          else level = 'info';
        }
        if (/^(?:\[debug\]|Scanning directory:|Entering subdirectory:|Found command file:|Loaded command:|✅ .* table is ready\.|✅ Loaded message counts|Connected to SQLite|🔄 Initializing database|✅ Database initialization complete|✅ "type" column already exists|🔄 Checking active|(?:🚦|🔄) Restoring|(?:📅|⏳) Scheduled|⏳ Rescheduled title giveaway|Daily rewards reset scheduled|⏳ Scheduling daily rewards reset)/i.test(message)) {
          level = 'debug';
        }
        if (/DeprecationWarning: The ready event has been renamed to clientReady/i.test(message)) {
          level = 'debug';
        }
        const unknownMemberMatch = message.match(/^Error fetching member (\d+) in guild \d+:.*Unknown User/i);
        if (unknownMemberMatch) {
          level = 'warn';
          message = `Ignored role check for Discord user ${unknownMemberMatch[1]}: user no longer exists.`;
          details = '';
        }
        return {
          timestamp: entry?.timestamp || entry?.time || null,
          level,
          message: message.replace(/^\[(?:debug|info|warn|error)\]\s*/i, ''),
          details: details || null,
        };
      });

      // Collapse identical messages emitted in the same short burst, even when
      // another noisy message was interleaved between them.
      const recentByMessage = new Map();
      const compactLogs = normalizedLogs.reduce((result, entry) => {
        const key = `${entry.level}\u0000${entry.message}\u0000${entry.details || ''}`;
        const entryTime = new Date(entry.timestamp || 0).getTime();
        const recent = recentByMessage.get(key);
        if (recent && Number.isFinite(entryTime) && entryTime - recent.lastTime <= 2000) {
          recent.item.timestamp = entry.timestamp;
          recent.item.repeatCount += 1;
          recent.lastTime = entryTime;
        } else {
          const item = { ...entry, repeatCount: 1 };
          result.push(item);
          recentByMessage.set(key, { item, lastTime: entryTime });
        }
        return result;
      }, []);

      res.setHeader('Content-Type', 'application/json');
      res.send(
        JSON.stringify(
          {
            logs: compactLogs,
            count: compactLogs.length,
            rawCount: normalizedLogs.length,
          },
          null,
          2
        )
      );
    } catch (parseErr) {
      console.error('Error parsing console.json:', parseErr);
      res.status(500).json({ error: 'Invalid JSON format in console.json.' });
    }
  });
});



// Verified holders use the same authenticated Volt account as the dashboard.
const { registerVerifiedHolders } = require(path.resolve(__dirname, '..', '..', 'robo-check', 'src', 'voltHolders.js'));
registerVerifiedHolders(app, {
  authenticateToken,
  dbGet: (...args) => dbGet(...args),
  dbAll: (...args) => dbAll(...args),
  readHolders: readRoboCheckHolders,
  readAccounts: readRoboCheckAccounts,
  authConfigured: Boolean(process.env.JWT_SECRET && process.env.JWT_SECRET !== 'your-very-secure-secret'),
});

// Default route → serve index.html
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

app.get(/^\/(?:inventory\/.+|wallet\/.+|twitter\/.+|username\/.+|[^/]+)$/, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const jwt = require("jsonwebtoken");
const bcrypt = require("bcryptjs");

/**
 * Middleware to Verify JWT Token
 */
function authenticateToken(req, res, next) {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1];

  if (!token) {
    return res.status(403).json({ message: "Access denied. No token provided." });
  }

  jwt.verify(token, SECRET_KEY, (err, user) => {
    if (err) {
      return res.status(401).json({ message: "Invalid token." });
    }
    if (user.expedition === true && ![
      'GET /api/admin/check',
      'GET /api/chat/rooms',
      'GET /api/chat/messages',
      'POST /api/chat/messages',
    ].includes(`${req.method} ${req.path}`)) {
      return res.status(403).json({ message: 'This session is limited to Expeditions.' });
    }
    req.user = user;
    next();
  });
}


// Secret key for JWT authentication (Use an environment variable in production)
const SECRET_KEY = process.env.JWT_SECRET || "your-very-secure-secret";

const DISCORD_CLIENT_ID =
  process.env.DISCORD_CLIENT_ID || process.env.CLIENT_ID;
const DISCORD_CLIENT_SECRET =
  process.env.DISCORD_CLIENT_SECRET || process.env.CLIENT_SECRET;
const DISCORD_OAUTH_AUTHORIZE_URL = "https://discord.com/api/oauth2/authorize";
const DISCORD_OAUTH_TOKEN_URL = "https://discord.com/api/oauth2/token";
const GUILD_ID = process.env.GUILD_ID;

// 🚦 Allowed roles filter for Discord web login
// ALLOWED_ROLES should be a comma-separated list of role IDs.
const ALLOWED_ROLES = process.env.ALLOWED_ROLES
  ? process.env.ALLOWED_ROLES.split(',').map(role => role.trim()).filter(Boolean)
  : [];

async function waitForClientReady() {
  if (client?.isReady && client.isReady()) return;
  await new Promise(resolve => client.once('clientReady', resolve));
}

async function fetchGuild() {
  if (!GUILD_ID) return null;
  await waitForClientReady();
  let guild = client.guilds.cache.get(GUILD_ID);
  if (!guild) {
    try {
      guild = await client.guilds.fetch(GUILD_ID);
    } catch (err) {
      console.error(`❌ Failed to fetch guild ${GUILD_ID}:`, err);
      return null;
    }
  }
  return guild;
}

async function userHasAllowedRoleById(userId) {
  if (ALLOWED_ROLES.length === 0) return true;
  if (!GUILD_ID) {
    console.error("❌ ALLOWED_ROLES is set but GUILD_ID is missing.");
    return false;
  }

  const guild = await fetchGuild();
  if (!guild) return false;

  let member = guild.members.cache.get(userId);
  if (!member) {
    try {
      member = await guild.members.fetch(userId);
    } catch (err) {
      console.error(`❌ Failed to fetch member ${userId}:`, err);
      return false;
    }
  }

  return member.roles.cache.some(role => ALLOWED_ROLES.includes(role.id));
}

function getServerOrigin() {
  const raw = process.env.BASE_URL || `http://localhost:${PORT}`;
  try {
    const url = new URL(raw.includes("://") ? raw : `http://${raw}`);
    if (!url.port && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
      url.port = String(PORT);
    }
    return url.origin;
  } catch (error) {
    return `http://localhost:${PORT}`;
  }
}

function getDiscordRedirectUri() {
  return `${getServerOrigin()}/auth/discord/callback`;
}

// Ensure users table exists
db.run(
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT UNIQUE NOT NULL,
    password TEXT NOT NULL
  )`
);

// ------------------------------
// User Registration (Sign Up)
// ------------------------------
app.post("/api/register", async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.status(400).json({ message: "Username and password are required." });
  }

  try {
    // Hash the password before storing
    const hashedPassword = await bcrypt.hash(password, 10);

    // Insert new user into database
    db.run(
      `INSERT INTO users (username, password) VALUES (?, ?)`,
      [username, hashedPassword],
      function (err) {
        if (err) {
          console.error("Error registering user:", err.message);
          return res.status(500).json({ message: "Username already exists." });
        }
        res.json({ message: "Registration successful!" });
      }
    );
  } catch (error) {
    console.error("Registration error:", error);
    res.status(500).json({ message: "Internal server error." });
  }
});

const util = require('util');
const dbRun = util.promisify(db.run).bind(db);
// Promisify the db.get method for easier async/await usage
const dbGet = util.promisify(db.get).bind(db);
const dbAll = util.promisify(db.all).bind(db);

function authenticatePrivateChat(req, res, next) {
  if (!process.env.JWT_SECRET || SECRET_KEY === 'your-very-secure-secret') {
    return res.status(503).json({ message: 'This chat action is unavailable.' });
  }
  return authenticateToken(req, res, next);
}

registerDirectMessages(app, {
  db, dbAll, dbGet, dbRun, dbRunWithChanges,
  authenticate: authenticatePrivateChat,
  requireAdmin,
  findHolder: findHolderByDiscordId,
});

registerRpsChallenges(app, {
  authenticate: authenticatePrivateChat,
  getBalances: dbHelpers.getBalances,
  updateWallet: dbHelpers.updateWallet,
  findHolder: findHolderByDiscordId,
  dbGet,
  results: createRpsResults(dbHelpers.db),
  announceResult: (channelId, content) => sendVoltBotMessage(channelId, { content }),
});

function dbRunWithChanges(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(err) {
      if (err) return reject(err);
      return resolve({ changes: this.changes, lastID: this.lastID });
    });
  });
}

async function ensureEconomyProfileForDiscordUser(discordId) {
  const normalizedDiscordId = String(discordId || '').trim();
  if (!normalizedDiscordId) return null;

  const existingUser = await dbGet(
    `SELECT userID, username FROM economy WHERE userID = ?`,
    [normalizedDiscordId]
  );
  if (existingUser) return existingUser;

  const holder = findHolderByDiscordId(normalizedDiscordId);
  if (!holder) return null;

  await dbRun(
    `INSERT INTO economy (userID, wallet)
     VALUES (?, 0)
     ON CONFLICT(userID) DO NOTHING`,
    [normalizedDiscordId]
  );

  return dbGet(
    `SELECT userID, username FROM economy WHERE userID = ?`,
    [normalizedDiscordId]
  );
}

async function isAdmin(userId) {
  if (!userId) return false;
  const row = await dbGet(`SELECT 1 FROM admins WHERE userID = ?`, [userId]);
  return !!row;
}

async function requireAdmin(req, res, next) {
  try {
    const admin = await isAdmin(req.user?.userId);
    if (!admin) {
      return res.status(403).json({ message: "Admin access required." });
    }
    return next();
  } catch (err) {
    console.error("❌ Admin check failed:", err);
    return res.status(500).json({ message: "Failed to verify admin." });
  }
}

function getReviewAnnouncementPreviewUrl(id) {
  return `${getServerOrigin()}/?reviewAnnouncement=${encodeURIComponent(id)}#admin/reviews`;
}

async function logAdminChange(adminId, title, lines = [], options = {}) {
  try {
    const channelId = WEB_ADMIN_EDITS_CHANNEL_ID;
    if (!channelId) return;
    if (channelId === ITEM_REDEMPTION_CHANNEL_ID) {
      console.warn('Skipping admin change log because WEB_ADMIN_EDITS_CHANNEL_ID matches ITEM_REDEMPTION_CHANNEL_ID.');
      return;
    }
    const channel = await client.channels.fetch(channelId);
    if (!channel) return;
    const adminTag = await resolveUsername(adminId);
    const details = lines.length ? lines.join('\n') : 'No additional details.';
    const embed = new EmbedBuilder()
      .setTitle('🛠️ Admin Change')
      .setColor(SUBMISSION_EMBED_COLORS.adminChange)
      .setDescription(`**${title}**`)
      .addFields(
        { name: 'Admin', value: adminTag, inline: true },
        { name: 'Details', value: details, inline: false }
      )
      .setTimestamp();
    if (options.actionUrl) {
      embed.addFields({
        name: 'Announcement',
        value: `[${options.actionLabel || 'Open'}](${options.actionUrl})`,
        inline: false,
      });
    }
    await channel.send({ embeds: [embed] });
  } catch (err) {
    console.error('❌ Failed to log admin change:', err);
  }
}

let reviewQueueWorkerRunning = false;
async function processReviewAnnouncementQueue() {
  if (reviewQueueWorkerRunning || !ANNOUNCEMENT_CHANNEL_IDS.length) return;
  reviewQueueWorkerRunning = true;
  try {
    await reviewAnnouncementSchemaReady;
    const now = Math.floor(Date.now() / 1000);
    const due = await dbAll(
      `SELECT * FROM review_announcements
       WHERE status = 'queued' AND scheduled_at <= ?
       ORDER BY scheduled_at, id LIMIT 10`,
      [now]
    );

    for (const announcement of due) {
      const claim = await dbRunWithChanges(
        `UPDATE review_announcements SET status = 'sending', last_error = NULL
         WHERE id = ? AND status = 'queued' AND scheduled_at <= ?`,
        [announcement.id, now]
      );
      if (!claim.changes) continue;

      try {
        const channelId = announcement.channel_id || DEFAULT_ANNOUNCEMENT_CHANNEL_ID;
        if (!ANNOUNCEMENT_CHANNEL_ID_SET.has(channelId)) {
          throw new Error('The selected announcement channel is no longer configured.');
        }
        let content = announcement.content;
        const embeds = [];
        const files = [];
        if (announcement.type === 'weekly') {
          const period = { since: announcement.period_since, until: announcement.period_until };
          const data = await getReviewData(period);
          content = refreshReviewMetrics(content, data);
          if (!content || content.length > 2000) {
            throw new Error('Weekly announcement is missing its statistics section or exceeds 2,000 characters after refreshing counts.');
          }
          embeds.push(buildWeeklyAnalyticsEmbed(period, data.rewardSources));
          files.push({ name: 'weekly-analytics.png', buffer: createWeeklyAnalyticsChart(data.rewardSources) });
        }
        const message = await sendVoltBotMessage(channelId, { content, embeds, files });
        const sentAt = Math.floor(Date.now() / 1000);
        await dbRun(
          `UPDATE review_announcements
           SET status = 'sent', sent_at = ?, message_id = ?, content = ? WHERE id = ?`,
          [sentAt, message.id, content, announcement.id]
        );
        await logAdminChange(
          announcement.approved_by,
          `${announcement.type === 'weekly' ? 'Weekly' : 'Monthly'} review announced`,
          [`Queue entry: ${announcement.id}`, `Discord message: ${message.id}`, `Channel: ${channelId}`],
          {
            actionUrl: `https://discord.com/channels/${GUILD_ID}/${channelId}/${message.id}`,
            actionLabel: 'View announcement in Discord',
          }
        );
      } catch (error) {
        console.error(`Failed to send queued review announcement #${announcement.id}:`, error);
        await dbRun(
          `UPDATE review_announcements SET status = 'failed', last_error = ? WHERE id = ?`,
          [String(error.message || error).slice(0, 1000), announcement.id]
        );
      }
    }
  } catch (error) {
    console.error('Review announcement queue worker failed:', error);
  } finally {
    reviewQueueWorkerRunning = false;
  }
}

async function startReviewAnnouncementWorker() {
  try {
    await reviewAnnouncementSchemaReady;
    // A process may have stopped after claiming an item but before sending it.
    await dbRun(`UPDATE review_announcements SET status = 'queued' WHERE status = 'sending'`);
    const weekly = await dbAll(
      `SELECT id, scheduled_at, period_until FROM review_announcements
       WHERE type = 'weekly' AND status = 'queued' AND custom_schedule = 0`
    );
    for (const item of weekly) {
      const scheduledAt = normalizeQueuedWeeklySend(item.scheduled_at, item.period_until, REVIEW_SCHEDULE);
      if (scheduledAt !== item.scheduled_at) {
        await dbRun(
          `UPDATE review_announcements SET scheduled_at = ? WHERE id = ? AND status = 'queued' AND scheduled_at = ?`,
          [scheduledAt, item.id, item.scheduled_at]
        );
      }
    }
    await processReviewAnnouncementQueue();
  } catch (error) {
    console.error('Could not start review announcement queue worker:', error);
    return;
  }
  const timer = setInterval(processReviewAnnouncementQueue, 30 * 1000);
  timer.unref();
}

/**
 * POST /api/login
 * Handles user login, verifies credentials, and returns a JWT.
 */
app.post("/api/login", async (req, res) => {
  let { username, password } = req.body;

  // Ensure username is lowercase for case-insensitive matching
  username = username.trim().toLowerCase();

  // Check for missing credentials
  if (!username || !password) {
    return res.status(400).json({ message: "Username and password are required." });
  }

  try {
    // Query user from economy table with case-insensitive match
    const user = await dbGet(`SELECT userID, username, password FROM economy WHERE LOWER(username) = ? AND password IS NOT NULL`, [username]);

    // If user is not found, send an error
    if (!user) {
      console.warn(`⚠️ Login failed: Username '${username}' not found.`);
      return res.status(401).json({ message: "Invalid username or password." });
    }

    // Compare the provided password with the stored hashed password
    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) {
      console.warn(`⚠️ Login failed: Incorrect password for '${username}'.`);
      return res.status(401).json({ message: "Invalid username or password." });
    }

    // Generate a JWT token for the authenticated user
    const token = jwt.sign(
      { userId: user.userID, username: user.username },
      SECRET_KEY,
      { expiresIn: "1y" }
    );

    console.log(`✅ Login successful for ${user.username}`);
    return res.json({
      message: "Login successful!",
      token,
      username: user.username,
      userId: user.userID 
    });
    
  } catch (error) {
    console.error("❌ Error during login:", error);
    return res.status(500).json({ message: "Internal server error." });
  }
});

app.post('/auth/expedition/discord', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const applicationId = process.env.EXPEDITION_DISCORD_CLIENT_ID || DISCORD_CLIENT_ID;
  if (!applicationId || !process.env.JWT_SECRET || SECRET_KEY === 'your-very-secure-secret') {
    return res.sendStatus(503);
  }
  const authorization = req.get('authorization') || '';
  if (!/^Bearer [A-Za-z0-9._~-]{1,2048}$/.test(authorization)) return res.sendStatus(401);

  try {
    const response = await fetch('https://discord.com/api/v10/oauth2/@me', {
      headers: { Authorization: authorization },
      redirect: 'error',
      signal: AbortSignal.timeout(10000),
    });
    if ([401, 403].includes(response.status)) return res.sendStatus(401);
    if (!response.ok) return res.sendStatus(502);

    const { application, user } = await response.json();
    if (application?.id !== applicationId || !/^\d{15,25}$/.test(user?.id || '') || user.bot) {
      return res.sendStatus(401);
    }
    if (!await userHasAllowedRoleById(user.id)) return res.sendStatus(403);
    const profile = await ensureEconomyProfileForDiscordUser(user.id);
    if (!profile) return res.sendStatus(403);

    const username = profile.username || user.username;
    const token = jwt.sign({ userId: profile.userID, username, expedition: true }, SECRET_KEY, { expiresIn: '24h' });
    return res.json({ userId: profile.userID, username, token });
  } catch (error) {
    console.error('Expedition Discord sign-in failed:', error.message);
    return res.sendStatus(502);
  }
});

app.get("/auth/discord", (req, res) => {
  if (!DISCORD_CLIENT_ID) {
    return res.status(500).send("Discord client ID is not configured.");
  }

  const redirectUri = getDiscordRedirectUri();
  console.log("🔁 Discord OAuth redirect URI:", redirectUri);
  const params = new URLSearchParams({
    client_id: DISCORD_CLIENT_ID,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: "identify",
    prompt: "consent",
  });

  return res.redirect(`${DISCORD_OAUTH_AUTHORIZE_URL}?${params.toString()}`);
});

app.get("/auth/discord/callback", async (req, res) => {
  const { code } = req.query;

  if (!code) {
    return res.status(400).send("Missing Discord authorization code.");
  }

  if (!DISCORD_CLIENT_ID || !DISCORD_CLIENT_SECRET) {
    return res
      .status(500)
      .send("Discord OAuth credentials are not configured.");
  }

  try {
    const redirectUri = getDiscordRedirectUri();

    const tokenResponse = await fetch(DISCORD_OAUTH_TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: DISCORD_CLIENT_ID,
        client_secret: DISCORD_CLIENT_SECRET,
        grant_type: "authorization_code",
        code: String(code),
        redirect_uri: redirectUri,
      }),
    });

    if (!tokenResponse.ok) {
      const errorBody = await tokenResponse.text();
      console.error("❌ Discord token exchange failed:", errorBody);
      return res.status(500).send("Discord token exchange failed.");
    }

    const tokenData = await tokenResponse.json();

    const userResponse = await fetch("https://discord.com/api/users/@me", {
      headers: { Authorization: `Bearer ${tokenData.access_token}` },
    });

    if (!userResponse.ok) {
      const errorBody = await userResponse.text();
      console.error("❌ Failed to fetch Discord user:", errorBody);
      return res.status(500).send("Failed to fetch Discord user.");
    }

    const discordUser = await userResponse.json();
    const userId = discordUser.id;

    const hasAllowedRole = await userHasAllowedRoleById(userId);
    if (!hasAllowedRole) {
      console.warn(`🚫 Discord login blocked for ${userId}: missing allowed role.`);
      return res.status(403).send("NO SOLARIAN FOUND IN WALLET");
    }

    const user = await ensureEconomyProfileForDiscordUser(userId);

    if (!user) {
      return res
        .status(401)
        .send("Discord account is not linked to an economy profile or Robo-Check holder entry.");
    }

    const token = jwt.sign(
      { userId: user.userID, username: user.username || discordUser.username },
      SECRET_KEY,
      { expiresIn: "1y" }
    );

    const payload = {
      token,
      userId: user.userID,
      username: user.username || discordUser.username,
    };

    return res.send(`<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Discord Login</title>
  </head>
  <body>
    <p>Signing you in with Discord...</p>
    <script>
      const payload = ${JSON.stringify(payload)};
      localStorage.setItem("token", payload.token);
      localStorage.setItem("discordUserID", payload.userId);
      localStorage.setItem("username", payload.username);
      const announcementId = sessionStorage.getItem("discordLoginReviewAnnouncement");
      sessionStorage.removeItem("discordLoginReviewAnnouncement");
      window.location.replace(/^\\d+$/.test(announcementId || "")
        ? "/?reviewAnnouncement=" + announcementId + "#admin/reviews"
        : "/");
    </script>
  </body>
</html>`);
  } catch (error) {
    console.error("❌ Discord OAuth error:", error);
    return res.status(500).send("Discord login failed.");
  }
});

/**
 * GET /api/volt-balance
 * Fetch the user's Volt balance from the economy table.
 */
app.get('/api/volt-balance', authenticateToken, async (req, res) => {
  try {
    const userId = req.user.userId; // Get user ID from JWT
    const user = await dbGet(
      `SELECT COALESCE(wallet, 0) AS wallet FROM economy WHERE userID = ?`,
      [userId]
    );

    if (!user) {
      return res.status(404).json({ message: "User not found." });
    }

    const { wallet } = user;
    const totalBalance = wallet;

    res.json({ wallet, totalBalance });
  } catch (error) {
    console.error("❌ Error fetching Volt balance:", error);
    res.status(500).json({ message: "Internal server error." });
  }
});

const USER_MESSAGE_COUNTS_PATH = path.join(__dirname, '..', 'userMessageCounts.json');
const RPS_WIN_TRACKER_PATH = path.join(__dirname, '..', 'rpsWinTracker.json');

function getCurrentESTDateString() {
  const now = new Date();
  const estTime = new Date(now.getTime() - (5 * 60 * 60 * 1000));
  return estTime.toISOString().split('T')[0];
}

function readTrackerEntry(filePath, userId) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const rows = raw ? JSON.parse(raw) : [];
    const trackerMap = new Map(Array.isArray(rows) ? rows : []);
    return trackerMap.get(userId) || null;
  } catch (error) {
    console.error(`❌ Failed reading tracker file ${filePath}:`, error);
    return null;
  }
}

app.get('/api/auto-quests/progress', authenticateToken, async (req, res) => {
  try {
    const userId = String(req.user?.userId || '').trim();
    if (!userId) {
      return res.status(400).json({ message: 'No user found for this session.' });
    }

    const today = getCurrentESTDateString();
    const messageData = readTrackerEntry(USER_MESSAGE_COUNTS_PATH, userId);
    const rpsData = readTrackerEntry(RPS_WIN_TRACKER_PATH, userId);
    const otherQuestData = await dbGet(
      `SELECT
         COALESCE(MAX(rtp.bonus_10_given), 0) AS raffleBonus10,
         COALESCE(MAX(rtp.bonus_25_given), 0) AS raffleBonus25,
         COALESCE(MAX(rtp.bonus_50_given), 0) AS raffleBonus50,
         e.last_dao_call_reward_at AS lastDaoCallRewardAt
       FROM economy e
       LEFT JOIN raffle_ticket_purchases rtp ON rtp.user_id = e.userID
       WHERE e.userID = ?
       GROUP BY e.userID`,
      [userId]
    );

    const messageRewardLimit = Number.parseInt(process.env.MESSAGE_REWARD_LIMIT, 10) || 16;
    const dailyRpsGoal = 3;
    const messageCount = messageData?.date === today ? Number(messageData.count || 0) : 0;
    const rpsWins = rpsData?.date === today ? Number(rpsData.wins || 0) : 0;

    return res.json({
      firstMessage: {
        current: messageData?.date === today && messageData?.firstMessageBonusGiven ? 1 : 0,
        goal: 1,
      },
      roboChatMessages: {
        current: Math.max(0, Math.min(messageCount, messageRewardLimit)),
        goal: messageRewardLimit,
      },
      announcementReaction: {
        current: messageData?.date === today && messageData?.reacted ? 1 : 0,
        goal: 1,
      },
      updatesReaction: {
        current: messageData?.date === today && messageData?.reactedInUpdates ? 1 : 0,
        goal: 1,
      },
      rpsWins: {
        current: Math.max(0, Math.min(rpsWins, dailyRpsGoal)),
        goal: dailyRpsGoal,
      },
      otherAutoQuests: {
        weeklyDaoCallLastReceivedAt: otherQuestData?.lastDaoCallRewardAt || null,
        raffleBonus10Received: Boolean(otherQuestData?.raffleBonus10),
        raffleBonus25Received: Boolean(otherQuestData?.raffleBonus25),
        raffleBonus50Received: Boolean(otherQuestData?.raffleBonus50),
      },
      date: today,
    });
  } catch (error) {
    console.error('❌ Error loading auto quest progress:', error);
    return res.status(500).json({ message: 'Failed to load auto quest progress.' });
  }
});

app.put('/api/profile', authenticateToken, async (req, res) => {
  try {
    const userId = req.user?.userId;
    if (!userId) {
      return res.status(400).json({ message: 'No user found for this session.' });
    }

    const username = normalizeVoltUsernameInput(req.body?.username);
    const aboutMe = normalizeProfileDetailInput(req.body?.aboutMe, 500);
    const specialties = normalizeProfileDetailInput(req.body?.specialties, 250);
    const location = normalizeProfileDetailInput(req.body?.location, 100);
    const twitterHandleRaw = String(req.body?.twitterHandle || '').trim().replace(/^@+/, '');
    if (twitterHandleRaw && !/^[A-Za-z0-9_]{1,15}$/.test(twitterHandleRaw)) {
      return res.status(400).json({ message: 'X username must use only letters, numbers, and underscores (max 15).' });
    }
    const existingUser = await dbGet(
      `SELECT userID
       FROM economy
       WHERE LOWER(username) = LOWER(?)
         AND userID != ?`,
      [username, userId]
    );
    if (existingUser?.userID) {
      return res.status(409).json({ message: 'That display name is already in use.' });
    }

    await dbRun(
      `UPDATE economy
       SET username = ?,
           profile_about_me = ?,
           profile_specialties = ?,
           profile_location = ?
       WHERE userID = ?`,
      [username, aboutMe || null, specialties || null, location || null, userId]
    );

    try {
      const roboCheckAccount = roboCheckAccountStore.getAccountByDiscordId(userId, roboCheckAccountStore.readVerifiedEntries());
      if (roboCheckAccount) {
        roboCheckAccountStore.updateTwitterHandle(userId, twitterHandleRaw || null);
      }
    } catch (roboCheckError) {
      console.error('❌ Error updating Robo-Check twitter handle from Volt profile:', roboCheckError);
    }

    const token = jwt.sign(
      { userId, username },
      SECRET_KEY,
      { expiresIn: '1y' }
    );

    return res.json({
      message: 'Profile updated successfully.',
      token,
      profile: {
        discordId: userId,
        username,
        aboutMe: aboutMe || null,
        specialties: specialties || null,
        location: location || null,
        twitterHandle: twitterHandleRaw || findHolderByDiscordId(userId)?.twitterHandle || null,
      },
    });
  } catch (error) {
    console.error('❌ Error updating profile:', error);
    return res.status(400).json({ message: error.message || 'Failed to update profile.' });
  }
});

app.get('/api/profile-map', authenticateToken, async (req, res) => {
  try {
    const rows = await dbAll(
      `SELECT userID, username, profile_location AS location
       FROM economy
       WHERE profile_location IS NOT NULL
         AND TRIM(profile_location) != ''
       ORDER BY LOWER(username) ASC`
    );

    return res.json((rows || []).map((row) => ({
      userID: row.userID,
      username: row.username || row.userID,
      location: row.location,
    })));
  } catch (error) {
    console.error('❌ Error loading profile map data:', error);
    return res.status(500).json({ message: 'Failed to load profile map data.' });
  }
});

app.get('/api/inventory', authenticateToken, (req, res) => {
  const userId = req.user.userId; // Get user ID from JWT

  db.all(
    `SELECT i.itemID, i.name, i.description, inv.quantity, COALESCE(i.isRedeemable, 1) AS isRedeemable
     FROM inventory inv
     JOIN items i ON inv.itemID = i.itemID
     WHERE inv.userID = ?`,
    [userId],
    (err, rows) => {
      if (err) {
        console.error('Error fetching inventory:', err);
        return res.status(500).json({ error: 'Failed to fetch inventory.' });
      }
      res.json(rows);
    }
  );
});

// Authenticated endpoint for viewing another user's inventory.
app.get('/api/public-inventory/:userId', authenticateToken, (req, res) => {
  const userId = req.params.userId;

  db.all(
    `SELECT i.itemID, i.name, i.description, inv.quantity, COALESCE(i.isRedeemable, 1) AS isRedeemable
     FROM inventory inv
     JOIN items i ON inv.itemID = i.itemID
     WHERE inv.userID = ?`,
    [userId],
    (err, rows) => {
      if (err) {
        console.error('Error fetching inventory:', err);
        return res.status(500).json({ error: 'Failed to fetch inventory.' });
      }
      res.json(rows);
    }
  );
});

/**
 * POST /api/redeem
 * Redeem (use) an item from the user's inventory.
 */
app.post('/api/redeem', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const { itemName, walletAddress } = req.body;

  if (!itemName) {
    return res.status(400).json({ error: 'Missing item name.' });
  }
  if (!walletAddress) {
    return res.status(400).json({ error: 'Missing Solana wallet address.' });
  }

  try {
    const beforeRow = await dbGet(
      `SELECT inv.quantity
       FROM inventory inv
       JOIN items i ON inv.itemID = i.itemID
       WHERE inv.userID = ? AND i.name = ?`,
      [userId, itemName]
    );
    const beforeQty = beforeRow?.quantity ?? null;
    const resultMsg = await redeemItem(userId, itemName);
    const afterRow = await dbGet(
      `SELECT inv.quantity
       FROM inventory inv
       JOIN items i ON inv.itemID = i.itemID
       WHERE inv.userID = ? AND i.name = ?`,
      [userId, itemName]
    );
    const afterQty = afterRow?.quantity ?? 0;

    let userTag = null;
    try {
      userTag = await resolveUsername(userId);
    } catch (tagErr) {
      console.error('Failed to resolve username for redemption log:', tagErr);
    }
    if (!userTag) {
      userTag = `UnknownUser(${userId})`;
    }

    try {
      await dbHelpers.logItemRedemption({
        userID: userId,
        userTag,
        itemName,
        walletAddress,
        source: 'web',
        channelName: 'Web UI Inventory',
        channelId: null,
        messageLink: null,
        commandText: `WEB_UI redeem item="${itemName}" wallet="${walletAddress}"`,
        inventoryBefore: Number.isFinite(beforeQty) ? beforeQty : null,
        inventoryAfter: Number.isFinite(afterQty) ? afterQty : null,
      });
    } catch (insertErr) {
      console.error('Failed to store web redemption log:', insertErr);
    }

    const channelId = ITEM_REDEMPTION_CHANNEL_ID;
    if (channelId) {
      try {
        const now = new Date();
        const unix = Math.floor(now.getTime() / 1000);
        const channel = await client.channels.fetch(channelId);
        if (channel) {
          const fields = [
            { name: 'Who', value: `${userTag} (${userId})`, inline: true },
            { name: 'What', value: itemName, inline: true },
            { name: 'Where', value: 'Web UI Inventory', inline: true },
            {
              name: 'Inventory',
              value:
                beforeQty !== null
                  ? `${itemName} ${beforeQty} → ${afterQty}`
                  : `${itemName} → ${afterQty}`,
              inline: false,
            },
            { name: 'When', value: `<t:${unix}:F>`, inline: false },
          ];
          const embed = new EmbedBuilder()
            .setTitle('🧾 Item Redeemed')
            .setColor(SUBMISSION_EMBED_COLORS.itemRedemption)
            .addFields(fields)
            .setTimestamp(now);

          await channel.send({ embeds: [embed] });
          const walletMessage = formatSolanaWalletMessage(walletAddress);
          if (walletMessage) {
            await channel.send({ content: walletMessage });
          }
        }
      } catch (logErr) {
        console.error('Failed to log web redemption:', logErr);
      }
    }

    return res.json({ message: resultMsg });
  } catch (error) {
    console.error('Error redeeming item via web:', error);
    return res.status(500).json({ error: error?.toString() || 'Failed to redeem item.' });
  }
});


/**
 * POST /api/buy
 * Allows a user to buy one or more items from the shop.
 */
app.post('/api/buy', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const { itemName, quantity } = req.body;
  const qty = typeof quantity === 'undefined' ? 1 : Number(quantity);

  if (typeof itemName !== 'string' || !itemName.trim() || !Number.isSafeInteger(qty) || qty < 1) {
    return res.status(400).json({ error: 'Missing item name or invalid quantity.' });
  }

  try {
    const purchase = await dbHelpers.purchaseShopItem(userId, itemName, qty);
    const { item, totalCost, paymentType, paymentItemName } = purchase;
    const paymentLabel = paymentType === 'item'
      ? `${totalCost} × ${paymentItemName}`
      : `⚡${totalCost}`;

    console.log(`✅ User ${userId} bought ${qty} x "${item.name}"`);
    void dbHelpers.trackAnalyticsEvent({
      eventType: 'spent', userId, amount: paymentType === 'volts' ? totalCost : 0,
      quantity: qty, source: 'shop_purchase', itemName: item.name,
      metadata: {
        itemId: item.itemID,
        channel: 'web',
        paymentType,
        paymentItemId: item.price_item_id || null,
        paymentItemName,
        paymentAmount: totalCost,
      },
    });

    let bonusInfo = null;
    try {
      bonusInfo = await dbHelpers.applyRafflePurchaseBonus(userId, item.name, qty);
    } catch (bonusErr) {
      console.error('❌ Failed to apply raffle purchase bonus:', bonusErr);
    }

    return res.json({
      message: `✅ You bought ${qty} x "${item.name}" for ${paymentLabel}.`,
      bonusTickets: bonusInfo?.bonusTickets || 0,
      bonusMilestones: bonusInfo?.milestones || [],
    });
  } catch (error) {
    console.error('❌ Error in /api/buy route:', error);
    const expected = ['INVALID_QUANTITY', 'ITEM_UNAVAILABLE', 'INSUFFICIENT_STOCK', 'INSUFFICIENT_PAYMENT', 'INVALID_PRICE'];
    res.status(expected.includes(error?.code) ? 400 : 500).json({ error: error?.message || 'Internal server error' });
  }
});


app.get('/api/giveaways/:giveawayId/entries', async (req, res) => {
  const { giveawayId } = req.params;

  try {
    db.get(
      `SELECT COUNT(*) AS entryCount FROM giveaway_entries WHERE giveaway_id = ?`,
      [giveawayId],
      (err, row) => {
        if (err) {
          console.error(`❌ Error fetching giveaway entries for ${giveawayId}:`, err);
          return res.status(500).json({ error: 'Failed to fetch giveaway entries.' });
        }
        res.json({ giveawayId, entryCount: row.entryCount || 0 });
      }
    );
  } catch (error) {
    console.error('❌ Error in /api/giveaways/:giveawayId/entries:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});



app.post('/api/giveaway/toggle', authenticateToken, async (req, res) => {
  const { giveawayId } = req.body;
  const userId = req.user.userId;

  if (!giveawayId) {
    return res.status(400).json({ error: "Missing giveaway ID." });
  }

  try {
    // Check if the user is already entered
    const userEntry = await dbGet(
      `SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?`,
      [giveawayId, userId]
    );

    if (userEntry) {
      // User is entered → Remove them
      await db.run(`DELETE FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?`, [giveawayId, userId]);
      console.log(`🛑 User ${userId} left giveaway ${giveawayId}`);
      return res.json({ success: true, action: "left" });
    } else {
      // ✅ Use `addGiveawayEntry()` instead of direct DB insert
      await addGiveawayEntry(giveawayId, userId);
      console.log(`✅ User ${userId} successfully joined giveaway ${giveawayId} via API.`);
      return res.json({ success: true, action: "joined" });
    }
  } catch (error) {
    console.error("❌ Error toggling giveaway entry:", error);
    res.status(500).json({ error: "Internal server error." });
  }
});


/**
 * POST /api/giveaways/enter
 * Allows a user to enter a giveaway (one-time entry).
 */
app.post('/api/giveaways/enter', authenticateToken, async (req, res) => {
  const { giveawayId } = req.body;
  const userId = req.user.userId;

  if (!giveawayId) {
    return res.status(400).json({ error: "Missing giveaway ID." });
  }

  try {
    const userEntry = await dbGet(
      `SELECT 1 FROM giveaway_entries WHERE giveaway_id = ? AND user_id = ?`,
      [giveawayId, userId]
    );

    if (userEntry) {
      // 🚫 Do NOT remove entry – just inform the user they're already in
      console.log(`ℹ️ User ${userId} already entered giveaway ${giveawayId}`);
      return res.json({ success: true, alreadyEntered: true });
    }

    // ✅ Enter the user
    await addGiveawayEntry(giveawayId, userId);
    console.log(`✅ User ${userId} successfully entered giveaway ${giveawayId} via API.`);
    return res.json({ success: true, joined: true });

  } catch (error) {
    console.error("❌ Error entering giveaway:", error);
    res.status(500).json({ error: "Internal server error." });
  }
});


const {
  assignJobById,
  getAssignedJob,
  getActiveRaffles,
  getShopItemByName,
  getAnyShopItemByName,
  redeemItem,
  renumberJobs,
  saveGiveaway,
  createRaffle,
} = require('../db'); // Ensure correct path


app.post('/api/assign-job', authenticateToken, async (req, res) => {
  const { jobID } = req.body;
  const userID = req.user?.userId;

  console.log(`[DEBUG] Received job assignment request:`, { userID, jobID });

  if (!userID) {
    console.error(`[ERROR] User not authenticated`);
    return res.status(401).json({ error: 'User not authenticated' });
  }

  if (!jobID) {
    console.error(`[ERROR] Job ID missing in request`);
    return res.status(400).json({ error: 'Invalid quest selection' });
  }

  try {
    const activeJob = await getAssignedJob(userID);
    if (activeJob) {
      console.warn(`[WARN] User ${userID} already has job ${activeJob.jobID}`);
      return res.status(400).json({ error: 'You already have an assigned quest.' });
    }

    const job = await assignJobById(userID, jobID);
    console.log(`[SUCCESS] Job assigned to user ${userID}:`, job);
    return res.json({ success: true, job });

  } catch (error) {
    console.error(`[ERROR] Job assignment failed:`, error);
    const message = error?.message || String(error);
    const lower = message.toLowerCase();
    const isClientError = lower.includes('cooldown') || lower.includes('already has a job') || lower.includes('job not found');
    return res.status(isClientError ? 400 : 500).json({ error: isClientError ? message : 'Failed to assign quest' });
  }
});

app.post('/api/quit-job', authenticateToken, async (req, res) => {
  const userID = req.user?.userId; // Extract user ID from JWT

  console.log(`[DEBUG] Received quit job request from user: ${userID}`);

  if (!userID) {
    console.error(`[ERROR] User not authenticated`);
    return res.status(401).json({ error: 'User not authenticated' });
  }

  try {
    console.log(`[CHECK] Fetching active job for user ${userID}`);
    const activeJob = await dbGet(`SELECT jobID FROM job_assignees WHERE userID = ?`, [userID]);

    if (!activeJob) {
      console.warn(`[WARN] User ${userID} has no active job.`);
      return res.status(400).json({ error: 'You have no active quest to quit.' });
    }

    console.log(`[INFO] Removing job ${activeJob.jobID} for user ${userID}`);
    
    await dbRun(`DELETE FROM job_assignees WHERE userID = ?`, [userID]);
    console.log(`[SUCCESS] User ${userID} quit their job.`);
    return res.json({ success: true, message: 'You have quit your quest.' });

  } catch (error) {
    console.error(`[ERROR] Job quitting failed:`, error);
    return res.status(500).json({ error: 'Failed to quit job' });
  }
});



const SUBMISSION_CHANNEL_ID = process.env.SUBMISSION_CHANNEL_ID;

// ✅ Ensure uploads directory exists
const uploadDir = path.join(__dirname, "../uploads");
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });

// ✅ Configure Multer for file storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => {
    const uniqueSuffix = Date.now() + "-" + Math.round(Math.random() * 1e9);
    cb(null, `${uniqueSuffix}-${file.originalname}`);
  },
});
const upload = multer({ storage });

// ✅ Serve uploaded images as static files
app.use("/uploads", express.static(uploadDir));

// ✅ Job Submission API
app.post("/api/submit-job", authenticateToken, upload.single("image"), async (req, res) => {
  console.log("📥 Received job submission:", req.body, req.file);

  const discardUploadedFile = async () => {
    if (!req.file?.path) return;
    try {
      await fs.promises.unlink(req.file.path);
    } catch (err) {
      if (err.code !== 'ENOENT') console.warn('⚠️ Failed to discard unused quest upload:', err.message);
    }
  };

  const userID = req.user?.userId;
  if (!userID) {
    await discardUploadedFile();
    return res.status(401).json({ error: "User is not authenticated. Please log in again." });
  }

  const { title, description, jobID, requestId } = req.body;
  const normalizedJobID = Number(jobID);
  const confirmedDuplicate = req.body.confirmedDuplicate === 'true';
  if (!title || !description) {
    await discardUploadedFile();
    return res.status(400).json({ error: "Title and description are required." });
  }
  if (!Number.isInteger(normalizedJobID) || normalizedJobID <= 0) {
    await discardUploadedFile();
    return res.status(400).json({ error: "A valid Job ID is required." });
  }
  if (!/^[A-Za-z0-9_-]{16,100}$/.test(String(requestId || ''))) {
    await discardUploadedFile();
    return res.status(400).json({ error: "A valid submission request ID is required." });
  }

  try {
    await jobSubmissionSchemaReady;
    if (jobSubmissionSchemaError) throw jobSubmissionSchemaError;

    const imageUrl = req.file
      ? `https://volt.solarians.world/uploads/${encodeURIComponent(req.file.filename)}`
      : null;

    let insertResult;
    try {
      insertResult = await dbRunWithChanges(
        `INSERT INTO job_submissions
           (userID, jobID, title, description, image_url, request_id)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE ? = 1
            OR NOT EXISTS (
              SELECT 1 FROM job_submissions WHERE userID = ? AND jobID = ?
            )`,
        [
          userID,
          normalizedJobID,
          title,
          description,
          imageUrl,
          requestId,
          confirmedDuplicate ? 1 : 0,
          userID,
          normalizedJobID,
        ]
      );
    } catch (insertError) {
      if (insertError.code === 'SQLITE_CONSTRAINT') {
        await discardUploadedFile();
        return res.json({ message: "Quest submission already received.", duplicateRequest: true });
      }
      throw insertError;
    }

    if (insertResult.changes === 0) {
      await discardUploadedFile();
      return res.status(409).json({
        error: "This quest has already been submitted.",
        code: "DUPLICATE_QUEST_CONFIRMATION_REQUIRED",
        confirmationRequired: true,
      });
    }

    const channel = await client.channels.fetch(QUEST_SUBMISSION_CHANNEL_ID);
    if (!channel) throw new Error("Quest submission channel not found.");

    // ✅ Try to resolve user tag
    let footerText = `Submitted by: <@${userID}>`; // fallback
    try {
      const user = await client.users.fetch(userID);
      footerText = `Submitted by: ${user.tag} (<@${user.id}>)`;
    } catch (err) {
      console.warn(`⚠️ Could not resolve user tag for ${userID}:`, err.message);
    }

    console.log("📤 Sending embed to Discord...");
    const embed = new EmbedBuilder()
      .setTitle("📢 New Job Submission!")
      .setColor(SUBMISSION_EMBED_COLORS.jobSubmission)
      .setDescription(`**Title:** ${title}\n**Description:** ${description}`)
      .setFooter({ text: footerText })
      .setTimestamp();

    // ✅ Attach image URL in embed as a field
    if (imageUrl) {
      console.log("🖼️ Image URL for embed:", imageUrl);
      embed.addFields({ name: "📷 Image URL", value: `[Click to View](${imageUrl})` });
    }

    await channel.send({ embeds: [embed] });

    try {
      await dbRun(`DELETE FROM job_assignees WHERE userID = ?`, [userID]);
    } catch (assignmentError) {
      // The submission and Discord notification already succeeded. Do not turn a
      // harmless assignment-cleanup failure into a retry that could notify twice.
      console.error('❌ Failed to clear completed quest assignment:', assignmentError);
    }

    console.log("✅ Job submitted successfully!");
    res.json({ message: "Job submitted successfully!" });
  } catch (error) {
    console.error("❌ ERROR DETAILS:", error);
    try {
      await dbRun(`DELETE FROM job_submissions WHERE request_id = ?`, [requestId]);
    } catch (cleanupError) {
      console.error('❌ Failed to roll back quest submission:', cleanupError);
    }
    await discardUploadedFile();
    res.status(500).json({ error: `Failed to send job submission. Reason: ${error.message}` });
  }
});

// Broadcast an X quest submission to the same channel used by quest submissions.
app.post('/api/submit-x', authenticateToken, async (req, res) => {
  const userID = req.user?.userId;
  const actions = normalizeXSubmissionActions(req.body?.actions ?? req.body?.action);
  const actionsLabel = actions.join(', ');
  const tweetUrl = normalizeTweetUrl(req.body?.tweetLink);

  if (!userID) {
    return res.status(401).json({ error: 'User is not authenticated. Please log in again.' });
  }
  if (!actions.length) {
    return res.status(400).json({ error: 'Please check at least one valid X action.' });
  }
  if (!tweetUrl) {
    return res.status(400).json({ error: 'Please provide a valid x.com or twitter.com tweet link.' });
  }
  if (!QUEST_SUBMISSION_CHANNEL_ID) {
    return res.status(500).json({ error: 'Quest submission channel is not configured.' });
  }

  let submissionID = null;
  try {
    const createResult = await dbHelpers.createXQuestSubmission(userID, actionsLabel, tweetUrl);
    submissionID = createResult.submissionId;
    const userTag = await resolveUsername(userID);
    const embed = new EmbedBuilder()
      .setTitle('𝕏 New X Quest Submission!')
      .setColor(0x000000)
      .addFields(
        { name: 'Actions Completed', value: actionsLabel, inline: true },
        { name: 'Tweet Link', value: `[View Tweet](${tweetUrl})` }
      )
      .setFooter({ text: `Submitted by: ${userTag} (${userID})` })
      .setTimestamp();

    await sendVoltBotMessage(QUEST_SUBMISSION_CHANNEL_ID, { embeds: [embed] });
    return res.json({ message: 'X quest submitted successfully.' });
  } catch (error) {
    console.error('❌ Web X quest submission failed:', error);
    if (submissionID) {
      try {
        await dbHelpers.deleteXQuestSubmission(submissionID);
      } catch (rollbackError) {
        console.error('❌ Failed to roll back web X quest submission:', rollbackError);
      }
    }
    return res.status(500).json({ error: `Failed to send X quest submission. Reason: ${error.message}` });
  }
});




// Robot Oil Price History API (dynamic from DB)
app.get('/api/oil-history', (req, res) => {
  db.all(
    `SELECT created_at, price_per_unit
     FROM robot_oil_history
     WHERE event_type IN ('purchase', 'market_buy')
     ORDER BY created_at ASC`,
    [],
    (err, rows) => {
      if (err) {
        console.error('Error fetching oil history:', err);
        return res.status(500).json({ error: 'Failed to fetch oil history.' });
      }

      const oilHistory = rows.map((row) => ({
        date: new Date(row.created_at * 1000).toISOString().split('T')[0], // Converts UNIX timestamp to YYYY-MM-DD
        price: row.price_per_unit,
      }));

      res.json(oilHistory);
    }
  );
});

/**
 * GET /api/oil-market
 * Fetch active oil listings from the robot_oil_market table
 */
app.get('/api/oil-market', async (req, res) => {
  try {
    db.all(
      `SELECT listing_id, seller_id, quantity, price_per_unit, created_at, type 
       FROM robot_oil_market 
       ORDER BY price_per_unit ASC, created_at ASC`, // Sort cheapest first
      [],
      async (err, rows) => {
        if (err) {
          console.error('Error fetching oil market listings:', err);
          return res.status(500).json({ error: 'Failed to fetch oil market listings.' });
        }

        const uniqueSellerIds = [...new Set(rows.map((row) => row.seller_id))];
        const sellerTags = {};
        await Promise.all(uniqueSellerIds.map(async (sellerId) => {
          try {
            sellerTags[sellerId] = await resolveUsername(sellerId);
          } catch (tagErr) {
            console.error(`Failed to resolve username for ${sellerId}:`, tagErr);
            sellerTags[sellerId] = `UnknownUser(${sellerId})`;
          }
        }));

        const withTags = rows.map((row) => ({
          ...row,
          seller_tag: sellerTags[row.seller_id] || `UnknownUser(${row.seller_id})`,
        }));

        res.json(withTags);
      }
    );
  } catch (error) {
    console.error('❌ Error in /api/oil-market route:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});


app.post('/api/oil/market-buy', authenticateToken, async (req, res) => {
  const buyerId = req.user.userId;
  const ROBOT_OIL_ITEM_ID = 88;

  try {
    // 1) Get the cheapest SELL listing only
    db.get(`
      SELECT listing_id, seller_id, quantity, price_per_unit, type
      FROM robot_oil_market
      WHERE type IS NULL OR type = 'sale'
      ORDER BY price_per_unit ASC, created_at ASC
      LIMIT 1
    `, async (err, listing) => {
      if (err) {
        console.error('Error fetching cheapest sell listing:', err);
        return res.status(500).json({ error: 'Database error.' });
      }
      if (!listing) return res.status(404).json({ error: 'No oil available for sale.' });

      if (listing.seller_id === buyerId) {
        return res.status(400).json({ error: 'You cannot buy your own listing.' });
      }

      const price = listing.price_per_unit;

      // 2) Check buyer wallet
      const buyer = await dbGet(`SELECT wallet FROM economy WHERE userID = ?`, [buyerId]);
      if (!buyer) return res.status(400).json({ error: 'Buyer not found in economy.' });
      if ((buyer.wallet ?? 0) < price) {
        return res.status(400).json({ error: 'Not enough ⚡ to buy 1 barrel.' });
      }

      db.serialize(() => {
        // BEGIN IMMEDIATE to avoid race on the same listing
        db.run('BEGIN IMMEDIATE');

        // 3) Debit buyer
        db.run(
          `UPDATE economy SET wallet = wallet - ? WHERE userID = ?`,
          [price, buyerId],
          function (e1) {
            if (e1) { db.run('ROLLBACK'); return res.status(500).json({ error: 'Failed to debit wallet.' }); }
            if (this.changes !== 1) { db.run('ROLLBACK'); return res.status(400).json({ error: 'Wallet debit failed (user not found).' }); }

            // 4) Credit seller
            db.run(
              `UPDATE economy SET wallet = wallet + ? WHERE userID = ?`,
              [price, listing.seller_id],
              function (e2) {
                if (e2) { db.run('ROLLBACK'); return res.status(500).json({ error: 'Failed to credit seller.' }); }
                if (this.changes !== 1) { db.run('ROLLBACK'); return res.status(400).json({ error: 'Seller not found for credit.' }); }

                // 5) Give buyer 1 oil
                db.run(`
                  INSERT INTO inventory (userID, itemID, quantity)
                  VALUES (?, ?, 1)
                  ON CONFLICT(userID, itemID) DO UPDATE SET quantity = quantity + 1
                `, [buyerId, ROBOT_OIL_ITEM_ID], function (e3) {
                  if (e3) { db.run('ROLLBACK'); return res.status(500).json({ error: 'Failed to add oil to inventory.' }); }

                  // 6) Reduce or delete the listing (consume 1 unit)
                  if (listing.quantity > 1) {
                    db.run(
                      `UPDATE robot_oil_market SET quantity = quantity - 1 WHERE listing_id = ?`,
                      [listing.listing_id],
                      function (e4) {
                        if (e4) { db.run('ROLLBACK'); return res.status(500).json({ error: 'Failed to decrement listing.' }); }
                        finalize();
                      }
                    );
                  } else {
                    db.run(
                      `DELETE FROM robot_oil_market WHERE listing_id = ?`,
                      [listing.listing_id],
                      function (e4) {
                        if (e4) { db.run('ROLLBACK'); return res.status(500).json({ error: 'Failed to delete listing.' }); }
                        finalize();
                      }
                    );
                  }

                  function finalize() {
                    // 7) History
                    db.run(`
                      INSERT INTO robot_oil_history (event_type, buyer_id, seller_id, quantity, price_per_unit, total_price)
                      VALUES ('market_buy', ?, ?, 1, ?, ?)
                    `, [buyerId, listing.seller_id, price, price], async function (e5) {
                      if (e5) { db.run('ROLLBACK'); return res.status(500).json({ error: 'Failed to log history.' }); }

                      db.run('COMMIT', async (e6) => {
                        if (e6) { return res.status(500).json({ error: 'Commit failed.' }); }

                        // Return fresh balances so the client can reflect immediately
                        const after = await dbGet(`SELECT wallet FROM economy WHERE userID = ?`, [buyerId]);
                        const inv = await dbGet(`SELECT quantity FROM inventory WHERE userID = ? AND itemID = ?`, [buyerId, ROBOT_OIL_ITEM_ID]);

                        res.json({
                          success: true,
                          message: `✅ Bought 1 barrel for ⚡${price}.`,
                          wallet: after?.wallet ?? null,
                          oilQuantity: inv?.quantity ?? 0,
                        });
                      });
                    });
                  }
                });
              }
            );
          }
        );
      });
    });
  } catch (error) {
    console.error('Error in /api/oil/market-buy:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});


app.post('/api/oil/offer-sale', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const { quantity, price_per_unit } = req.body;

  if (!quantity || !price_per_unit || quantity <= 0 || price_per_unit <= 0) {
    return res.status(400).json({ error: 'Invalid quantity or price.' });
  }

  try {
    // 1. Check if user has enough Robot Oil
    const robotOil = await dbGet(`SELECT quantity FROM inventory WHERE userID = ? AND itemID = 88`, [userId]);

    if (!robotOil || robotOil.quantity < quantity) {
      return res.status(400).json({ error: 'Not enough Robot Oil in inventory.' });
    }

    db.serialize(() => {
      db.run('BEGIN TRANSACTION');

      // 2. Subtract Robot Oil from inventory
      db.run(`UPDATE inventory SET quantity = quantity - ? WHERE userID = ? AND itemID = 88`, [quantity, userId]);

      // 3. Remove rows where quantity hits 0
      db.run(`DELETE FROM inventory WHERE userID = ? AND itemID = 88 AND quantity <= 0`, [userId]);

      // 4. Insert listing into market
      db.run(`
        INSERT INTO robot_oil_market (seller_id, quantity, price_per_unit)
        VALUES (?, ?, ?)
      `, [userId, quantity, price_per_unit]);

      db.run('COMMIT');

      res.json({ success: true, message: `Listed ${quantity} Robot Oil for ⚡${price_per_unit} each!` });
    });

  } catch (error) {
    console.error('Error in /api/oil/offer-sale:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

app.post('/api/oil/cancel', authenticateToken, async (req, res) => {
  const userId = req.user.userId;
  const { listing_id, type } = req.body;

  if (!listing_id || !type) {
    return res.status(400).json({ error: 'Listing ID and type are required.' });
  }

  try {
    // Fetch the listing
    db.get(`
      SELECT * FROM robot_oil_market WHERE listing_id = ?
    `, [listing_id], (err, listing) => {
      if (err) {
        console.error('Database error fetching listing:', err);
        return res.status(500).json({ error: 'Database error.' });
      }

      if (!listing) {
        return res.status(404).json({ error: 'Listing not found.' });
      }

      if (listing.seller_id !== userId) {
        return res.status(403).json({ error: 'You do not own this listing.' });
      }

      db.serialize(() => {
        db.run('BEGIN TRANSACTION');

        if (type === 'sale') {
          // Return oil to user
          db.run(`
            INSERT INTO inventory (userID, itemID, quantity)
            VALUES (?, ?, ?)
            ON CONFLICT(userID, itemID) DO UPDATE SET quantity = quantity + excluded.quantity
          `, [userId, 88, listing.quantity]);
        } else if (type === 'purchase') {
          // Refund Volts
          const refundAmount = listing.quantity * listing.price_per_unit;

          db.run(`
            UPDATE economy SET wallet = wallet + ? WHERE userID = ?
          `, [refundAmount, userId]);
        } else {
          db.run('ROLLBACK');
          return res.status(400).json({ error: 'Invalid listing type.' });
        }

        // Delete the listing
        db.run(`
          DELETE FROM robot_oil_market WHERE listing_id = ?
        `, [listing_id]);

        // Log to history
        db.run(`
          INSERT INTO robot_oil_history (event_type, buyer_id, seller_id, quantity, price_per_unit, total_price)
          VALUES ('cancel', ?, ?, ?, ?, ?)
        `, [userId, userId, listing.quantity, listing.price_per_unit, listing.quantity * listing.price_per_unit]);

        db.run('COMMIT');
        res.json({ success: true, message: `✅ Listing canceled and refund issued.` });
      });
    });

  } catch (error) {
    console.error('Error canceling listing:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});

app.post('/api/oil/offer-buy', authenticateToken, (req, res) => {
  const buyerId = req.user.userId;
  const { quantity, price_per_unit } = req.body;

  if (!quantity || !price_per_unit || quantity <= 0 || price_per_unit <= 0) {
    return res.status(400).json({ error: 'Invalid quantity or price.' });
  }

  const totalCost = quantity * price_per_unit;

  db.serialize(() => {
    db.get(`SELECT wallet FROM economy WHERE userID = ?`, [buyerId], (err, user) => {
      if (err) {
        console.error('❌ Database error:', err);
        return res.status(500).json({ error: 'Database error.' });
      }

      if (!user || user.wallet < totalCost) {
        return res.status(400).json({ error: 'Not enough ⚡ to create purchase offer.' });
      }

      db.run('BEGIN TRANSACTION');

      db.run(`UPDATE economy SET wallet = wallet - ? WHERE userID = ?`, [totalCost, buyerId]);

      db.run(`
        INSERT INTO robot_oil_market (seller_id, quantity, price_per_unit, type)
        VALUES (?, ?, ?, 'purchase')
      `, [buyerId, quantity, price_per_unit], function (insertErr) {
        if (insertErr) {
          console.error('❌ Failed to insert purchase offer:', insertErr);
          db.run('ROLLBACK');
          return res.status(500).json({ error: 'Failed to insert offer.' });
        }

        db.run('COMMIT');
        res.json({ success: true, message: `✅ Bid placed for ⚡${price_per_unit} x ${quantity}` });
      });
    });
  });
});

app.post('/api/oil/market-sell', authenticateToken, async (req, res) => {
  const sellerId = req.user.userId;

  try {
    // 1. Find the highest buy offer
    db.get(`
      SELECT * FROM robot_oil_market 
      WHERE type = 'purchase' 
      ORDER BY price_per_unit DESC 
      LIMIT 1
    `, async (err, offer) => {
      if (err) {
        console.error('Error fetching highest buy offer:', err);
        return res.status(500).json({ error: 'Database error.' });
      }

      if (!offer) {
        return res.status(404).json({ error: 'No buy offers available.' });
      }

      const buyerId = offer.seller_id;
      const price = offer.price_per_unit;
      const availableQuantity = offer.quantity;

      // 2. Check seller inventory
      const robotOil = await dbGet(`SELECT quantity FROM inventory WHERE userID = ? AND itemID = 88`, [sellerId]);
      if (!robotOil || robotOil.quantity < 1) {
        return res.status(400).json({ error: 'Not enough Robot Oil to sell.' });
      }

      db.serialize(() => {
        db.run('BEGIN TRANSACTION');

        // 3. Transfer 1 Robot Oil from seller
        db.run(`UPDATE inventory SET quantity = quantity - 1 WHERE userID = ? AND itemID = 88`, [sellerId]);
        db.run(`DELETE FROM inventory WHERE userID = ? AND itemID = 88 AND quantity <= 0`, [sellerId]);

        // 4. Transfer 1 Robot Oil to buyer
        db.run(`
          INSERT INTO inventory (userID, itemID, quantity)
          VALUES (?, 88, 1)
          ON CONFLICT(userID, itemID) DO UPDATE SET quantity = quantity + 1
        `, [buyerId]);

        // 5. Pay seller
        db.run(`UPDATE economy SET wallet = wallet + ? WHERE userID = ?`, [price, sellerId]);

        // 6. Update or remove the buy listing
        if (availableQuantity > 1) {
          db.run(`UPDATE robot_oil_market SET quantity = quantity - 1 WHERE listing_id = ?`, [offer.listing_id]);
        } else {
          db.run(`DELETE FROM robot_oil_market WHERE listing_id = ?`, [offer.listing_id]);
        }

        // 7. Log it
        db.run(`
          INSERT INTO robot_oil_history (event_type, buyer_id, seller_id, quantity, price_per_unit, total_price)
          VALUES ('market_sell', ?, ?, 1, ?, ?)
        `, [buyerId, sellerId, price, price]);

        db.run('COMMIT');
        res.json({ success: true, message: `✅ Sold 1 barrel for ⚡${price}.` });
      });
    });
  } catch (error) {
    console.error('Error in /api/oil/market-sell:', error);
    res.status(500).json({ error: 'Internal server error.' });
  }
});



// Start the server
startReviewAnnouncementWorker();
app.listen(PORT, () => {
  console.log(`Server running at http://localhost:${PORT}`);
});
