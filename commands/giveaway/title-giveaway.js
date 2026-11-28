// One command creates the complete set of title giveaways. Each title's
// environment variable specifies the Discord channel for that title.
const { SlashCommandBuilder } = require('@discordjs/builders');
const { EmbedBuilder, PermissionsBitField, AttachmentBuilder } = require('discord.js');
const path = require('path');
const fs = require('fs');
const db = require('../../db');
const { formatCurrency } = require('../../points');

const ENTRY_EMOJI = '🏷️';
const LONG_TIMEOUT_MAX = 2_147_483_647;
const BANNER_PATH = path.join(__dirname, '../banner_title.png');
const scheduledTitleGiveaways = new Set();
const TITLE_CONFIG = [
  { name: 'Drone', env: 'DRONE' },
  { name: 'Administrator', env: 'ADMINISTRATOR' },
  { name: 'Squad Leader', env: 'SQUAD_LEADER' },
  { name: 'Guard', env: 'GUARD' },
  { name: 'Prospector', env: 'PROSPECTOR' },
  { name: 'Monitor', env: 'MONITOR' },
  { name: 'Pilot', env: 'PILOT' },
  { name: 'Spy', env: 'SPY' },
  { name: 'Commander', env: 'COMMANDER' },
];

function durationToMs(value, unit) {
  const multipliers = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 };
  return multipliers[unit] ? value * multipliers[unit] : null;
}

function scheduleAt(endTimeMs, fn) {
  const tick = () => {
    const remaining = endTimeMs - Date.now();
    if (remaining <= 0) return fn();
    setTimeout(tick, Math.min(remaining, LONG_TIMEOUT_MAX));
  };
  tick();
}

function readConfiguredTitles(env = process.env) {
  const invalid = [];
  const titles = TITLE_CONFIG.map((title) => {
    const channelId = String(env[title.env] ?? '').trim();
    if (!/^[1-9]\d{16,19}$/.test(channelId)) {
      invalid.push(title.env);
    }
    return { ...title, channelId };
  });
  if (invalid.length) {
    throw new Error(`Set these environment variables to Discord channel IDs: ${invalid.join(', ')}`);
  }
  return titles;
}

async function postTitleGiveaway(channel, { giveaway_name, prize, winners, repeat, duration_ms }, endTime) {
  const endDate = new Date(endTime);
  const embed = new EmbedBuilder()
    .setTitle(`🏷️ ${giveaway_name}`)
    .setDescription(
      `Prize: **${prize}**\nWinners: **${winners}**\n` +
      `⏳ Ends at <t:${Math.floor(endTime / 1000)}:F>\n\nReact with ${ENTRY_EMOJI} to enter!`
    )
    .setColor(0x00BFFF)
    .setTimestamp(endDate);
  const files = [];
  if (fs.existsSync(BANNER_PATH)) {
    files.push(new AttachmentBuilder(BANNER_PATH, { name: 'banner_title.png' }));
    embed.setImage('attachment://banner_title.png');
  }

  const message = await channel.send({ embeds: [embed], files });
  let id;
  try {
    id = await db.saveTitleGiveaway(
      message.id, channel.id, endTime, prize, winners, giveaway_name, repeat, duration_ms
    );
  } catch (err) {
    await message.delete().catch(cleanupError => {
      console.error('Could not remove an unsaved title giveaway message:', cleanupError);
    });
    throw err;
  }
  let reactionAdded = false;
  try {
    await message.react(ENTRY_EMOJI);
    reactionAdded = true;
  } catch (err) {
    console.warn(`⚠️ Could not add the entry reaction to ${giveaway_name}:`, err);
  }
  return { id, channel_id: channel.id, end_time: endTime, giveaway_name, prize, winners, repeat, duration_ms, reactionAdded };
}

function scheduleTitleGiveaway(client, giveaway, channel) {
  if (scheduledTitleGiveaways.has(giveaway.id)) return;
  scheduledTitleGiveaways.add(giveaway.id);
  scheduleAt(giveaway.end_time, async () => {
    try {
      await concludeTitleGiveaway(client, giveaway, channel);
    } finally {
      scheduledTitleGiveaways.delete(giveaway.id);
    }
  });
}

async function startTitleGiveaway(channel, settings, endTime) {
  const giveaway = await postTitleGiveaway(channel, settings, endTime);
  scheduleTitleGiveaway(channel.client, giveaway, channel);
}

async function validateTitleGiveawayPrize(prize) {
  if (!isNaN(prize)) {
    if (!/^\d+$/.test(prize) || !Number.isSafeInteger(Number(prize)) || Number(prize) <= 0) {
      return 'A Volt prize must be a positive whole number.';
    }
  } else if (!await db.getAnyShopItemByName(prize)) {
    return `"${prize}" is not a valid shop item.`;
  }
  return null;
}

async function concludeTitleGiveaway(client, giveaway, channel) {
  const { id, giveaway_name: giveawayName, prize, winners: winnersCount, repeat, duration_ms } = giveaway;
  let locked = false;
  try {
    locked = await db.markTitleGiveawayCompleted(id);
    if (!locked) return console.warn(`[WARN] Title giveaway ${id} already completed. Skipping.`);

    channel ??= await client.channels.fetch(giveaway.channel_id).catch(() => null);
    const participantIDs = await db.getTitleGiveawayEntries(id);
    console.log(`[INFO] Concluding TITLE giveaway ID=${id} | entries=${participantIDs.length}`);
    if (!participantIDs.length) {
      await channel?.send(`🏷️ Title giveaway "**${giveawayName}**" ended, but no one entered.`);
      return;
    }

    const pool = [...participantIDs];
    const winners = [];
    const count = Math.min(winnersCount, pool.length);
    while (winners.length < count) {
      winners.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }

    let prizeLabel;
    if (!isNaN(prize)) {
      const amount = parseInt(prize, 10);
      for (const winnerId of winners) {
        await db.updateWallet(winnerId, amount, {
          eventType: 'earned', source: 'title_giveaway', metadata: { giveawayId: id },
        });
      }
      prizeLabel = formatCurrency(amount);
    } else {
      const shopItem = await db.getAnyShopItemByName(prize);
      if (!shopItem) {
        await channel?.send(`⚠️ **${giveawayName}** ended, but prize item "**${prize}**" no longer exists in the shop.`);
        return;
      }
      for (const winnerId of winners) await db.addItemToInventory(winnerId, shopItem.itemID);
      prizeLabel = shopItem.name;
    }

    if (channel) {
      const summary = `🏷️ **${giveawayName}** ended!\nPrize: **${prizeLabel}**\n`;
      for (let offset = 0; offset < winners.length; offset += 50) {
        const mentions = winners.slice(offset, offset + 50).map(id => `<@${id}>`).join(', ');
        await channel.send(`${offset === 0 ? summary : ''}Winners: ${mentions}`);
      }
    }
  } catch (err) {
    console.error(`❌ Error concluding title giveaway "${giveawayName}":`, err);
    try { await channel?.send(`⚠️ Error concluding "**${giveawayName}**". Check logs.`); } catch (_) {}
  } finally {
    if (locked && channel && repeat > 0 && duration_ms > 0) {
      try {
        await startTitleGiveaway(channel, { ...giveaway, repeat: repeat - 1 }, Date.now() + duration_ms);
      } catch (err) {
        console.error(`❌ Could not repeat title giveaway "${giveawayName}":`, err);
      }
    }
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('title-giveaway')
    .setDescription('Starts one giveaway for each configured Solarian title.')
    .addIntegerOption(option => option
      .setName('duration')
      .setDescription('Duration for all nine title giveaways')
      .setRequired(true))
    .addStringOption(option => option
      .setName('timeunit')
      .setDescription('Time unit for the duration')
      .setRequired(true)
      .addChoices(
        { name: 'Minutes', value: 'minutes' },
        { name: 'Hours', value: 'hours' },
        { name: 'Days', value: 'days' }
      ))
    .addIntegerOption(option => option
      .setName('winners')
      .setDescription('Number of winners per title giveaway')
      .setMinValue(1)
      .setRequired(true))
    .addStringOption(option => option
      .setName('prize')
      .setDescription('Volt amount or shop item for each winner')
      .setAutocomplete(true)
      .setRequired(true))
    .addIntegerOption(option => option
      .setName('repeat')
      .setDescription('Number of additional rounds per title giveaway')
      .setMinValue(0)),

  async autocomplete(interaction) {
    const query = interaction.options.getFocused().toLowerCase();
    const items = await db.getAllShopItems();
    await interaction.respond(items
      .filter(({ name }) => name.length <= 100 && name.toLowerCase().includes(query))
      .slice(0, 25)
      .map(({ name }) => ({ name, value: name })));
  },

  async execute(interaction) {
    const started = [];
    try {
      if (!interaction.member.permissions.has(PermissionsBitField.Flags.Administrator)) {
        return interaction.reply({ content: '🚫 Only admins can start title giveaways.', ephemeral: true });
      }

      const durationValue = interaction.options.getInteger('duration');
      const timeUnit = interaction.options.getString('timeunit');
      const durationMs = durationToMs(durationValue, timeUnit);
      const winners = interaction.options.getInteger('winners');
      const prize = interaction.options.getString('prize')?.trim();
      const repeat = interaction.options.getInteger('repeat') ?? 0;
      if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || Date.now() + durationMs > 8.64e15 ||
          !Number.isSafeInteger(winners) || winners <= 0 || !Number.isSafeInteger(repeat) || repeat < 0 || !prize) {
        return interaction.reply({ content: '🚫 Enter a valid duration, winner count, prize, and repeat count.', ephemeral: true });
      }

      let configuredTitles;
      try {
        configuredTitles = readConfiguredTitles();
      } catch (error) {
        return interaction.reply({ content: `🚫 ${error.message}`, ephemeral: true });
      }

      await interaction.deferReply({ ephemeral: true });

      const prizeError = await validateTitleGiveawayPrize(prize);
      if (prizeError) return interaction.editReply(`🚫 ${prizeError}`);

      const destinations = await Promise.all(configuredTitles.map(async (title) => ({
        title,
        channel: await interaction.client.channels.fetch(title.channelId).catch(() => null),
      })));
      const hasBanner = fs.existsSync(BANNER_PATH);
      const flags = PermissionsBitField.Flags;
      const unavailable = destinations.filter(({ channel }) => {
        if (!channel?.isSendable() || channel.guildId !== interaction.guildId) return true;
        const required = [
          flags.ViewChannel,
          channel.isThread() ? flags.SendMessagesInThreads : flags.SendMessages,
          flags.EmbedLinks,
          flags.AddReactions,
          flags.ReadMessageHistory,
        ];
        if (hasBanner) required.push(flags.AttachFiles);
        return !channel.permissionsFor(interaction.client.user)?.has(required);
      });
      if (unavailable.length) {
        return interaction.editReply(
          `🚫 Check the configured channels and bot permissions for: ${unavailable.map(({ title }) => title.env).join(', ')}`
        );
      }

      const endTime = Date.now() + durationMs;
      for (const { title, channel } of destinations) {
        await startTitleGiveaway(channel, {
          giveaway_name: `Title Giveaway: ${title.name}`, prize, winners, repeat, duration_ms: durationMs,
        }, endTime);
        started.push(`${title.name} → <#${channel.id}>`);
      }

      return interaction.editReply(
        `✅ Started ${started.length} title giveaways for ${durationValue} ${timeUnit}.\n${started.join('\n')}`
      );
    } catch (err) {
      console.error('❌ title-giveaway execute() fatal error:', err);
      const progress = started.length ? `\nAlready started:\n${started.join('\n')}` : '';
      const content = `🚫 Could not finish starting the title giveaways: ${err.message || err}${progress}`;
      if (interaction.deferred || interaction.replied) return interaction.editReply(content);
      return interaction.reply({ content, ephemeral: true });
    }
  },

  concludeTitleGiveaway,
  scheduleTitleGiveaway,
  postTitleGiveaway,
  readConfiguredTitles,
  validateTitleGiveawayPrize,
  _test: { TITLE_CONFIG, durationToMs, readConfiguredTitles },
};
