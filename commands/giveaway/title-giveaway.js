// One command creates the complete set of title giveaways. Each title's
// environment variable controls the number of winners for that title.
const { SlashCommandBuilder } = require('@discordjs/builders');
const { EmbedBuilder, PermissionsBitField, AttachmentBuilder } = require('discord.js');
const path = require('path');
const fs = require('fs');
const db = require('../../db');

const ENTRY_EMOJI = '🏷️';
const LONG_TIMEOUT_MAX = 2_147_483_647;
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
    const rawValue = String(env[title.env] ?? '').trim();
    const winners = Number(rawValue);
    if (!/^\d+$/.test(rawValue) || !Number.isSafeInteger(winners) || winners <= 0) {
      invalid.push(title.env);
    }
    return { ...title, winners };
  });
  if (invalid.length) {
    throw new Error(`Set these environment variables to positive whole-number winner counts: ${invalid.join(', ')}`);
  }
  return titles;
}

async function concludeTitleGiveaway({ id, channel, giveawayName, prize, winnersCount }) {
  try {
    const locked = await db.markTitleGiveawayCompleted(id);
    if (!locked) return console.warn(`[WARN] Title giveaway ${id} already completed. Skipping.`);

    const participantIDs = await db.getTitleGiveawayEntries(id);
    console.log(`[INFO] Concluding TITLE giveaway ID=${id} | entries=${participantIDs.length}`);
    if (!participantIDs.length) {
      return channel.send(`🏷️ Title giveaway "**${giveawayName}**" ended, but no one entered.`);
    }

    const pool = [...participantIDs];
    const winners = [];
    while (winners.length < Math.min(winnersCount, pool.length)) {
      winners.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    }

    // Title prizes are shop items, so winners receive the matching item.
    const shopItem = await db.getAnyShopItemByName(prize);
    if (!shopItem) {
      return channel.send(`⚠️ **${giveawayName}** ended, but prize item "**${prize}**" no longer exists in the shop.`);
    }
    for (const winnerId of winners) await db.addItemToInventory(winnerId, shopItem.itemID);

    return channel.send(
      `🏷️ **${giveawayName}** ended!\n` +
      `Winners: ${winners.map(id => `<@${id}>`).join(', ')}\n` +
      `Prize: **${shopItem.name}**`
    );
  } catch (err) {
    console.error(`❌ Error concluding title giveaway "${giveawayName}":`, err);
    try { await channel.send(`⚠️ Error concluding "**${giveawayName}**". Check logs.`); } catch (_) {}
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
      )),

  async execute(interaction) {
    try {
      if (!interaction.member.permissions.has(PermissionsBitField.Flags.Administrator)) {
        return interaction.reply({ content: '🚫 Only admins can start title giveaways.', ephemeral: true });
      }

      const durationValue = interaction.options.getInteger('duration');
      const timeUnit = interaction.options.getString('timeunit');
      const durationMs = durationToMs(durationValue, timeUnit);
      if (!durationMs || durationValue <= 0) {
        return interaction.reply({ content: '🚫 Duration must be a positive number.', ephemeral: true });
      }

      let configuredTitles;
      try {
        configuredTitles = readConfiguredTitles();
      } catch (error) {
        return interaction.reply({ content: `🚫 ${error.message}`, ephemeral: true });
      }

      await interaction.deferReply({ ephemeral: true });

      // Validate the whole batch before posting, so bad setup cannot leave a partial set.
      const missingShopItems = [];
      for (const title of configuredTitles) {
        if (!await db.getAnyShopItemByName(title.name)) missingShopItems.push(title.name);
      }
      if (missingShopItems.length) {
        return interaction.editReply(
          `🚫 These title prizes do not exist as shop items: ${missingShopItems.join(', ')}`
        );
      }

      const channel = await interaction.client.channels.fetch(interaction.channelId);
      const bannerPath = path.join(__dirname, '../banner_title.png');
      const hasBanner = fs.existsSync(bannerPath);
      const started = [];

      for (const title of configuredTitles) {
        const endTime = Date.now() + durationMs;
        const endDate = new Date(endTime);
        const formattedEndDate = endDate.toUTCString().replace(' GMT', ' UTC');
        const giveawayName = `${title.name} Title Giveaway`;
        const embed = new EmbedBuilder()
          .setTitle(`🏷️ Title Giveaway: ${title.name}`)
          .setDescription(
            `Prize: **${title.name}**\nWinners: **${title.winners}**\n` +
            `⏳ Ends at **${formattedEndDate}**\n\nReact with ${ENTRY_EMOJI} to enter!`
          )
          .setColor(0x00BFFF)
          .setTimestamp(endDate);

        const files = [];
        if (hasBanner) {
          files.push(new AttachmentBuilder(bannerPath, { name: 'banner_title.png' }));
          embed.setImage('attachment://banner_title.png');
        }

        const message = await channel.send({ embeds: [embed], files });
        try { await message.react(ENTRY_EMOJI); } catch (err) {
          console.warn(`⚠️ Could not add the entry reaction to ${giveawayName}:`, err?.message || err);
        }
        const id = await db.saveTitleGiveaway(
          message.id, message.channel.id, endTime, title.name, title.winners, giveawayName, 0
        );

        started.push(title.name);
        console.log(`[INFO] TITLE giveaway started: "${giveawayName}" | ID=${id} | Winners=${title.winners} | Ends=${formattedEndDate}`);
        scheduleAt(endTime, () => concludeTitleGiveaway({
          id, channel, giveawayName, prize: title.name, winnersCount: title.winners,
        }));
      }

      return interaction.editReply(
        `✅ Started ${started.length} title giveaways for ${durationValue} ${timeUnit}: ${started.join(', ')}.`
      );
    } catch (err) {
      console.error('❌ title-giveaway execute() fatal error:', err);
      const content = `🚫 Failed to start the title giveaways: ${err.message || 'Unknown error'}`;
      if (interaction.deferred || interaction.replied) return interaction.editReply(content);
      return interaction.reply({ content, ephemeral: true });
    }
  },

  _test: { TITLE_CONFIG, durationToMs, readConfiguredTitles },
};
