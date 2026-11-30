'use strict';

const DAY_SECONDS = 86400;

function startOfUtcDay(timestamp) {
  const date = new Date(timestamp * 1000);
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) / 1000;
}

function resolveReviewPeriod(type, now = Math.floor(Date.now() / 1000)) {
  if (!['weekly', 'monthly'].includes(type)) {
    throw new Error('Review type must be weekly or monthly.');
  }

  const today = startOfUtcDay(now);
  const date = new Date(today * 1000);
  const since = type === 'weekly'
    ? today - (((date.getUTCDay() + 6) % 7) * DAY_SECONDS)
    : Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) / 1000;

  return { type, since, until: now + 1 };
}

function formatDate(timestamp, options = {}) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    ...options,
  }).format(new Date(timestamp * 1000));
}

function formatNumber(value) {
  return new Intl.NumberFormat('en-US').format(Number(value) || 0);
}

function buildReviewTemplate(type, period, data) {
  const title = type === 'weekly' ? 'Weekly Review' : 'Monthly Review';
  const periodEnd = Math.max(period.since, period.until - 1);
  const dateLabel = type === 'monthly'
    ? formatDate(period.since, { month: 'long', day: undefined })
    : `${formatDate(period.since)} – ${formatDate(periodEnd)}`;
  const topMembers = (data.topMembers || []).slice(0, 3);
  const memberLines = topMembers.length
    ? topMembers.map((member, index) => `${index + 1}. ${member.displayName || member.username || member.userID} — ${formatNumber(member.actions)} actions`).join('\n')
    : 'No member activity recorded yet.';

  return `# ⚡ ${title} — ${dateLabel}

Here’s what happened across the Volt community this ${type === 'weekly' ? 'week' : 'month'}.

**By the numbers**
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

**Highlights**
• [Add the biggest wins, launches, or community moments]

**Community spotlight**
• [Recognize a member or contribution]

**Coming up**
• [Add next ${type === 'weekly' ? "week's" : "month's"} events, quests, or priorities]

React below to join the conversation!`;
}

module.exports = { resolveReviewPeriod, buildReviewTemplate };
