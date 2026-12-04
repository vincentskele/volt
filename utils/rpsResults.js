const { promisify } = require('node:util');

const RESULT_LIFETIME_MS = 24 * 60 * 60 * 1000;

function roundId(game) {
  return game.roundId || [game.challengerId, game.opponentId, game.createdAt || game.expiresAt || 'legacy'].join(':');
}

function makeRpsResult(game, opponentChoice, winnerId, bonusAwarded) {
  const completedAt = Date.now();
  return {
    id: roundId(game),
    challengerId: game.challengerId,
    opponentId: game.opponentId,
    challengerChoice: game.choices[game.challengerId],
    opponentChoice,
    wager: game.wager,
    winnerId,
    bonusAwarded,
    completedAt,
    revealAt: completedAt + 2800,
  };
}

function createRpsResults(db) {
  const run = promisify(db.run).bind(db);
  const all = promisify(db.all).bind(db);
  let ready;

  function initialize() {
    ready ||= promisify(db.exec).call(db, `
      CREATE TABLE IF NOT EXISTS rps_results (
        id TEXT PRIMARY KEY,
        challenger_id TEXT NOT NULL,
        opponent_id TEXT NOT NULL,
        completed_at INTEGER NOT NULL,
        result TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS rps_results_challenger ON rps_results(challenger_id, completed_at);
      CREATE INDEX IF NOT EXISTS rps_results_opponent ON rps_results(opponent_id, completed_at);
      CREATE INDEX IF NOT EXISTS rps_results_completed ON rps_results(completed_at);
    `).catch((error) => {
      ready = null;
      throw error;
    });
    return ready;
  }

  return {
    async record(result) {
      await initialize();
      await run(`INSERT OR IGNORE INTO rps_results (id, challenger_id, opponent_id, completed_at, result)
        VALUES (?, ?, ?, ?, ?)`,
      [result.id, result.challengerId, result.opponentId, result.completedAt, JSON.stringify(result)]);
      await run('DELETE FROM rps_results WHERE completed_at < ?', [Date.now() - RESULT_LIFETIME_MS]);
    },
    async recent(userId) {
      await initialize();
      const rows = await all(`SELECT result FROM rps_results
        WHERE (challenger_id = ? OR opponent_id = ?) AND completed_at >= ?
        ORDER BY completed_at DESC, id DESC LIMIT 8`, [userId, userId, Date.now() - RESULT_LIFETIME_MS]);
      return rows.map((row) => JSON.parse(row.result));
    },
  };
}

module.exports = { createRpsResults, makeRpsResult, roundId };
