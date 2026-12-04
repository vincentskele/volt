const fs = require('fs');
const path = require('path');

const RPS_WIN_TRACKER_PATH = path.join(__dirname, '..', 'rpsWinTracker.json');

function getNewYorkDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

function loadTracker() {
  try {
    if (!fs.existsSync(RPS_WIN_TRACKER_PATH)) return new Map();
    return new Map(JSON.parse(fs.readFileSync(RPS_WIN_TRACKER_PATH, 'utf8')));
  } catch (error) {
    console.error('Failed to load the RPS win tracker:', error);
    return new Map();
  }
}

function saveTracker(tracker) {
  fs.writeFileSync(RPS_WIN_TRACKER_PATH, JSON.stringify([...tracker]), 'utf8');
}

async function awardRPSBonus(userId, updateWallet) {
  const today = getNewYorkDate();
  const tracker = loadTracker();
  const entry = tracker.get(userId) || { date: today, wins: 0 };

  if (entry.date !== today) {
    entry.date = today;
    entry.wins = 0;
  }

  entry.wins += 1;
  if (entry.wins <= 3) {
    await updateWallet(userId, 8, { eventType: 'earned', source: 'rps_bonus' });
  }

  tracker.set(userId, entry);
  saveTracker(tracker);
  return entry.wins;
}

module.exports = { awardRPSBonus, getNewYorkDate };
