'use strict';

const DEFAULT_TIME_ZONE = 'America/New_York';
const WEEK_START = 6; // Saturday
const WEEKLY_SEND_DAY = 1; // Monday
const METRICS_SECTION = /(?:^|\n)\*\*By the numbers\*\*\n[\s\S]*?\n\n(?=\*\*Highlights\*\*\s*(?:\n|$))/;

function zonedParts(timestamp, timeZone) {
  return Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric', month: 'numeric', day: 'numeric',
    hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23',
  }).formatToParts(new Date(timestamp * 1000))
    .filter((part) => part.type !== 'literal')
    .map((part) => [part.type, Number(part.value)]));
}

function localTimeToTimestamp(year, month, day, hour, minute, timeZone) {
  const localAsUtc = Date.UTC(year, month - 1, day, hour, minute, 0) / 1000;
  let timestamp = localAsUtc;
  for (let pass = 0; pass < 2; pass += 1) {
    const parts = zonedParts(timestamp, timeZone);
    const representedAsUtc = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second) / 1000;
    timestamp += localAsUtc - representedAsUtc;
  }
  return timestamp;
}

function resolveCustomReviewSend(localDateTime, timeZone = DEFAULT_TIME_ZONE) {
  const match = typeof localDateTime === 'string' && /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(localDateTime);
  if (!match) return null;
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  const timestamp = localTimeToTimestamp(year, month, day, hour, minute, timeZone);
  const parts = zonedParts(timestamp, timeZone);
  if (parts.year !== year || parts.month !== month || parts.day !== day
      || parts.hour !== hour || parts.minute !== minute) return null;
  return timestamp;
}

function shiftCalendarDate(year, month, day, days) {
  const shifted = new Date(Date.UTC(year, month - 1, day + days));
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

function calendarWeekday({ year, month, day }) {
  return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
}

function resolveReviewPeriod(type, now = Math.floor(Date.now() / 1000), options = {}) {
  if (!['weekly', 'monthly'].includes(type)) {
    throw new Error('Review type must be weekly or monthly.');
  }

  const timeZone = options.timeZone || DEFAULT_TIME_ZONE;
  const sendHour = Number.isInteger(options.hour) ? options.hour : 12;
  const sendMinute = Number.isInteger(options.minute) ? options.minute : 0;
  const current = zonedParts(now, timeZone);
  let startDate;
  let endDate;

  if (type === 'weekly') {
    const sendDate = zonedParts(resolveNextReviewSend(type, now, options), timeZone);
    const daysFromCutoffToSend = (WEEKLY_SEND_DAY - WEEK_START + 7) % 7;
    endDate = shiftCalendarDate(sendDate.year, sendDate.month, sendDate.day, -daysFromCutoffToSend);
    startDate = shiftCalendarDate(endDate.year, endDate.month, endDate.day, -7);
  } else {
    const firstDayHasSent = current.day === 1
      && (current.hour > sendHour || (current.hour === sendHour && current.minute >= sendMinute));
    startDate = { year: current.year, month: current.month, day: 1 };
    if (current.day === 1 && !firstDayHasSent) {
      startDate = shiftCalendarDate(current.year, current.month, 1, -1);
      startDate.day = 1;
    }
    endDate = shiftCalendarDate(startDate.year, startDate.month + 1, 1, 0);
  }

  return {
    type,
    since: localTimeToTimestamp(startDate.year, startDate.month, startDate.day, 0, 0, timeZone),
    until: localTimeToTimestamp(endDate.year, endDate.month, endDate.day, 0, 0, timeZone),
    timeZone,
  };
}

function resolveNextReviewSend(type, now = Math.floor(Date.now() / 1000), options = {}) {
  if (!['weekly', 'monthly'].includes(type)) throw new Error('Review type must be weekly or monthly.');
  const timeZone = options.timeZone || DEFAULT_TIME_ZONE;
  const hour = Number.isInteger(options.hour) ? options.hour : 12;
  const minute = Number.isInteger(options.minute) ? options.minute : 0;
  const current = zonedParts(now, timeZone);
  let target;
  let scheduledAt;

  if (type === 'weekly') {
    const dayOfWeek = calendarWeekday(current);
    target = shiftCalendarDate(current.year, current.month, current.day, (WEEKLY_SEND_DAY - dayOfWeek + 7) % 7);
    scheduledAt = localTimeToTimestamp(target.year, target.month, target.day, hour, minute, timeZone);
    if (scheduledAt <= now) {
      target = shiftCalendarDate(target.year, target.month, target.day, 7);
      scheduledAt = localTimeToTimestamp(target.year, target.month, target.day, hour, minute, timeZone);
    }
    return scheduledAt;
  }

  target = { year: current.year, month: current.month, day: 1 };
  scheduledAt = localTimeToTimestamp(target.year, target.month, 1, hour, minute, timeZone);
  if (scheduledAt <= now) {
    target = shiftCalendarDate(current.year, current.month + 1, 1, 0);
    scheduledAt = localTimeToTimestamp(target.year, target.month, 1, hour, minute, timeZone);
  }
  return scheduledAt;
}

function normalizeQueuedWeeklySend(scheduledAt, periodUntil, options = {}) {
  const timeZone = options.timeZone || DEFAULT_TIME_ZONE;
  if (scheduledAt >= periodUntil && calendarWeekday(zonedParts(scheduledAt, timeZone)) === WEEKLY_SEND_DAY) {
    return scheduledAt;
  }
  return resolveNextReviewSend('weekly', Math.max(scheduledAt, periodUntil) - 1, options);
}

function formatDate(timestamp, timeZone, options = {}) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...options,
  }).format(new Date(timestamp * 1000));
}

function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(Number(value) || 0);
}

function buildReviewMetrics(data) {
  const topMembers = (data.topMembers || []).slice(0, 3);
  const memberLines = topMembers.length
    ? topMembers.map((member, index) => `${index + 1}. ${member.displayName || member.username || member.userID} — ${formatNumber(member.actions)} actions`).join('\n')
    : 'No member activity recorded yet.';
  const triviaLeaders = data.triviaLeaders || [];
  const additionalTriviaLeaders = data.additionalTriviaLeaders || 0;
  const triviaNames = triviaLeaders.map((winner) => winner.displayName || winner.userID);
  if (additionalTriviaLeaders) triviaNames.push(`${formatNumber(additionalTriviaLeaders)} more`);
  const triviaWins = triviaLeaders[0]?.wins;
  const triviaLine = triviaLeaders.length
    ? `${triviaNames.join(', ')} — ${formatNumber(triviaWins)} ${triviaWins === 1 ? 'win' : 'wins'}${triviaNames.length > 1 ? ' each (tied)' : ''}`
    : 'No trivia wins recorded for this period.';

  return `**By the numbers**
• ${formatNumber(data.activeMembers)} active members
• ${formatNumber(data.earned)} Volts earned
• ${formatNumber(data.spent)} Volts spent
• ${formatNumber(data.quests)} quests completed
• ${formatNumber(data.shopPurchases)} shop purchases
• ${formatNumber(data.redemptions)} items redeemed
• ${formatNumber(data.giveawayEntries)} giveaway entries
• ${formatNumber(data.raffleTickets)} raffle tickets

**Most active members**
${memberLines}

**Top trivia winner${triviaNames.length > 1 ? 's' : ''}**
${triviaLine}`;
}

function refreshReviewMetrics(content, data) {
  if (!METRICS_SECTION.test(content)) return null;
  return content.replace(METRICS_SECTION, (section) => {
    const leadingNewline = section.startsWith('\n') ? '\n' : '';
    return `${leadingNewline}${buildReviewMetrics(data)}\n\n`;
  });
}

function buildReviewTemplate(type, period, data) {
  const title = type === 'weekly' ? 'Weekly Announcement' : 'Monthly Announcement';
  const timeZone = period.timeZone || DEFAULT_TIME_ZONE;
  const periodEnd = Math.max(period.since, period.until - 1);
  const dateLabel = type === 'monthly'
    ? formatDate(period.since, timeZone, { month: 'long', day: undefined })
    : `${formatDate(period.since, timeZone)} – ${formatDate(periodEnd, timeZone)}`;

  return `# ⚡ ${title} — ${dateLabel}

Here’s what happened across the Volt community this ${type === 'weekly' ? 'week' : 'month'}.

${buildReviewMetrics(data)}

**Highlights**
• [Add the biggest wins, launches, or community moments]

**Community spotlight**
• [Recognize a member or contribution]

**Coming up**
• [Add next ${type === 'weekly' ? "week's" : "month's"} events, quests, or priorities]`;
}

module.exports = {
  DEFAULT_TIME_ZONE, resolveReviewPeriod, resolveNextReviewSend, normalizeQueuedWeeklySend,
  buildReviewTemplate, refreshReviewMetrics, resolveCustomReviewSend,
};
