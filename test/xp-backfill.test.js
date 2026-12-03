'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const path = require('node:path');
const sqlite3 = require('sqlite3');

test('backfill scans older native records, previews without migration, and pins its cutoff', async (t) => {
  const directory = mkdtempSync(path.join(tmpdir(), 'volt-backfill-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = path.join(directory, 'fixture.db');
  const db = new sqlite3.Database(file);
  await new Promise((resolve, reject) => db.exec(`
    CREATE TABLE job_submissions (submission_id INTEGER, userID TEXT, status TEXT, completed_at INTEGER);
    CREATE TABLE x_quest_submissions (submission_id INTEGER, userID TEXT, status TEXT, completed_at INTEGER);
    CREATE TABLE dao_call_attendance (attendance_id INTEGER, userID TEXT, meeting_started_at INTEGER, rewarded_at INTEGER, minutes_attended INTEGER);
    CREATE TABLE analytics_events (event_id INTEGER, unique_key TEXT, event_type TEXT, user_id TEXT, amount INTEGER, source TEXT, metadata_json TEXT, created_at INTEGER);
    CREATE TABLE analytics_meta (key TEXT, value TEXT);
    INSERT INTO analytics_meta VALUES ('collection_started_at', '1700000000');
    INSERT INTO job_submissions VALUES (1, 'member', 'completed', 1600000000);
    INSERT INTO job_submissions VALUES (2, 'member', 'completed', 1750000000);
    INSERT INTO analytics_events VALUES (1, NULL, 'earned', 'member', 10, 'message', NULL, 1700000001);
  `, (error) => error ? reject(error) : resolve()));

  function backfill(...args) {
    const output = execFileSync(process.execPath, [path.join(__dirname, '../scripts/backfill-xp.js'), ...args], {
      encoding: 'utf8',
      env: { ...process.env, VOLT_DB_PATH: file, XP_BACKFILL_CUTOFF: '', XP_QUEST: '50', XP_MESSAGE: '2' },
    });
    return JSON.parse(output.slice(0, output.lastIndexOf('\n}') + 2));
  }

  const preview = backfill();
  assert.equal(preview.earliestEligibleActivityAt, 1600000000);
  assert.equal(preview.historicalActivityRecords, 3);
  const schema = await new Promise((resolve, reject) => db.get(
    "SELECT name FROM sqlite_master WHERE name = 'xp_events'",
    (error, row) => error ? reject(error) : resolve(row)
  ));
  assert.equal(schema, undefined);
  await new Promise((resolve, reject) => db.close((error) => error ? reject(error) : resolve()));

  const applied = backfill('--cutoff', '1730000000', '--apply');
  assert.deepEqual(applied.xpBySource, { message: 2, quest: 50 });
  const retry = backfill('--apply');
  assert.equal(retry.cutoff, 1730000000);
  assert.equal(retry.historicalActivityRecords, 0);
  assert.equal(retry.duplicates, 2);
});
