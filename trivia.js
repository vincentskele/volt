const { MessageType } = require('discord.js');

const ANSWER_WINDOW_MS = 15_000;
const COMMUNITY_REWARD = 5;
const QUICK_DRAW = 'Quick Draw';
const FAIR_PLAY = 'Fair Play';
const COMMUNITY_TRIVIA = 'Community Trivia';

function planTriviaModes(questionCount, random = Math.random) {
  // Sample each part of the day’s allocation evenly. The shared offset varies
  // who gets the extra round when the percentages do not divide evenly.
  const offset = random();
  const modes = Array.from({ length: questionCount }, (_, index) => {
    const share = (index + offset) / questionCount;
    if (share < 0.7) return FAIR_PLAY;
    if (share < 0.9) return QUICK_DRAW;
    return COMMUNITY_TRIVIA;
  });
  for (let index = modes.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1));
    [modes[index], modes[swap]] = [modes[swap], modes[index]];
  }
  return modes;
}

function triviaRules(mode, rewardAmount) {
  const replyRule = 'Use Discord’s **Reply** on the trivia question. Only your first reply counts.';
  if (mode === QUICK_DRAW) {
    return `${replyRule} The first correct reply wins **${rewardAmount} Volts**.`;
  }

  const windowRule = `${replyRule} You have **${ANSWER_WINDOW_MS / 1000} seconds** from when the question appears.`;
  return mode === FAIR_PLAY
    ? `${windowRule} One correct reply is chosen at random to win **${rewardAmount} Volts**.`
    : `${windowRule} Everyone who answers correctly earns **${COMMUNITY_REWARD} Volts**.`;
}

function collectTriviaAnswers(channel, questionMessage, trivia, mode, {
  isUserTimedOut,
  random = Math.random,
}) {
  const isQuickDraw = mode === QUICK_DRAW;
  const deadline = questionMessage.createdTimestamp + ANSWER_WINDOW_MS;
  const usersWhoReplied = new Set();
  const correctReplies = [];
  const acceptedAnswers = (trivia.answers || [trivia.answer]).map(answer => answer.toLowerCase());

  const collector = channel.createMessageCollector({
    filter: msg => msg.type === MessageType.Reply &&
      msg.reference?.messageId === questionMessage.id && !msg.author.bot &&
      (isQuickDraw ? !isUserTimedOut(msg.author.id) : msg.createdTimestamp < deadline),
    time: isQuickDraw ? 86_400_000 : ANSWER_WINDOW_MS,
  });

  const result = new Promise(resolve => {
    collector.on('collect', msg => {
      if (collector.ended || usersWhoReplied.has(msg.author.id)) return;
      usersWhoReplied.add(msg.author.id);
      const answer = msg.content.toLowerCase().trim();
      if (!acceptedAnswers.some(accepted => answer.includes(accepted))) return;

      correctReplies.push(msg);
      if (isQuickDraw) collector.stop('answered');
    });

    collector.once('end', (_, reason) => {
      if (reason === 'answered') return resolve({ winners: correctReplies, correctSubmissionCount: correctReplies.length });
      if (reason !== 'time') return resolve(null);
      if (mode === FAIR_PLAY && correctReplies.length > 0) {
        return resolve({
          winners: [correctReplies[Math.floor(random() * correctReplies.length)]],
          correctSubmissionCount: correctReplies.length,
        });
      }
      resolve({ winners: correctReplies, correctSubmissionCount: correctReplies.length });
    });
  });

  return { collector, result };
}

async function rewardTriviaWinners(channel, questionMessage, winners, mode, rewardAmount, updateWallet, correctSubmissionCount = winners.length) {
  if (winners.length === 0) {
    await channel.send('⌛ Time’s up! No correct replies this round.');
    return;
  }

  const amount = mode === COMMUNITY_TRIVIA ? COMMUNITY_REWARD : rewardAmount;
  const rewarded = [];
  for (const msg of winners) {
    try {
      await updateWallet(msg.author.id, amount, {
        eventType: 'earned',
        source: 'trivia',
        uniqueKey: `trivia:${questionMessage.id}:${msg.author.id}`,
        createdAt: Math.floor(msg.createdTimestamp / 1000),
      });
      rewarded.push(msg);
      console.log(`🏆 ${msg.author.tag} earned ${amount} Volts in ${mode}.`);
    } catch (error) {
      console.error(`❌ Failed to award trivia Volts to ${msg.author.tag}:`, error);
    }
  }

  if (mode === COMMUNITY_TRIVIA) {
    const players = rewarded.length === 1 ? 'player earned' : 'players earned';
    await channel.send(`✅ Community Trivia closed! ${rewarded.length} ${players} **${amount} Volts** each.`);
  } else if (mode === FAIR_PLAY && rewarded.length > 0) {
    const submissions = correctSubmissionCount === 1 ? 'submission' : 'submissions';
    await channel.send(`✅ There were **${correctSubmissionCount} correct ${submissions}**. ${rewarded[0].author} was chosen at random as the winner and wins **${amount} Volts**!`);
  } else if (rewarded.length > 0) {
    await channel.send(`✅ Correct! ${rewarded[0].author} wins ${amount} Volts!`);
  }
}

module.exports = {
  ANSWER_WINDOW_MS,
  QUICK_DRAW,
  planTriviaModes,
  triviaRules,
  collectTriviaAnswers,
  rewardTriviaWinners,
};
