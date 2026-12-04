const { randomUUID } = require('node:crypto');
const { loadGames, saveGames } = require('../utils/persistRPS');
const { awardRPSBonus } = require('../utils/rpsBonus');
const {
  RPS_LIVE_ROUND_MS,
  makeRpsResult,
  roundId,
} = require('../utils/rpsResults');

const GAME_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const RPS_CHOICES = new Set(['rock', 'paper', 'scissors']);
const DISCORD_USER_ID = /^\d{15,25}$/;

function gameIdFor(firstUserId, secondUserId) {
  return [String(firstUserId), String(secondUserId)].sort().join(':');
}

function getExpiry(game) {
  const explicit = Number(game.expiresAt);
  if (Number.isFinite(explicit)) return explicit;
  const createdAt = Number(game.createdAt);
  return (Number.isFinite(createdAt) ? createdAt : Date.now()) + GAME_TIMEOUT_MS;
}

function loadCurrentGames(loadGamesFn = loadGames, saveGamesFn = saveGames) {
  const games = loadGamesFn();
  const now = Date.now();
  let changed = false;
  for (const [id, game] of games) {
    if (getExpiry(game) <= now) {
      games.delete(id);
      changed = true;
    }
  }
  if (changed) saveGamesFn(games);
  return games;
}

function getReservedVolts(games, userId) {
  let reserved = 0;
  for (const game of games.values()) {
    if (String(game.challengerId) === String(userId)) reserved += Number(game.wager) || 0;
  }
  return reserved;
}

function determineWinner(challengerChoice, opponentChoice) {
  if (challengerChoice === opponentChoice) return 0;
  if (
    (challengerChoice === 'rock' && opponentChoice === 'scissors') ||
    (challengerChoice === 'paper' && opponentChoice === 'rock') ||
    (challengerChoice === 'scissors' && opponentChoice === 'paper')
  ) return 1;
  return 2;
}

function registerRpsChallenges(app, {
  authenticate,
  getBalances,
  updateWallet,
  findHolder,
  dbGet,
  loadGamesFn = loadGames,
  saveGamesFn = saveGames,
  awardBonus = awardRPSBonus,
  announceResult = null,
  results,
} = {}) {
  const base = '/api/rps/challenges';
  const readCurrentGames = () => loadCurrentGames(loadGamesFn, saveGamesFn);
  let mutationQueue = Promise.resolve();
  const serializeMutation = (handler) => (req, res, next) => {
    const run = mutationQueue.then(() => handler(req, res, next));
    mutationQueue = run.catch(() => {});
    return run;
  };

  app.use(base, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  }, authenticate);

  async function findMember(userId) {
    const economyMember = await dbGet('SELECT userID, username FROM economy WHERE userID = ?', [userId]);
    if (economyMember) return economyMember;
    const holder = findHolder(userId);
    return holder ? { userID: userId, username: holder.username || holder.twitterHandle || userId } : null;
  }

  async function presentGame(game, direction) {
    const peerId = direction === 'incoming' ? String(game.challengerId) : String(game.opponentId);
    const peer = await findMember(peerId);
    return {
      id: roundId(game),
      opponentId: peerId,
      opponentName: peer?.username || peerId,
      wager: Number(game.wager),
      direction,
      expiresAt: getExpiry(game),
    };
  }

  async function presentResult(result, userId) {
    const isChallenger = result.challengerId === userId;
    const opponentId = isChallenger ? result.opponentId : result.challengerId;
    const peer = await findMember(opponentId);
    return {
      id: result.id,
      opponentId,
      opponentName: peer?.username || opponentId,
      yourMove: isChallenger ? result.challengerChoice : result.opponentChoice,
      theirMove: isChallenger ? result.opponentChoice : result.challengerChoice,
      outcome: !result.winnerId ? 'draw' : result.winnerId === userId ? 'win' : 'loss',
      wager: result.wager,
      bonusAwarded: result.winnerId === userId && result.bonusAwarded,
      completedAt: result.completedAt,
      revealAt: result.revealAt,
    };
  }

  async function presentCommunityResult(result) {
    const [challenger, opponent] = await Promise.all([
      findMember(String(result.challengerId)),
      findMember(String(result.opponentId)),
    ]);
    return {
      id: result.id,
      challengerId: String(result.challengerId),
      challengerName: challenger?.username || String(result.challengerId),
      opponentId: String(result.opponentId),
      opponentName: opponent?.username || String(result.opponentId),
      challengerMove: result.challengerChoice,
      opponentMove: result.opponentChoice,
      winnerId: result.winnerId ? String(result.winnerId) : null,
      wager: Number(result.wager) || 0,
      completedAt: Number(result.completedAt),
      showAt: Number(result.showAt) || Number(result.completedAt),
      revealAt: Number(result.revealAt) || Number(result.completedAt),
    };
  }

  app.get(base, async (req, res) => {
    const userId = String(req.user.userId);
    try {
      const games = readCurrentGames();
      const incoming = [];
      const outgoing = [];
      for (const game of games.values()) {
        if (String(game.opponentId) === userId && !game.choices?.[userId]) {
          incoming.push(await presentGame(game, 'incoming'));
        } else if (String(game.challengerId) === userId) {
          outgoing.push(await presentGame(game, 'outgoing'));
        }
      }
      const [recent, community] = results
        ? await Promise.all([results.recent(userId), results.history(null, 100)])
        : [[], []];
      const live = await Promise.all(community.map(presentCommunityResult));
      return res.json({
        incoming, outgoing,
        recent: await Promise.all(recent.map((result) => presentResult(result, userId))),
        live: live
          .filter((round) => round.showAt + RPS_LIVE_ROUND_MS >= Date.now() - RPS_LIVE_ROUND_MS)
          .sort((a, b) => a.showAt - b.showAt || a.id.localeCompare(b.id)),
        serverTime: Date.now(),
      });
    } catch (error) {
      console.error('Failed to load RPS challenges:', error);
      return res.status(500).json({ message: 'Could not load RPS challenges.' });
    }
  });

  app.get(`${base}/history`, async (req, res) => {
    const requestedUserId = typeof req.query.userId === 'string' ? req.query.userId.trim() : '';
    if (requestedUserId && !DISCORD_USER_ID.test(requestedUserId)) {
      return res.status(400).json({ message: 'Choose a valid member.' });
    }
    try {
      const history = results ? await results.history(requestedUserId || null, 50) : [];
      if (requestedUserId) {
        const [matches, stats] = await Promise.all([
          Promise.all(history.map((result) => presentResult(result, requestedUserId))),
          results ? results.stats(requestedUserId) : { played: 0, wins: 0, losses: 0, draws: 0 },
        ]);
        return res.json({ userId: requestedUserId, stats, matches });
      }
      return res.json({ matches: await Promise.all(history.map(presentCommunityResult)) });
    } catch (error) {
      console.error('Failed to load RPS history:', error);
      return res.status(500).json({ message: 'Could not load RPS history.' });
    }
  });

  app.post(base, serializeMutation(async (req, res) => {
    const challengerId = String(req.user.userId);
    const opponentId = String(req.body?.opponentId || '').trim();
    const wager = Number(req.body?.wager);
    const choice = String(req.body?.choice || '').toLowerCase();

    if (!DISCORD_USER_ID.test(opponentId)) return res.status(400).json({ message: 'Choose a valid member.' });
    if (challengerId === opponentId) return res.status(400).json({ message: 'You cannot challenge yourself.' });
    if (!Number.isSafeInteger(wager) || wager <= 0) return res.status(400).json({ message: 'Enter a positive whole-number wager.' });
    if (!RPS_CHOICES.has(choice)) return res.status(400).json({ message: 'Choose rock, paper, or scissors.' });

    try {
      const opponent = await findMember(opponentId);
      if (!opponent) return res.status(404).json({ message: 'That member could not be found.' });

      const gameId = gameIdFor(challengerId, opponentId);
      const [challengerBalance, opponentBalance] = await Promise.all([
        getBalances(challengerId),
        getBalances(opponentId),
      ]);
      const games = readCurrentGames();
      if (games.has(gameId)) return res.status(409).json({ message: 'You already have an active game with that member.' });
      const reserved = getReservedVolts(games, challengerId);
      if (challengerBalance.wallet - reserved < wager) {
        return res.status(400).json({ message: `You need ${wager} available Volts after active wagers.` });
      }
      if (opponentBalance.wallet < wager) {
        return res.status(400).json({ message: `${opponent.username || 'That member'} does not have enough Volts.` });
      }

      const createdAt = Date.now();
      games.set(gameId, {
        roundId: randomUUID(),
        challengerId,
        opponentId,
        wager,
        choices: { [challengerId]: choice },
        createdAt,
        expiresAt: createdAt + GAME_TIMEOUT_MS,
        source: 'web',
      });
      saveGamesFn(games);
      return res.status(201).json({
        success: true,
        message: `Challenge sent to ${opponent.username || opponentId} for ${wager} Volts.`,
      });
    } catch (error) {
      console.error('Failed to create an RPS challenge:', error);
      return res.status(500).json({ message: 'Could not create the RPS challenge.' });
    }
  }));

  app.post(`${base}/:opponentId/respond`, serializeMutation(async (req, res) => {
    const userId = String(req.user.userId);
    const opponentId = String(req.params.opponentId || '');
    const choice = String(req.body?.choice || '').toLowerCase();
    if (!RPS_CHOICES.has(choice)) return res.status(400).json({ message: 'Choose rock, paper, or scissors.' });

    try {
      const gameId = gameIdFor(userId, opponentId);
      const pending = readCurrentGames().get(gameId);
      if (!pending || String(pending.opponentId) !== userId ||
        (req.body?.roundId && req.body.roundId !== roundId(pending))) {
        return res.status(404).json({ message: 'That incoming challenge is no longer active.' });
      }

      const challengerId = String(pending.challengerId);
      const [challengerBalance, opponentBalance] = await Promise.all([
        getBalances(challengerId),
        getBalances(userId),
      ]);
      const games = readCurrentGames();
      const game = games.get(gameId);
      if (!game || roundId(game) !== roundId(pending)) {
        return res.status(404).json({ message: 'That incoming challenge is no longer active.' });
      }
      const wager = Number(game.wager);
      if (challengerBalance.wallet < wager || opponentBalance.wallet < wager) {
        games.delete(gameId);
        saveGamesFn(games);
        return res.status(409).json({ message: 'The challenge was cancelled because a player no longer has enough Volts.' });
      }

      const challengerChoice = game.choices?.[challengerId];
      if (!RPS_CHOICES.has(challengerChoice)) {
        games.delete(gameId);
        saveGamesFn(games);
        return res.status(409).json({ message: 'The challenge data was invalid and has been cancelled.' });
      }
      const result = determineWinner(challengerChoice, choice);
      let winnerId = null;
      let loserId = null;
      let bonusCount = null;
      let message = `Draw: both players chose ${choice}. No Volts exchanged.`;

      // Remove the challenge before applying rewards so repeated responses cannot pay twice.
      games.delete(gameId);
      saveGamesFn(games);

      if (result !== 0) {
        winnerId = result === 1 ? challengerId : userId;
        loserId = result === 1 ? userId : challengerId;
        await updateWallet(winnerId, wager, { eventType: 'earned', source: 'rps_wager', counterpartyId: loserId });
        await updateWallet(loserId, -wager, { eventType: 'spent', source: 'rps_wager', counterpartyId: winnerId });
        bonusCount = await awardBonus(winnerId, updateWallet);
        message = winnerId === userId
          ? `You won ${wager} Volts! ${challengerChoice} loses to ${choice}.`
          : `You lost ${wager} Volts. ${challengerChoice} beats ${choice}.`;
        if (winnerId === userId && bonusCount <= 3) message += ' You also earned an 8 Volt daily win bonus.';
      }

      let completed = makeRpsResult(game, choice, winnerId, bonusCount !== null && bonusCount <= 3);
      if (results) {
        completed = await results.record(completed).catch((error) => {
          console.error('Failed to save the RPS result:', error);
          return completed;
        });
      }
      const revealedRound = await presentResult(completed, userId);

      if (game.channelId && announceResult) {
        const summary = result === 0
          ? 'It is a draw! No Volts exchanged.'
          : `<@${winnerId}> wins **${wager}** Volts! (<@${loserId}> loses ${wager})`;
        void announceResult(game.channelId,
          `🪨📄✂️ **RPS result** between <@${challengerId}> and <@${userId}>:\n` +
          `• <@${challengerId}> chose **${challengerChoice}**\n` +
          `• <@${userId}> chose **${choice}**\n\n${summary}`
        ).catch((error) => console.error('Failed to announce the web RPS result in Discord:', error));
      }

      return res.json({
        success: true,
        message,
        result: result === 0 ? 'draw' : winnerId === userId ? 'win' : 'loss',
        challengerChoice,
        opponentChoice: choice,
        wager,
        bonusAwarded: bonusCount !== null && bonusCount <= 3,
        round: revealedRound,
        serverTime: Date.now(),
      });
    } catch (error) {
      console.error('Failed to resolve an RPS challenge:', error);
      return res.status(500).json({ message: 'Could not finish the RPS challenge.' });
    }
  }));

  app.delete(`${base}/:opponentId`, serializeMutation((req, res) => {
    const userId = String(req.user.userId);
    const opponentId = String(req.params.opponentId || '');
    try {
      const games = readCurrentGames();
      const gameId = gameIdFor(userId, opponentId);
      const game = games.get(gameId);
      if (!game || ![String(game.challengerId), String(game.opponentId)].includes(userId) ||
        (req.query.roundId && req.query.roundId !== roundId(game))) {
        return res.status(404).json({ message: 'That challenge is no longer active.' });
      }
      games.delete(gameId);
      saveGamesFn(games);
      return res.json({
        success: true,
        message: String(game.opponentId) === userId ? 'Challenge declined.' : 'Challenge cancelled.',
      });
    } catch (error) {
      console.error('Failed to cancel an RPS challenge:', error);
      return res.status(500).json({ message: 'Could not cancel the RPS challenge.' });
    }
  }));
}

module.exports = {
  GAME_TIMEOUT_MS,
  determineWinner,
  gameIdFor,
  registerRpsChallenges,
};
