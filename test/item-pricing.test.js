'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'volt-item-pricing-'));
process.env.VOLT_DB_PATH = path.join(temporaryDirectory, 'points.db');
const db = require('../db');

function run(sql, params = []) {
  return new Promise((resolve, reject) => db.db.run(sql, params, function callback(error) {
    if (error) reject(error);
    else resolve({ changes: this.changes, lastID: this.lastID });
  }));
}

function get(sql, params = []) {
  return new Promise((resolve, reject) => db.db.get(sql, params, (error, row) => {
    if (error) reject(error);
    else resolve(row || null);
  }));
}

test('shop purchases can consume inventory items while Volt prices remain compatible', async (t) => {
  t.after(async () => {
    await new Promise((resolve) => db.db.close(resolve));
    fs.rmSync(temporaryDirectory, { recursive: true, force: true });
  });

  await db.databaseReady;
  await db.initUserEconomy('buyer');
  await run(`UPDATE economy SET wallet = 100 WHERE userID = 'buyer'`);

  const token = await run(
    `INSERT INTO items (name, description, price, quantity, isAvailable)
     VALUES ('Trade Token', 'Payment token', 1, 100, 1)`
  );
  const prize = await run(
    `INSERT INTO items (name, description, price, price_item_id, quantity, isAvailable)
     VALUES ('Item-priced Prize', 'Costs tokens', 3, ?, 10, 1)`,
    [token.lastID]
  );
  const voltPrize = await run(
    `INSERT INTO items (name, description, price, quantity, isAvailable)
     VALUES ('Volt Prize', 'Costs Volts', 7, 10, 1)`
  );
  await run(`INSERT INTO inventory (userID, itemID, quantity) VALUES ('buyer', ?, 8)`, [token.lastID]);

  const itemPurchase = await db.purchaseShopItem('buyer', 'Item-priced Prize', 2);
  assert.equal(itemPurchase.paymentType, 'item');
  assert.equal(itemPurchase.totalCost, 6);
  assert.equal(itemPurchase.paymentItemName, 'Trade Token');
  assert.equal((await get(`SELECT quantity FROM inventory WHERE userID = 'buyer' AND itemID = ?`, [token.lastID])).quantity, 2);
  assert.equal((await get(`SELECT quantity FROM inventory WHERE userID = 'buyer' AND itemID = ?`, [prize.lastID])).quantity, 2);
  assert.equal((await get(`SELECT wallet FROM economy WHERE userID = 'buyer'`)).wallet, 100);

  await assert.rejects(
    db.purchaseShopItem('buyer', 'Item-priced Prize', 1),
    (error) => error.code === 'INSUFFICIENT_PAYMENT'
  );
  assert.equal((await get(`SELECT quantity FROM items WHERE itemID = ?`, [prize.lastID])).quantity, 8);

  const voltPurchase = await db.purchaseShopItem('buyer', 'Volt Prize', 2);
  assert.equal(voltPurchase.paymentType, 'volts');
  assert.equal(voltPurchase.totalCost, 14);
  assert.equal((await get(`SELECT wallet FROM economy WHERE userID = 'buyer'`)).wallet, 86);
  assert.equal((await get(`SELECT quantity FROM inventory WHERE userID = 'buyer' AND itemID = ?`, [voltPrize.lastID])).quantity, 2);

  const raffleId = await db.createRaffle(
    'channel', 'Token Draw', '100', 2, 20, 1, Date.now() + 60_000, token.lastID
  );
  const raffle = await get(`SELECT cost, cost_item_id FROM raffles WHERE id = ?`, [raffleId]);
  const ticket = await get(
    `SELECT price, price_item_id FROM items WHERE name = 'Token Draw Raffle Ticket'`
  );
  assert.deepEqual(raffle, { cost: 2, cost_item_id: token.lastID });
  assert.deepEqual(ticket, { price: 2, price_item_id: token.lastID });
});
