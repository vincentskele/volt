'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseChannelIds,
  resolveReactionRewardChannelIds,
  resolveAnnouncementChannels,
} = require('../announcement-config');
const { createWeeklyAnalyticsChart, normalizeSources } = require('../weekly-analytics-chart');

test('channel ID lists are trimmed, validated, and de-duplicated', () => {
  assert.deepEqual(
    parseChannelIds('1015076041934520330, invalid, 1015078531526574141,1015076041934520330'),
    ['1015076041934520330', '1015078531526574141']
  );
});

test('plural reaction reward channels retain the legacy single-channel fallback', () => {
  assert.deepEqual(resolveReactionRewardChannelIds({
    REACTION_REWARD_CHANNELS: '1015076041934520330,1015078531526574141',
  }), ['1015076041934520330', '1015078531526574141']);
  assert.deepEqual(resolveReactionRewardChannelIds({
    REACTION_REWARD_CHANNEL: '1015076041934520330',
  }), ['1015076041934520330']);
});

test('announcement channels use an allowed default and fall back to reward channels', () => {
  assert.deepEqual(resolveAnnouncementChannels({
    ANNOUNCEMENT_CHANNEL_IDS: '1015076041934520330,1015078531526574141',
    ANNOUNCEMENT_DEFAULT_CHANNEL_ID: '1015078531526574141',
  }), {
    channelIds: ['1015076041934520330', '1015078531526574141'],
    defaultChannelId: '1015078531526574141',
  });
  assert.deepEqual(resolveAnnouncementChannels({
    REACTION_REWARD_CHANNELS: '1015076041934520330,1015078531526574141',
  }).channelIds, ['1015076041934520330', '1015078531526574141']);
});

test('weekly analytics chart is a valid PNG and ignores empty sources', () => {
  const sources = normalizeSources([
    { source: 'quest', amount: 25 },
    { source: 'reaction', amount: 5 },
    { source: 'empty', amount: 0 },
  ]);
  assert.equal(sources.length, 2);
  const chart = createWeeklyAnalyticsChart(sources);
  assert.deepEqual(chart.subarray(0, 8), Buffer.from('89504e470d0a1a0a', 'hex'));
  assert.ok(chart.length > 1000);
});
