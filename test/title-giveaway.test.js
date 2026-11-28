const test = require('node:test');
const assert = require('node:assert/strict');

const command = require('../commands/giveaway/title-giveaway');
const db = require('../db');
const { _test } = command;
const validEnv = Object.fromEntries(_test.TITLE_CONFIG.map(({ env }, index) =>
  [env, String(123456789012345678n + BigInt(index))]
));

test('title giveaway preserves all nine Discord channel IDs as strings', () => {
  const titles = _test.readConfiguredTitles(validEnv);

  assert.equal(titles.length, 9);
  assert.deepEqual(
    titles.map(({ channelId }) => channelId),
    Object.values(validEnv)
  );
});

test('title giveaway rejects missing and malformed channel IDs', () => {
  assert.throws(() => _test.readConfiguredTitles({ ...validEnv, DRONE: '' }), /DRONE/);
  assert.throws(() => _test.readConfiguredTitles({ ...validEnv, ADMINISTRATOR: '1' }), /ADMINISTRATOR/);
  assert.throws(() => _test.readConfiguredTitles({ ...validEnv, COMMANDER: 'many' }), /COMMANDER/);
});

test('title giveaway command accepts shared settings for the nine giveaways', () => {
  assert.deepEqual(command.data.toJSON().options.map(option => option.name),
    ['duration', 'timeunit', 'winners', 'prize', 'repeat']);
});

test('one command posts and saves each title giveaway in its configured channel', async (t) => {
  const previous = Object.fromEntries(Object.keys(validEnv).map(key => [key, process.env[key]]));
  Object.assign(process.env, validEnv);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  const guildId = 'guild';
  const sends = [];
  const channels = Object.fromEntries(Object.values(validEnv).map(id => [id, {
    id,
    guildId,
    isSendable: () => true,
    isThread: () => false,
    permissionsFor: () => ({ has: () => true }),
    async send(payload) {
      if (typeof payload === 'string') return;
      const { embeds } = payload;
      sends.push([id, embeds[0].toJSON().title]);
      return { id: `message-${id}`, react: async () => {} };
    },
  }]));
  t.mock.method(db, 'getAnyShopItemByName', async () => ({}));
  const save = t.mock.method(db, 'saveTitleGiveaway', async () => 1);
  t.mock.method(db, 'markTitleGiveawayCompleted', async () => true);
  t.mock.method(db, 'getTitleGiveawayEntries', async () => ['a', 'b', 'c']);
  const award = t.mock.method(db, 'updateWallet', async () => {});
  t.mock.method(globalThis, 'setTimeout', () => {});
  const replies = [];
  const interaction = {
    guildId,
    member: { permissions: { has: () => true } },
    options: {
      getInteger: name => ({ duration: 1, winners: 3, repeat: 1 })[name],
      getString: name => ({ timeunit: 'days', prize: '25' })[name],
    },
    client: { channels: { fetch: async id => channels[id] } },
    deferReply: async () => {},
    editReply: async content => replies.push(content),
  };

  channels[validEnv.COMMANDER].guildId = 'another-guild';
  await command.execute(interaction);
  assert.match(replies[0], /COMMANDER/);
  assert.equal(sends.length, 0);
  assert.equal(save.mock.callCount(), 0);

  channels[validEnv.COMMANDER].guildId = guildId;
  await command.execute(interaction);
  assert.match(replies[1], /Started 9 title giveaways/);
  assert.deepEqual(sends, _test.TITLE_CONFIG.map(({ name, env }) =>
    [validEnv[env], `🏷️ Title Giveaway: ${name}`]
  ));
  assert.deepEqual(save.mock.calls.map(({ arguments: [, id, , prize, winners, , repeat, duration] }) =>
    [id, prize, winners, repeat, duration]),
    _test.TITLE_CONFIG.map(({ env }) => [validEnv[env], '25', 3, 1, 86_400_000]));
  assert.equal(new Set(save.mock.calls.map(({ arguments: args }) => args[2])).size, 1);

  await command.concludeTitleGiveaway(interaction.client, {
    id: 1, channel_id: validEnv.DRONE, giveaway_name: 'Title Giveaway: Drone',
    prize: '25', winners: 3, repeat: 1, duration_ms: 86_400_000,
  });
  assert.deepEqual(award.mock.calls.map(({ arguments: [userId, amount] }) => [userId, amount]).sort(),
    [['a', 25], ['b', 25], ['c', 25]]);
  assert.deepEqual(sends.at(-1), [validEnv.DRONE, '🏷️ Title Giveaway: Drone']);
  assert.deepEqual(save.mock.calls.at(-1).arguments.slice(3), ['25', 3, 'Title Giveaway: Drone', 0, 86_400_000]);
});
