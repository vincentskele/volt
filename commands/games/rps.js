// commands/games/rps.js
const { SlashCommandBuilder } = require('discord.js');
const { db, updateWallet, getBalances } = require('../../db');
const { loadGames, saveGames } = require('../../utils/persistRPS');
const { awardRPSBonus } = require('../../utils/rpsBonus');
const { createRpsResults, makeRpsResult } = require('../../utils/rpsResults');
const results = createRpsResults(db);

// === RPS GAME LOGIC ===
const GAME_TIMEOUT_MS = 2 * 60 * 60 * 1000;
const activeRPSGames = loadGames();

function scheduleGameTimeout(gameId, game, discordClient = null) {
  const now = Date.now();
  game.createdAt = Number(game.createdAt) || now;
  game.expiresAt = Number(game.expiresAt) || game.createdAt + GAME_TIMEOUT_MS;
  const expectedExpiry = game.expiresAt;
  game.timeout = setTimeout(async () => {
    const latestGames = loadGames();
    const latest = latestGames.get(gameId);
    if (!latest || Number(latest.expiresAt) !== expectedExpiry || Number(latest.expiresAt) > Date.now()) return;
    latestGames.delete(gameId);
    saveGames(latestGames);
    const active = activeRPSGames.get(gameId);
    if (active && Number(active.expiresAt) === expectedExpiry) activeRPSGames.delete(gameId);

    if (discordClient && latest.channelId) {
      const channel = await discordClient.channels.fetch(latest.channelId).catch(() => null);
      channel?.send(`⏰ RPS between <@${latest.challengerId}> and <@${latest.opponentId}> expired.`).catch(() => {});
    }
  }, Math.max(0, expectedExpiry - now));
}

function refreshActiveGames(discordClient = null) {
  for (const game of activeRPSGames.values()) clearTimeout(game.timeout);
  activeRPSGames.clear();
  const savedGames = loadGames();
  let changed = false;
  for (const [gameId, game] of savedGames) {
    const hadCreatedAt = Number.isFinite(Number(game.createdAt));
    const hadExpiresAt = Number.isFinite(Number(game.expiresAt));
    game.createdAt = Number(game.createdAt) || Date.now();
    game.expiresAt = Number(game.expiresAt) || game.createdAt + GAME_TIMEOUT_MS;
    if (!hadCreatedAt || !hadExpiresAt) changed = true;
    if (game.expiresAt <= Date.now()) {
      savedGames.delete(gameId);
      changed = true;
      continue;
    }
    activeRPSGames.set(gameId, game);
    scheduleGameTimeout(gameId, game, discordClient);
  }
  if (changed) saveGames(savedGames);
}

refreshActiveGames();

function findSingleOpponent(me) {
  const games = [];
  for (const g of activeRPSGames.values()) {
    if (g.challengerId === me || g.opponentId === me) games.push(g);
  }
  if (games.length === 1) {
    const g = games[0];
    return g.challengerId === me ? g.opponentId : g.challengerId;
  }
  return games.length === 0 ? 'none' : 'multiple';
}

function getReservedVolts(userId) {
  let reserved = 0;
  for (const g of activeRPSGames.values()) {
    if (g.challengerId === userId) reserved += g.wager;
  }
  return reserved;
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('rps')
    .setDescription('Rock Paper Scissors for volts.')
    .addSubcommand(sc =>
      sc.setName('challenge')
        .setDescription('Start a new RPS game (lock in your first move).')
        .addUserOption(o =>
          o.setName('opponent')
            .setDescription('Who you want to challenge')
            .setRequired(true))
        .addIntegerOption(o =>
          o.setName('wager')
            .setDescription('Volts to wager')
            .setRequired(true))
        .addStringOption(o =>
          o.setName('choice')
            .setDescription('Your first move')
            .setRequired(true)
            .addChoices(
              { name: 'Rock', value: 'rock' },
              { name: 'Paper', value: 'paper' },
              { name: 'Scissors', value: 'scissors' }
            )))
    .addSubcommand(sc =>
      sc.setName('respond')
        .setDescription('Submit your move for an active RPS game.')
        .addStringOption(o =>
          o.setName('choice')
            .setDescription('rock / paper / scissors')
            .setRequired(true)
            .addChoices(
              { name: 'Rock', value: 'rock' },
              { name: 'Paper', value: 'paper' },
              { name: 'Scissors', value: 'scissors' }
            ))
        .addUserOption(o =>
          o.setName('opponent')
            .setDescription('Who challenged you (optional if only one active game)')
            .setRequired(false)))
    .addSubcommand(sc =>
      sc.setName('cancel')
        .setDescription('Cancel your active RPS game.')
        .addUserOption(o =>
          o.setName('opponent')
            .setDescription('Which opponent’s game to cancel (optional if only one active game)')
            .setRequired(false))),

  async execute(interaction) {
    refreshActiveGames(interaction.client);
    const me = interaction.user.id;
    const sub = interaction.options.getSubcommand();

    function resolveOpponent() {
      const opt = interaction.options.getUser('opponent');
      if (opt) return opt.id;
      const res = findSingleOpponent(me);
      if (res === 'none') return null;
      if (res === 'multiple') return 'many';
      return res;
    }

    if (sub === 'cancel') {
      const opp = resolveOpponent();
      if (!opp) return interaction.reply({ content: '⚠️ You have no active RPS games.', ephemeral: true });
      if (opp === 'many') return interaction.reply({ content: '⚠️ You have multiple active games; please specify an opponent.', ephemeral: true });

      const [A, B] = [me, opp].sort();
      const gameId = `${A}:${B}`;
      const g = activeRPSGames.get(gameId);
      if (!g) return interaction.reply({ content: '⚠️ No active game with that user.', ephemeral: true });

      clearTimeout(g.timeout);
      activeRPSGames.delete(gameId);
      saveGames(activeRPSGames);
      return interaction.reply({ content: '❌ Your RPS game has been cancelled.', ephemeral: true });
    }

    if (sub === 'respond') {
      const choice = interaction.options.getString('choice');
      const opp = resolveOpponent();
      if (!opp) return interaction.reply({ content: '⚠️ You have no active RPS games.', ephemeral: true });
      if (opp === 'many') return interaction.reply({ content: '⚠️ You have multiple active games; please specify an opponent.', ephemeral: true });

      const [A, B] = [me, opp].sort();
      const gameId = `${A}:${B}`;
      const g = activeRPSGames.get(gameId);
      if (!g) return interaction.reply({ content: '⚠️ No active game found with that user.', ephemeral: true });
      if (me !== g.opponentId) return interaction.reply({ content: '🚫 You weren’t challenged to respond.', ephemeral: true });
      if (g.choices[me]) return interaction.reply({ content: '⚠️ You already submitted your move.', ephemeral: true });

      clearTimeout(g.timeout);
      activeRPSGames.delete(gameId);
      saveGames(activeRPSGames);
      await interaction.reply({ content: `✅ You chose **${choice}**.`, ephemeral: true });
      const c = g.choices[g.challengerId];
      const o = choice;
      let result = 0;
      if (c === o) result = 0;
      else if ((c === 'rock' && o === 'scissors') || (c === 'paper' && o === 'rock') || (c === 'scissors' && o === 'paper')) result = 1;
      else result = 2;

      let summary;
      let winner = null;
      let bonusCount = null;
      if (result === 0) {
        summary = `🤝 It's a draw! No volts exchanged.`;
      } else {
        winner = result === 1 ? g.challengerId : g.opponentId;
        const loser = result === 1 ? g.opponentId : g.challengerId;
        await updateWallet(winner, g.wager, { eventType: 'earned', source: 'rps_wager', counterpartyId: loser });
        await updateWallet(loser, -g.wager, { eventType: 'spent', source: 'rps_wager', counterpartyId: winner });
        bonusCount = await awardRPSBonus(winner, updateWallet);
        summary = `🎉 <@${winner}> wins **${g.wager}** volts! (<@${loser}> loses ${g.wager})`;
        if (bonusCount <= 3) summary += `\n🏅 Bonus win (+8 Volts) ${bonusCount}/3 today!`;
      }

      await results.record(makeRpsResult(g, o, winner, bonusCount !== null && bonusCount <= 3))
        .catch((error) => console.error('Failed to save the Discord RPS result:', error));

      const chan = g.channelId
        ? await interaction.client.channels.fetch(g.channelId).catch(() => null)
        : interaction.channel;
      if (chan) chan.send(
        `🪨📄✂️ **RPS result** between <@${g.challengerId}> and <@${g.opponentId}>:\n` +
        `• <@${g.challengerId}> chose **${c}**\n` +
        `• <@${g.opponentId}> chose **${o}**\n\n` + summary
      ).catch(() => {});

      return;
    }

    // CHALLENGE
    const opponentUser = interaction.options.getUser('opponent');
    const wager = interaction.options.getInteger('wager');
    const choice = interaction.options.getString('choice');
    const them = opponentUser.id;

    if (me === them) return interaction.reply({ content: '🚫 You cannot challenge yourself.', ephemeral: true });
    if (wager <= 0) return interaction.reply({ content: '🚫 Wager must be positive.', ephemeral: true });

    const [A, B] = [me, them].sort();
    const gameId = `${A}:${B}`;
    if (activeRPSGames.has(gameId))
      return interaction.reply({ content: '⚠️ You already have an active game against that user.', ephemeral: true });

    const b1 = await getBalances(me);
    const b2 = await getBalances(them);
    refreshActiveGames(interaction.client);
    if (activeRPSGames.has(gameId))
      return interaction.reply({ content: '⚠️ You already have an active game against that user.', ephemeral: true });
    const reserved = getReservedVolts(me);
    const available = b1.wallet - reserved;

    if (available < wager)
      return interaction.reply({ content: `🚫 You need at least ${wager} available volts (after ${reserved} reserved) to challenge.`, ephemeral: true });
    if (b2.wallet < wager)
      return interaction.reply({ content: `🚫 <@${them}> does not have enough volts.`, ephemeral: true });

    const createdAt = Date.now();
    const g = {
      challengerId: me,
      opponentId: them,
      channelId: interaction.channel.id,
      wager,
      choices: { [me]: choice },
      createdAt,
      expiresAt: createdAt + GAME_TIMEOUT_MS,
      source: 'discord',
      timeout: null,
    };
    scheduleGameTimeout(gameId, g, interaction.client);

    activeRPSGames.set(gameId, g);
    saveGames(activeRPSGames);

    await interaction.reply({ content: `✅ Challenged <@${them}> for **${wager}** volts (you chose **${choice}**).`, ephemeral: true });
    interaction.channel.send(`🎮 <@${me}> challenged <@${them}> for **${wager}** volts — first move locked in!`).catch(() => {});
  }
};
