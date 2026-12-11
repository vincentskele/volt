const test = require('node:test');
const assert = require('node:assert/strict');
const { Client, MessageCollector, MessageType } = require('discord.js');
const { planTriviaModes, triviaRules, collectTriviaAnswers, rewardTriviaWinners } = require('../trivia');

function startRound(mode, options = {}) {
  const announcements = [];
  const channel = {
    id: 'trivia-channel',
    client: new Client({ intents: [] }),
    createMessageCollector(options) {
      return new MessageCollector(this, options);
    },
    async send(message) {
      announcements.push(message);
    },
  };
  const question = { id: 'question', createdTimestamp: 1_800_000_000_000 };
  const { collector, result } = collectTriviaAnswers(channel, question, { answers: ['Mercury', '☿'] }, mode, {
    isUserTimedOut: id => id === 'on-cooldown',
    ...options,
  });
  const payments = [];
  const finished = result.then(async roundResult => {
    if (roundResult !== null) {
      await rewardTriviaWinners(channel, question, roundResult.winners, mode, 20, async (id, amount, analytics) => {
        payments.push({ id, amount, ...analytics });
      }, roundResult.correctSubmissionCount);
    }
  });
  let nextId = 0;

  return {
    collector,
    finished,
    announcements,
    payments,
    async reply(userId, content, { offset = 500, messageId = question.id, type = MessageType.Reply, bot = false } = {}) {
      await collector.handleCollect({
        id: String(++nextId), channelId: channel.id, content, type,
        reference: { messageId }, createdTimestamp: question.createdTimestamp + offset,
        author: { id: userId, tag: userId, bot, toString: () => `<@${userId}>` },
      });
    },
  };
}

test('the daily plan shuffles the 70/20/10 mix and rounds small daily totals', () => {
  const day = planTriviaModes(10, () => 0);
  assert.deepEqual(day.toSorted(), [
    'Community Trivia', ...Array(7).fill('Fair Play'), 'Quick Draw', 'Quick Draw',
  ]);
  assert.notDeepEqual(day, planTriviaModes(10, () => 0.99));
  assert.deepEqual(planTriviaModes(5, () => 0.1).toSorted(), [
    ...Array(4).fill('Fair Play'), 'Quick Draw',
  ]);
  assert.deepEqual(planTriviaModes(5, () => 0.9).toSorted(), [
    'Community Trivia', ...Array(3).fill('Fair Play'), 'Quick Draw',
  ]);
  assert.match(triviaRules('Quick Draw', 20), /first correct reply wins \*\*20 Volts\*\*/);
  assert.match(triviaRules('Fair Play', 20), /15 seconds.*at random.*20 Volts/);
  assert.match(triviaRules('Community Trivia', 20), /15 seconds.*One correct player wins \*\*20 Volts\*\*.*Two split.*Three or more earn \*\*5 Volts\*\*/);
});

test('Quick Draw pays the first eligible correct reply immediately and keeps the original reply rules', async () => {
  const round = startRound('Quick Draw');
  assert.equal(round.collector.options.time, 86_400_000);
  await round.reply('on-cooldown', 'mercury');
  await round.reply('wrong-first', 'Venus');
  await round.reply('wrong-first', 'Mercury');
  await round.reply('plain-message', 'Mercury', { type: MessageType.Default });
  await round.reply('other-thread', 'Mercury', { messageId: 'another-question' });
  await round.reply('robot', 'Mercury', { bot: true });
  assert.equal(round.collector.ended, false);
  await round.reply('winner', 'It is MERCURY!', { offset: 16_000 });
  await round.finished;
  assert.equal(round.collector.endReason, 'answered');
  assert.deepEqual(round.payments, [{
    id: 'winner', amount: 20, eventType: 'earned', source: 'trivia',
    uniqueKey: 'trivia:question:winner', createdAt: 1_800_000_016,
  }]);
  assert.match(round.announcements[0], /<@winner> wins 20 Volts/);
});

test('Fair Play waits 15 seconds and draws one winner from the correct first replies', async (t) => {
  // Discord's collector timer is unref'ed. Keep the test alive until it fires.
  const keepAlive = setTimeout(() => {}, 16_000);
  t.after(() => clearTimeout(keepAlive));
  const round = startRound('Fair Play', { random: () => 0.9 });
  assert.equal(round.collector.options.time, 15_000);
  await round.reply('first', 'Mercury');
  await round.reply('wrong-first', 'Venus');
  await round.reply('wrong-first', 'Mercury');
  await round.reply('on-cooldown', '☿', { offset: 14_999 });
  await round.reply('first', 'Mercury', { offset: 14_999 });
  await round.reply('late', 'Mercury', { offset: 15_000 });
  assert.equal(round.collector.ended, false);
  assert.deepEqual(round.payments, []);
  await round.finished;
  assert.equal(round.collector.endReason, 'time');
  assert.deepEqual(round.payments.map(({ id, amount }) => [id, amount]), [['on-cooldown', 20]]);
  assert.match(round.announcements[0], /2 correct submissions.*<@on-cooldown> was chosen at random as the winner.*20 Volts/);
});

test('Community Trivia splits the round reward between two eligible players', async () => {
  const round = startRound('Community Trivia');
  assert.equal(round.collector.options.time, 15_000);
  await round.reply('first', 'Mercury');
  await round.reply('first', '☿');
  await round.reply('second', '☿', { offset: 14_999 });
  await round.reply('late', 'Mercury', { offset: 15_001 });
  await round.reply('wrong', 'Venus');
  assert.deepEqual(round.payments, []);
  round.collector.stop('time');
  await round.finished;
  assert.deepEqual(round.payments.map(({ id, amount, uniqueKey }) => [id, amount, uniqueKey]), [
    ['first', 10, 'trivia:question:first'], ['second', 10, 'trivia:question:second'],
  ]);
  assert.match(round.announcements[0], /2 players earned \*\*10 Volts\*\* each/);
});

test('Community Trivia pays the full reward to one correct player', async () => {
  const round = startRound('Community Trivia');
  await round.reply('winner', 'Mercury');
  round.collector.stop('time');
  await round.finished;
  assert.deepEqual(round.payments.map(({ id, amount }) => [id, amount]), [['winner', 20]]);
  assert.match(round.announcements[0], /1 player earned \*\*20 Volts\*\*/);
});

test('Community Trivia pays five Volts each when three or more players answer correctly', async () => {
  const round = startRound('Community Trivia');
  for (const id of ['first', 'second', 'third']) await round.reply(id, 'Mercury');
  round.collector.stop('time');
  await round.finished;
  assert.deepEqual(round.payments.map(({ amount }) => amount), [5, 5, 5]);
  assert.match(round.announcements[0], /3 players earned \*\*5 Volts\*\* each/);
});

test('Community Trivia splits an odd reward into whole Volts', async () => {
  const payouts = [];
  const announcements = [];
  const winners = ['first', 'second'].map(id => ({
    author: { id, tag: id, toString: () => `<@${id}>` }, createdTimestamp: 1_800_000_000_000,
  }));
  await rewardTriviaWinners({ send: async message => announcements.push(message) }, { id: 'question' },
    winners, 'Community Trivia', 55, async (id, amount) => payouts.push([id, amount]));
  assert.deepEqual(payouts, [['first', 28], ['second', 27]]);
  assert.match(announcements[0], /<@first> earned \*\*28 Volts\*\* and <@second> earned \*\*27 Volts\*\*/);
});

test('expired rounds without correct answers and canceled rounds do not pay out', async () => {
  const canceled = startRound('Community Trivia');
  await canceled.reply('first', 'Mercury');
  canceled.collector.stop('reset');
  await canceled.finished;
  assert.deepEqual(canceled.payments, []);
  assert.deepEqual(canceled.announcements, []);

  const expired = startRound('Fair Play');
  await expired.reply('wrong', 'Venus');
  expired.collector.stop('time');
  await expired.finished;
  assert.deepEqual(expired.payments, []);
  assert.match(expired.announcements[0], /No correct replies/);
});
