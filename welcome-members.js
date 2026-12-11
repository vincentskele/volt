const { AttachmentBuilder, MessageFlags } = require('discord.js');
const fs = require('fs');
const path = require('path');

function parseIds(value) {
  return new Set((value || '').split(',').map((id) => id.trim()).filter(Boolean));
}

function hasVoltRole(member, roleIds) {
  return [...member.roles.cache.keys()].some((id) => roleIds.has(id));
}

const TITLE_CHANNELS = [
  ['Drone', 'DRONE'],
  ['Administrator', 'ADMINISTRATOR'],
  ['Squad Leader', 'SQUAD_LEADER'],
  ['Guard', 'GUARD'],
  ['Prospector', 'PROSPECTOR'],
  ['Monitor', 'MONITOR'],
  ['Pilot', 'PILOT'],
  ['Spy', 'SPY'],
  ['Commander', 'COMMANDER'],
];

function introductoryMessage(member, config, history) {
  const roleNames = new Set([...member.roles.cache.values()].map((role) => role.name?.toLowerCase()));
  const titleChannels = TITLE_CHANNELS
    .filter(([name, key]) => roleNames.has(name.toLowerCase()) && /^\d{17,20}$/.test(config[key] || ''))
    .map(([, key]) => `<#${config[key]}>`);
  const foodPartyGiveawayId = config.FOOD_PARTY_GIVEAWAY_CHANNEL_ID || '1432012231616368711';
  const lines = [];
  if (history?.last_lost_at) {
    lines.push(`You used to be here in <t:${Math.floor(history.first_recognized_at / 1000)}:D>, but I haven't seen you since <t:${Math.floor(history.last_lost_at / 1000)}:D>.`, '');
  }
  if (titleChannels.length) {
    lines.push('🏷️ **Title giveaways**', 'Your title channels:', ...titleChannels.map((channel) => `• ${channel}`));
  } else {
    lines.push('🏷️ **Title giveaways**', 'When you earn a title role, check its matching giveaway channel.');
  }
  if (/^\d{17,20}$/.test(foodPartyGiveawayId)) {
    lines.push('', '🎉 Also check out the:', `• <#${foodPartyGiveawayId}>`, '• https://solarians.world');
  }
  lines.push('', '⚡ **Volts and raffles**', 'Use Volts to buy raffle tickets. Every month, funds are allocated to bid on or buy Solarians to raffle.');
  lines.push('', 'Keep Calm and Love Solana! :) Beep boop!');
  return lines.join('\n');
}

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => db.run(sql, params, (error) => error ? reject(error) : resolve()));
}

function get(db, sql, params = []) {
  return new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row)));
}

function createWelcomeService({ db, databaseReady, config = process.env, logger = console }) {
  const roleIds = parseIds(config.WELCOME_ROLE_IDS || config.ALLOWED_ROLES);
  const channelId = config.WELCOME_CHANNEL_ID?.trim();
  const imagePath = config.WELCOME_IMAGE_PATH?.trim() || path.join(__dirname, 'assets', 'welcome-member.gif');
  const pending = new Map();
  const ready = databaseReady.then(() => run(db, `
    CREATE TABLE IF NOT EXISTS volt_member_history (
      guild_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      first_recognized_at INTEGER NOT NULL,
      recognized_at INTEGER,
      last_lost_at INTEGER,
      welcomed_at INTEGER,
      PRIMARY KEY (guild_id, user_id)
    )
  `));

  function serialize(key, operation) {
    const previous = pending.get(key) || Promise.resolve();
    const current = previous.catch(() => {}).then(operation);
    pending.set(key, current);
    current.finally(() => {
      if (pending.get(key) === current) pending.delete(key);
    }).catch(() => {});
    return current;
  }

  async function resolveChannel(guild) {
    const id = channelId || guild.systemChannelId;
    if (!id) return null;
    const channel = guild.channels.cache.get(id) || await guild.channels.fetch(id);
    return channel?.isTextBased() && typeof channel.send === 'function' ? channel : null;
  }

  function headingFor(member, history) {
    const mention = `<@${member.id}>`;
    if (history.last_lost_at) {
      return `Welcome back to Solarians - RoboDAO, ${mention}!`;
    }
    return `Welcome to Solarians - RoboDAO, ${mention}!`;
  }

  async function sendWelcome(member, channel, history) {
    const files = fs.existsSync(path.resolve(imagePath))
      ? [new AttachmentBuilder(path.resolve(imagePath))] : [];
    await channel.send({
      content: headingFor(member, history),
      files,
      allowedMentions: { users: [member.id] },
    });
    await channel.send({
      content: introductoryMessage(member, config, history),
      allowedMentions: { parse: [] },
      flags: MessageFlags.SuppressEmbeds,
    });
  }

  async function recognize(member, { atJoin = false } = {}) {
    if (!roleIds.size || member.user?.bot || !hasVoltRole(member, roleIds)) return;
    await ready;
    return serialize(`${member.guild.id}:${member.id}`, async () => {
      const old = await get(db, 'SELECT * FROM volt_member_history WHERE guild_id = ? AND user_id = ?', [member.guild.id, member.id]);
      if (old?.recognized_at && old.welcomed_at) return;
      const now = Date.now();
      const first = old?.first_recognized_at || (atJoin && member.joinedTimestamp && member.joinedTimestamp <= now ? member.joinedTimestamp : now);
      if (!old) {
        await run(db, 'INSERT INTO volt_member_history (guild_id, user_id, first_recognized_at, recognized_at) VALUES (?, ?, ?, ?)', [member.guild.id, member.id, first, now]);
      } else if (!old.recognized_at) {
        await run(db, 'UPDATE volt_member_history SET recognized_at = ?, welcomed_at = NULL WHERE guild_id = ? AND user_id = ?', [now, member.guild.id, member.id]);
      }
      const channel = await resolveChannel(member.guild);
      if (!channel) {
        logger.warn(`Volt welcome skipped: no text channel for guild ${member.guild.id}.`);
        return;
      }
      await sendWelcome(member, channel, old || { first_recognized_at: first });
      await run(db, 'UPDATE volt_member_history SET welcomed_at = ? WHERE guild_id = ? AND user_id = ?', [Date.now(), member.guild.id, member.id]);
    });
  }

  async function lose(member) {
    if (!roleIds.size || member.user?.bot) return;
    await ready;
    return serialize(`${member.guild.id}:${member.id}`, async () => {
      await run(db, `UPDATE volt_member_history SET recognized_at = NULL, last_lost_at = ?, welcomed_at = NULL
        WHERE guild_id = ? AND user_id = ? AND recognized_at IS NOT NULL`, [Date.now(), member.guild.id, member.id]);
    });
  }

  return { recognize, lose, preview: (member, channel) => sendWelcome(member, channel, {}), roleIds, ready };
}

module.exports = { createWelcomeService, hasVoltRole, introductoryMessage, parseIds };
