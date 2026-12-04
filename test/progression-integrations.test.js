'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'volt-progression-'));
process.env.VOLT_DB_PATH = path.join(temporaryDirectory, 'points.db');
const db = require('../db');

function run(sql, params = []) {
  return new Promise((resolve, reject) => db.db.run(sql, params, function callback(error) {
    if (error) reject(error);
    else resolve({ changes: this.changes, lastID: this.lastID });
  }));
}

function close() {
  return new Promise((resolve) => db.db.close(resolve));
}

test('regular, assigned, X quest, and DAO completion paths award dedicated XP exactly once', async (t) => {
  t.after(async () => {
    await close();
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });
  const userID = '100000000000000001';
  await db.databaseReady;
  await db.initUserEconomy(userID);

  const regular = await run(`INSERT INTO job_submissions
    (userID, jobID, title, description, status) VALUES (?, 1, 'Regular', 'Proof', 'pending')`, [userID]);
  const regularResult = await db.completePendingJobSubmissions(userID, [regular.lastID], 40);
  assert.equal(regularResult.success, true);
  assert.equal((await db.completePendingJobSubmissions(userID, [regular.lastID], 40)).success, false);

  await run(`INSERT INTO joblist(jobID, description) VALUES (2, 'Assigned')`);
  await run(`INSERT INTO job_assignees(jobID, userID) VALUES (2, ?)`, [userID]);
  assert.equal((await db.completeJob(userID, 60)).success, true);
  assert.equal((await db.completeJob(userID, 60)).success, false);

  await db.createXQuestSubmission(userID, 'posted', 'https://x.com/solarian/status/1234567890');
  const xResult = await db.completePendingXQuestSubmissions(userID, 25, 'admin');
  assert.equal(xResult.success, true);
  assert.equal((await db.completePendingXQuestSubmissions(userID, 25, 'admin')).success, false);

  const dao = {
    userID,
    meetingStartedAt: 1760000000,
    rewardedAt: 1760003600,
    minutesAttended: 45,
    rewardAmount: 40,
  };
  assert.equal((await db.awardDaoCallAttendance(dao)).awarded, true);
  assert.equal((await db.awardDaoCallAttendance(dao)).awarded, false);

  const progression = await db.getMemberProgression(userID, 1760003600);
  assert.equal(progression.breakdown.find((row) => row.source === 'quest').xp, 50);
  assert.equal(progression.breakdown.find((row) => row.source === 'assigned_quest').xp, 50);
  assert.equal(progression.breakdown.find((row) => row.source === 'x_quest').xp, 20);
  assert.equal(progression.breakdown.find((row) => row.source === 'dao_call').xp, 100);
  assert.equal(progression.lifetimeXP, 220);
  assert.deepEqual(await db.getBalances(userID), { wallet: 165 });

  const legacyUserID = '100000000000000002';
  await db.databaseReady;
  await db.initUserEconomy(legacyUserID);
  await run('UPDATE economy SET wallet = 40, bank = 35 WHERE userID = ?', [legacyUserID]);

  assert.deepEqual(await db.consolidateLegacyBatteryBanks(), { changes: 1 });
  assert.deepEqual(await db.getBalances(legacyUserID), { wallet: 75 });
  const legacy = await new Promise((resolve, reject) => {
    db.db.get('SELECT bank FROM economy WHERE userID = ?', [legacyUserID], (error, row) => {
      if (error) reject(error);
      else resolve(row);
    });
  });
  assert.equal(legacy.bank, 0);
  assert.deepEqual(await db.consolidateLegacyBatteryBanks(), { changes: 0 });
  assert.deepEqual(await db.getBalances(legacyUserID), { wallet: 75 });
});
