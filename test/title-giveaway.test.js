const test = require('node:test');
const assert = require('node:assert/strict');

const { _test } = require('../commands/giveaway/title-giveaway');

test('title giveaway reads all nine configured winner counts', () => {
  const env = Object.fromEntries(_test.TITLE_CONFIG.map((title, index) => [title.env, String(index + 1)]));
  const titles = _test.readConfiguredTitles(env);

  assert.equal(titles.length, 9);
  assert.deepEqual(
    titles.map(({ name, winners }) => ({ name, winners })),
    _test.TITLE_CONFIG.map((title, index) => ({ name: title.name, winners: index + 1 }))
  );
});

test('title giveaway rejects missing, zero, and non-numeric winner counts', () => {
  const validEnv = Object.fromEntries(_test.TITLE_CONFIG.map(title => [title.env, '1']));

  assert.throws(() => _test.readConfiguredTitles({ ...validEnv, DRONE: '' }), /DRONE/);
  assert.throws(() => _test.readConfiguredTitles({ ...validEnv, ADMINISTRATOR: '0' }), /ADMINISTRATOR/);
  assert.throws(() => _test.readConfiguredTitles({ ...validEnv, COMMANDER: 'many' }), /COMMANDER/);
});

test('title giveaway command only asks for a shared duration', () => {
  const command = require('../commands/giveaway/title-giveaway').data.toJSON();
  assert.deepEqual(command.options.map(option => option.name), ['duration', 'timeunit']);
});
