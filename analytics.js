'use strict';

// Analytics is deliberately isolated from economy state. Every write is append-only,
// best-effort, and ignored by callers if SQLite is temporarily unavailable.
function initializeAnalytics(db) {
  db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS analytics_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    )`);
    db.run(
      `INSERT OR IGNORE INTO analytics_meta (key, value)
       VALUES ('collection_started_at', strftime('%s', 'now'))`
    );
    db.run(`CREATE TABLE IF NOT EXISTS analytics_events (
      event_id INTEGER PRIMARY KEY AUTOINCREMENT,
      unique_key TEXT UNIQUE,
      event_type TEXT NOT NULL,
      user_id TEXT,
      counterparty_id TEXT,
      amount INTEGER NOT NULL DEFAULT 0,
      quantity INTEGER NOT NULL DEFAULT 1,
      source TEXT NOT NULL,
      item_name TEXT,
      metadata_json TEXT,
      created_at INTEGER NOT NULL DEFAULT (strftime('%s', 'now'))
    )`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_analytics_events_created
      ON analytics_events(created_at, event_type)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_analytics_events_user
      ON analytics_events(user_id, created_at)`);
  });
}

function recordAnalyticsEvent(db, event = {}) {
  return new Promise((resolve) => {
    const amount = Number.isFinite(Number(event.amount)) ? Math.trunc(Number(event.amount)) : 0;
    const quantity = Number.isFinite(Number(event.quantity)) ? Math.max(0, Math.trunc(Number(event.quantity))) : 1;
    let metadata = null;
    try {
      metadata = event.metadata ? JSON.stringify(event.metadata) : null;
    } catch (_) {
      metadata = null;
    }

    db.run(
      `INSERT OR IGNORE INTO analytics_events
       (unique_key, event_type, user_id, counterparty_id, amount, quantity, source, item_name, metadata_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, strftime('%s', 'now')))`,
      [
        event.uniqueKey || null,
        String(event.eventType || 'activity'),
        event.userId ? String(event.userId) : null,
        event.counterpartyId ? String(event.counterpartyId) : null,
        amount,
        quantity,
        String(event.source || 'unknown'),
        event.itemName ? String(event.itemName) : null,
        metadata,
        event.createdAt ? Math.trunc(Number(event.createdAt)) : null,
      ],
      (error) => {
        if (error) console.error('[analytics] Failed to record event:', error.message);
        resolve(!error);
      }
    );
  });
}

// Keep the completed totals and raffle settings together in one append-only event.
function recordRaffleCompletion(db, raffle, { tickets, participants, winners }) {
  return new Promise((resolve) => {
    db.run(
      `INSERT OR IGNORE INTO analytics_events
         (unique_key, event_type, source, item_name, quantity, metadata_json)
       SELECT ?, 'raffle_completed', 'raffle', ?, ?,
         json_object(
           'raffleId', ?, 'raffleName', ?, 'prize', ?, 'ticketCost', ?,
           'capacity', ?, 'endTime', ?, 'tickets', ?, 'participants', ?, 'winners', ?,
           'ticketsSold', COALESCE(SUM(purchased_count), 0),
           'uniqueBuyers', COUNT(CASE WHEN purchased_count > 0 THEN 1 END),
           'bonusTickets', COALESCE(SUM(bonus_10_given + 2 * bonus_25_given + 3 * bonus_50_given), 0)
         )
       FROM raffle_ticket_purchases WHERE raffle_id = ?`,
      [
        `raffle-completed:${raffle.id}`, `${raffle.name} Raffle Ticket`, tickets,
        raffle.id, raffle.name, raffle.prize, raffle.cost, raffle.quantity, raffle.end_time,
        tickets, participants, winners, raffle.id,
      ],
      (error) => {
        if (error) console.error('[analytics] Failed to save raffle completion:', error.message);
        resolve(!error);
      }
    );
  });
}

function getTriviaAnalytics(db, { since, until }) {
  return new Promise((resolve, reject) => {
    db.all(
      `SELECT event_type AS eventType,
              CASE WHEN event_type = 'earned' THEN user_id END AS userID,
              COUNT(*) AS count
       FROM analytics_events
       WHERE source = 'trivia' AND created_at >= ? AND created_at < ?
         AND (event_type = 'trivia_question_asked' OR (event_type = 'earned' AND user_id IS NOT NULL))
       GROUP BY eventType, userID
       ORDER BY count DESC, userID ASC`,
      [since, until],
      (error, rows) => {
        if (error) return reject(error);
        resolve({
          questionsAsked: rows.find((row) => row.eventType === 'trivia_question_asked')?.count ?? 0,
          winners: rows.filter((row) => row.eventType === 'earned')
            .map(({ userID, count }) => ({ userID, wins: count })),
        });
      }
    );
  });
}

const SPECIAL_ITEM_TARGETS = [
  { name: 'Solarians', aliases: ['solarian'] },
  { name: 'Food Parties', aliases: ['food party', 'food party voucher'] },
  { name: 'Collector Coupons', aliases: ['collector coupon', 'collector coupons'] },
];

// Inventory has no issuance journal predating analytics. For these redeemable
// items, current inventory plus the append-only redemption log is the most
// complete lifetime count available and remains stable when items are transferred.
function getSpecialItemDistribution(db) {
  const aliases = SPECIAL_ITEM_TARGETS.flatMap((target) => target.aliases);
  const placeholders = aliases.map(() => '?').join(', ');

  return new Promise((resolve, reject) => {
    db.all(
      `SELECT item_key, SUM(inInventory) AS inInventory, SUM(redeemed) AS redeemed,
              SUM(usedAsPayment) AS usedAsPayment
       FROM (
         SELECT LOWER(TRIM(i.name)) AS item_key,
                COALESCE(SUM(inv.quantity), 0) AS inInventory,
                0 AS redeemed,
                0 AS usedAsPayment
           FROM inventory inv
           JOIN items i ON i.itemID = inv.itemID
          WHERE LOWER(TRIM(i.name)) IN (${placeholders})
            AND inv.quantity > 0
          GROUP BY LOWER(TRIM(i.name))
         UNION ALL
         SELECT LOWER(TRIM(item_name)) AS item_key,
                0 AS inInventory,
                COUNT(*) AS redeemed,
                0 AS usedAsPayment
           FROM item_redemptions
          WHERE LOWER(TRIM(item_name)) IN (${placeholders})
          GROUP BY LOWER(TRIM(item_name))
         UNION ALL
         SELECT LOWER(TRIM(json_extract(metadata_json, '$.paymentItemName'))) AS item_key,
                0 AS inInventory,
                0 AS redeemed,
                COALESCE(SUM(json_extract(metadata_json, '$.paymentAmount')), 0) AS usedAsPayment
           FROM analytics_events
          WHERE source = 'shop_purchase'
            AND json_valid(metadata_json)
            AND json_extract(metadata_json, '$.paymentType') = 'item'
            AND LOWER(TRIM(json_extract(metadata_json, '$.paymentItemName'))) IN (${placeholders})
          GROUP BY LOWER(TRIM(json_extract(metadata_json, '$.paymentItemName')))
       )
       GROUP BY item_key`,
      [...aliases, ...aliases, ...aliases],
      (error, rows) => {
        if (error) return reject(error);

        const totals = new Map((rows || []).map((row) => [row.item_key, {
          inInventory: Number(row.inInventory) || 0,
          redeemed: Number(row.redeemed) || 0,
          usedAsPayment: Number(row.usedAsPayment) || 0,
        }]));
        resolve(SPECIAL_ITEM_TARGETS.map((target) => {
          const counts = target.aliases.reduce((sum, alias) => {
            const count = totals.get(alias);
            if (count) {
              sum.inInventory += count.inInventory;
              sum.redeemed += count.redeemed;
              sum.usedAsPayment += count.usedAsPayment;
            }
            return sum;
          }, { inInventory: 0, redeemed: 0, usedAsPayment: 0 });
          return {
            name: target.name,
            givenOut: counts.inInventory + counts.redeemed + counts.usedAsPayment,
            inInventory: counts.inInventory,
            redeemed: counts.redeemed,
            usedAsPayment: counts.usedAsPayment,
          };
        }));
      }
    );
  });
}

module.exports = {
  initializeAnalytics,
  recordAnalyticsEvent,
  recordRaffleCompletion,
  getTriviaAnalytics,
  getSpecialItemDistribution,
};
