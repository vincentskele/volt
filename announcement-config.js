'use strict';

const UPDATES_REWARD_CHANNEL_ID = '1225077096335015936';

function parseChannelIds(value) {
  const values = Array.isArray(value) ? value : [value];
  return [...new Set(values
    .flatMap((entry) => String(entry || '').split(','))
    .map((id) => id.trim())
    .filter((id) => /^\d{17,20}$/.test(id)))];
}

function resolveReactionRewardChannelIds(env = process.env) {
  return parseChannelIds(env.REACTION_REWARD_CHANNELS || env.REACTION_REWARD_CHANNEL);
}

function resolveAnnouncementChannels(env = process.env) {
  const configured = parseChannelIds(env.ANNOUNCEMENT_CHANNEL_IDS || env.ANNOUNCEMENT_CHANNEL_ID);
  const channelIds = configured.length ? configured : resolveReactionRewardChannelIds(env);
  const requestedDefault = parseChannelIds(env.ANNOUNCEMENT_DEFAULT_CHANNEL_ID)[0];
  return {
    channelIds,
    defaultChannelId: channelIds.includes(requestedDefault) ? requestedDefault : (channelIds[0] || null),
  };
}

module.exports = { UPDATES_REWARD_CHANNEL_ID, parseChannelIds, resolveReactionRewardChannelIds, resolveAnnouncementChannels };
