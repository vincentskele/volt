const { promisify } = require('node:util');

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
        winner_id TEXT,
        completed_at INTEGER NOT NULL,
        result TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS rps_results_challenger ON rps_results(challenger_id, completed_at);
      CREATE INDEX IF NOT EXISTS rps_results_opponent ON rps_results(opponent_id, completed_at);
      CREATE INDEX IF NOT EXISTS rps_results_completed ON rps_results(completed_at);
    `).then(async () => {
      const columns = await all('PRAGMA table_info(rps_results)');
      if (!columns.some(({ name }) => name === 'winner_id')) {
        await run('ALTER TABLE rps_results ADD COLUMN winner_id TEXT').catch((error) => {
          if (!/duplicate column name/i.test(error.message)) throw error;
        });
        const existingResults = await all('SELECT id, result FROM rps_results');
        for (const row of existingResults) {
          const winnerId = JSON.parse(row.result).winnerId || null;
          if (winnerId) await run('UPDATE rps_results SET winner_id = ? WHERE id = ?', [winnerId, row.id]);
        }
      }
      await run('CREATE INDEX IF NOT EXISTS rps_results_winner ON rps_results(winner_id, completed_at)');
    }).catch((error) => {
      ready = null;
      throw error;
    });
    return ready;
  }

  return {
    async record(result) {
      await initialize();
      await run(`INSERT OR IGNORE INTO rps_results
        (id, challenger_id, opponent_id, winner_id, completed_at, result)
        VALUES (?, ?, ?, ?, ?, ?)`, [
        result.id,
        result.challengerId,
        result.opponentId,
        result.winnerId || null,
        result.completedAt,
        JSON.stringify(result),
      ]);
    },
    async recent(userId, limit = 8) {
      await initialize();
      const rows = await all(`SELECT result FROM rps_results
        WHERE challenger_id = ? OR opponent_id = ?
        ORDER BY completed_at DESC, id DESC LIMIT ?`, [userId, userId, Math.max(1, Math.min(100, Number(limit) || 8))]);
      return rows.map((row) => JSON.parse(row.result));
    },
    async history(userId = null, limit = 50) {
      await initialize();
      const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
      const rows = userId
        ? await all(`SELECT result FROM rps_results
            WHERE challenger_id = ? OR opponent_id = ?
            ORDER BY completed_at DESC, id DESC LIMIT ?`, [userId, userId, safeLimit])
        : await all(`SELECT result FROM rps_results
            ORDER BY completed_at DESC, id DESC LIMIT ?`, [safeLimit]);
      return rows.map((row) => JSON.parse(row.result));
    },
    async stats(userId) {
      await initialize();
      const row = await new Promise((resolve, reject) => db.get(`
        SELECT
          COUNT(*) AS played,
          SUM(CASE WHEN winner_id = ? THEN 1 ELSE 0 END) AS wins,
          SUM(CASE WHEN winner_id IS NOT NULL AND winner_id <> ? THEN 1 ELSE 0 END) AS losses,
          SUM(CASE WHEN winner_id IS NULL THEN 1 ELSE 0 END) AS draws
        FROM rps_results
        WHERE challenger_id = ? OR opponent_id = ?
      `, [userId, userId, userId, userId], (error, value) => error ? reject(error) : resolve(value)));
      return {
        played: Number(row?.played) || 0,
        wins: Number(row?.wins) || 0,
        losses: Number(row?.losses) || 0,
        draws: Number(row?.draws) || 0,
      };
    },
  };
}

module.exports = { createRpsResults, makeRpsResult, roundId };
