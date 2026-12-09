// bot.js
require('dotenv').config();
const { Client, GatewayIntentBits, Partials, Collection, MessageType } = require('discord.js');
const fs = require('fs');
const path = require('path');
const util = require('util');
const { points } = require('./points');
const {
  getVoiceRewardWindow,
  getZonedParts,
  zonedDateTimeToEpoch,
} = require('./utils/voiceRewardWindow');
const { UPDATES_REWARD_CHANNEL_ID, resolveReactionRewardChannelIds } = require('./announcement-config');
const { createVoltBombService, isVoltBombChannel, resolveVoltBombConfig } = require('./volt-bomb');
const { createWelcomeService, hasVoltRole } = require('./welcome-members');

/**
 * Capture the last 160 structured console entries for the dashboard.
 */
const LOG_LIMIT = 160;
const consoleLogPath = path.join(__dirname, 'console.json');
let logBuffer = [];
try {
  const previousLogs = JSON.parse(fs.readFileSync(consoleLogPath, 'utf8'));
  if (Array.isArray(previousLogs)) logBuffer = previousLogs.slice(-LOG_LIMIT);
} catch {
  // A missing or invalid history file should not prevent the bot from starting.
}
const originalConsoleLog = console.log;
const originalConsoleWarn = console.warn;
const originalConsoleError = console.error;
const originalConsoleDebug = console.debug;

function updateLogBuffer(logEntry) {
  logBuffer.push(logEntry);
  if (logBuffer.length > LOG_LIMIT) {
    logBuffer.shift();
  }
  fs.writeFileSync(consoleLogPath, JSON.stringify(logBuffer), 'utf8');
}

function captureConsoleEntry(level, args) {
  const message = util.formatWithOptions({ colors: false, depth: 4, breakLength: 140 }, ...args);
  updateLogBuffer({ timestamp: new Date().toISOString(), level, message });
}

console.log = function (...args) {
  captureConsoleEntry('info', args);
  originalConsoleLog.apply(console, args);
};
console.warn = function (...args) {
  captureConsoleEntry('warn', args);
  originalConsoleWarn.apply(console, args);
};
console.error = function (...args) {
  captureConsoleEntry('error', args);
  originalConsoleError.apply(console, args);
};
console.debug = function (...args) {
  captureConsoleEntry('debug', args);
  originalConsoleDebug.apply(console, args);
};

// Import the required database functions (adjust to your actual db.js exports).
const {
  db: sqliteDb,
  databaseReady,
  getPendingGiveaways,
  getGiveawayEntries,
  deleteGiveaway,
  markGiveawayCompleted,
  updateWallet,
  getActiveRaffles,
  getPendingRaffles,
  getPrizeShopItemByName,
  addItemToInventory,
  getGiveawayByMessageId,
  addGiveawayEntry,
  removeGiveawayEntry,
  clearGiveawayEntries,
  getTitleGiveawayByMessageId,
  addTitleGiveawayEntry,
  removeTitleGiveawayEntry,
  getPendingTitleGiveaways,
  getTitleGiveawayEntries,
  setDaoCallPresence,
  getDaoCallProgress,
  awardDaoCallAttendance,
  awardXP,
  awardCappedXP,
  progressionConfig,
  trackAnalyticsEvent,
} = require('./db');

// Safe chunked timer — handles giveaways longer than Node's 24.8 day setTimeout cap
const LONG_TIMEOUT_MAX = 2_147_483_647;
function formatDuration(milliseconds) {
  const totalMinutes = Math.max(0, Math.round(milliseconds / 60_000));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  return `${hours}h`;
}

function scheduleAt(endTimeMs, fn) {
  const tick = () => {
    const remaining = endTimeMs - Date.now();
    if (remaining <= 0) return fn();
    setTimeout(tick, Math.min(remaining, LONG_TIMEOUT_MAX));
  };
  tick();
}

const scheduledGiveaways = new Set();
const scheduledRaffles = new Set();



// Initialize the bot client with necessary intents and partials.
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMessageReactions,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMembers,

  ],
  partials: [Partials.Message, Partials.Channel, Partials.Reaction],
});

const PREFIX = process.env.PREFIX || '$';
client.commands = new Collection();
const commandModules = {};

// Load events from the "events" folder
const eventsPath = path.join(__dirname, 'events'); // Adjust if your folder is elsewhere
const eventFiles = fs.readdirSync(eventsPath).filter(file => file.endsWith('.js'));

for (const file of eventFiles) {
  const filePath = path.join(eventsPath, file);
  const event = require(filePath);
  console.log(`[DEBUG] Registering event: ${event.name} from ${file}`);
  if (event.once) {
    client.once(event.name, (...args) => event.execute(...args));
  } else {
    client.on(event.name, (...args) => event.execute(...args));
  }
}


// ==========================
// 🚦 ALLOWED ROLES FILTER
// ==========================
// The ALLOWED_ROLES env variable should be a comma-separated list of role IDs.
// If left blank, no filtering is applied.
const ALLOWED_ROLES = process.env.ALLOWED_ROLES
  ? process.env.ALLOWED_ROLES.split(',').map(role => role.trim())
  : [];

const welcomeService = createWelcomeService({ db: sqliteDb, databaseReady });
function handleWelcomeError(error) {
  console.error('Volt welcome event failed:', error);
}
client.on('guildMemberAdd', (member) => {
  welcomeService.recognize(member, { atJoin: true }).catch(handleWelcomeError);
});
client.on('guildMemberUpdate', (before, after) => {
  const hadRole = hasVoltRole(before, welcomeService.roleIds);
  const hasRole = hasVoltRole(after, welcomeService.roleIds);
  if (!hadRole && hasRole) welcomeService.recognize(after).catch(handleWelcomeError);
  if (hadRole && !hasRole) welcomeService.lose(after).catch(handleWelcomeError);
});
client.on('guildMemberRemove', (member) => {
  welcomeService.lose(member).catch(handleWelcomeError);
});

if (ALLOWED_ROLES.length > 0) {
  console.log(`🚦 Bot is filtering by allowed roles: ${ALLOWED_ROLES.join(', ')}`);
} else {
  console.log(`🚦 Bot is not filtering by roles.`);
}

/**
 * Checks if the user (from a guild) has at least one of the allowed roles.
 * If no allowed roles are defined, returns true.
 * @param {User} user - The Discord user.
 * @param {Guild} guild - The guild in which to check the user's roles.
 * @returns {Promise<boolean>}
 */
async function userHasAllowedRole(user, guild) {
  if (ALLOWED_ROLES.length === 0) return true; // No filter applied.
  let member = guild.members.cache.get(user.id);
  if (!member) {
    try {
      member = await guild.members.fetch(user.id);
    } catch (err) {
      if (err?.code === 10013 || err?.status === 404) {
        console.warn(`Ignored role check for Discord user ${user.id}: user no longer exists.`);
      } else {
        console.error(`Error fetching member ${user.id} in guild ${guild.id}:`, err);
      }
      return false;
    }
  }
  return member.roles.cache.some(role => ALLOWED_ROLES.includes(role.id));
}

// ==========================
// COMMANDS LOADING
// ==========================
const commandsPath = path.join(__dirname, 'commands');
function loadCommands(dir) {
  console.log(`Scanning directory: ${dir}`);
  const entries = fs.readdirSync(dir);

  for (const entry of entries) {
    const fullPath = path.join(dir, entry);
    const stat = fs.statSync(fullPath);

    if (stat.isDirectory()) {
      console.log(`Entering subdirectory: ${entry}`);
      loadCommands(fullPath);
    } else if (entry.endsWith('.js')) {
      console.log(`Found command file: ${entry}`);
      try {
        const command = require(fullPath);
        // We check for slash command structure (command.data) or a normal 'execute'
        if ('data' in command && 'execute' in command) {
          // For slash commands:
          client.commands.set(command.data.name, command);
          // For prefix commands:
          commandModules[command.data.name] = command;
          console.log(`Loaded command: ${command.data.name}`);
        } else {
          console.warn(`⚠️ Skipped loading "${entry}" due to missing "data" or "execute".`);
        }
      } catch (err) {
        console.error(`❌ Error loading command "${entry}":`, err);
      }
    }
  }
}
loadCommands(commandsPath);

const raffleCommand = require('./commands/giveaway/raffle.js');
raffleCommand.setClient(client);

/**
 * Synchronize giveaway entries from Discord reactions to the database.
 * This ensures that the database reflects the actual participants.
 */
async function syncGiveawayEntries(giveaway) {
  try {
    const channel = await client.channels.fetch(giveaway.channel_id);
    if (!channel) return;
    const message = await channel.messages.fetch(giveaway.message_id);
    if (!message) return;

    const reaction = message.reactions.cache.get('🎉');
    if (!reaction) return;

    const usersReacted = await reaction.users.fetch();
    const participantIDs = usersReacted.filter(user => !user.bot).map(user => user.id);

    // Get existing entries from the database
    const existingEntries = (await getGiveawayEntries(giveaway.id))
      .map((userId) => String(userId || '').trim())
      .filter(Boolean);
    const existingUserIds = new Set(existingEntries);

    // Add new entries if they don't exist
    for (const userId of participantIDs) {
      if (!existingUserIds.has(userId)) {
        await addGiveawayEntry(giveaway.id, userId);
      }
    }

    // Remove users from the database if they no longer have the reaction
    for (const userId of existingEntries) {
      if (!participantIDs.includes(userId)) {
        await removeGiveawayEntry(giveaway.id, userId);
      }
    }
  } catch (error) {
    console.error('❌ Error syncing giveaway entries:', error);
  }
}

/**
 * Sync title giveaway entries from Discord reactions on restart.
 * Catches any reactions that happened while the bot was offline.
 */
async function syncTitleGiveawayEntries(titleGiveaway) {
  try {
    const channel = await client.channels.fetch(titleGiveaway.channel_id);
    if (!channel) return;
    const message = await channel.messages.fetch(titleGiveaway.message_id);
    if (!message) return;
    const reaction = message.reactions.cache.get("🏷️");
    if (!reaction) return;
    const usersReacted = await reaction.users.fetch();
    const participantIDs = usersReacted.filter(user => !user.bot).map(user => user.id);
    const existingEntries = await getTitleGiveawayEntries(titleGiveaway.id);
    const existingUserIds = new Set(existingEntries);
    for (const userId of participantIDs) {
      if (!existingUserIds.has(userId)) {
        await addTitleGiveawayEntry(titleGiveaway.id, userId);
        console.log(`✅ Synced title giveaway entry: user ${userId} in title giveaway ${titleGiveaway.id}`);
      }
    }
    for (const userId of existingEntries) {
      if (!participantIDs.includes(userId)) {
        await removeTitleGiveawayEntry(titleGiveaway.id, userId);
        console.log(`❌ Removed stale title giveaway entry: user ${userId} from title giveaway ${titleGiveaway.id}`);
      }
    }
  } catch (error) {
    console.error("❌ Error syncing title giveaway entries:", error);
  }
}

/**
 * Check if a user is already in a giveaway (real-time DB query).
 * @param {string} giveawayId - The giveaway ID.
 * @param {string} userId - The user ID.
 * @returns {Promise<boolean>} - True if the user is in the giveaway, false otherwise.
 */
async function checkUserInGiveaway(giveawayId, userId) {
  try {
    const existingEntries = await getGiveawayEntries(giveawayId);
    return existingEntries.includes(userId);
  } catch (error) {
    console.error(`❌ Error checking giveaway entry for user ${userId}:`, error);
    return false; // Default to false if there's an error
  }
}


/**
 * Add a giveaway entry when a user reacts with 🎉.
 */
client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot || reaction.emoji.name !== '🎉') return;

  try {
    if (reaction.partial) await reaction.fetch();
    const giveaway = await getGiveawayByMessageId(reaction.message.id);
    if (!giveaway) return;

    // ✅ NEW: Directly query the database to check if the user is already in `giveaway_entries`
    const userAlreadyEntered = await checkUserInGiveaway(giveaway.id, user.id);

    if (userAlreadyEntered) {
      console.log(`⚠️ User ${user.id} already entered in giveaway ${giveaway.id}. Skipping duplicate.`);
      return; // Stop execution if user is already in the giveaway
    }

    await addGiveawayEntry(giveaway.id, user.id);
    console.log(`📌 User ${user.id} entered giveaway ${giveaway.id}`);
  } catch (err) {
    console.error('⚠️ Error recording giveaway entry:', err);
  }
});



/**
 * Remove a giveaway entry when a user removes their 🎉 reaction.
 */
client.on('messageReactionRemove', async (reaction, user) => {
  if (user.bot || reaction.emoji.name !== '🎉') return;

  try {
    if (reaction.partial) await reaction.fetch();
    const giveaway = await getGiveawayByMessageId(reaction.message.id);
    if (!giveaway) return;

    // ✅ NEW: Force remove the user from the giveaway_entries table
    await removeGiveawayEntry(giveaway.id, user.id);
    console.log(`❌ User ${user.id} removed from giveaway ${giveaway.id}`);

    // ✅ NEW: Introduce a slight delay to allow the DB to update
    setTimeout(async () => {
      const stillInGiveaway = await checkUserInGiveaway(giveaway.id, user.id);
      if (stillInGiveaway) {
        console.log(`⚠️ User ${user.id} still exists in giveaway ${giveaway.id} after removal! Investigate!`);
      }
    }, 500); // Small delay to verify DB update

  } catch (err) {
    console.error('⚠️ Error handling reaction removal:', err);
  }
});


/**
 * Conclude a giveaway by selecting winners from the database and awarding prizes.
 */
async function concludeGiveaway(giveaway) {
  try {
    console.log(`⏳ DEBUG: Starting conclusion for giveaway ${giveaway.id}`);
    await syncGiveawayEntries(giveaway);

    const locked = await markGiveawayCompleted(giveaway.id);
    if (!locked) {
      console.warn(`[WARN] Giveaway ${giveaway.id} already completed. Skipping.`);
      return;
    }

    const giveawayName = giveaway.giveaway_name || giveaway.name || 'Giveaway';
    const webUiChannelId = process.env.WEBUI_GIVEAWAY_CHANNELID;
    const messageId = String(giveaway.message_id || '');
    const resolvedChannelId =
      (webUiChannelId && (!giveaway.channel_id || giveaway.channel_id === 'admin' || messageId.startsWith('admin-')))
        ? webUiChannelId
        : giveaway.channel_id;
    const channel = resolvedChannelId
      ? await client.channels.fetch(resolvedChannelId).catch(() => null)
      : null;
    if (!channel) {
      console.warn(`⚠️ Giveaway channel not found. Proceeding without announcement. Channel ID: ${resolvedChannelId}`);
    }

    // ✅ Fetch participants from the database and log what happens
    console.log(`🔄 DEBUG: Fetching participants from giveaway_entries for giveaway ${giveaway.id}`);
    const participants = await getGiveawayEntries(giveaway.id);
    console.log(`📊 DEBUG: Participants retrieved from DB for giveaway ${giveaway.id}:`, participants);

    if (!participants.length) {
      console.log(`🚨 DEBUG: No valid participants found for giveaway ${giveaway.id}!`);
      if (channel) {
        await channel.send(`Giveaway "${giveawayName}" ended with no valid participants.`);
      }
      await deleteGiveaway(giveaway.message_id);
      return;
    }

    // ✅ Select winners randomly (unique winners)
    const pool = [...participants];
    const winners = [];
    while (winners.length < Math.min(giveaway.winners, pool.length)) {
      const randomIndex = Math.floor(Math.random() * pool.length);
      const winnerId = pool.splice(randomIndex, 1)[0];
      winners.push(winnerId);
    }

    console.log(`🏆 DEBUG: Winners selected for giveaway ${giveaway.id}:`, winners);

    // ✅ Award prizes before announcing. A Discord outage should not prevent the prize award.
    for (const winnerId of winners) {
      if (!isNaN(giveaway.prize)) {
        const prizeAmount = parseInt(giveaway.prize, 10);
        await updateWallet(winnerId, prizeAmount, {
          eventType: 'earned', source: 'giveaway', metadata: { giveawayId: giveaway.id },
        });
        if (channel) {
          await channel.send(
            `🎉 Congrats <@${winnerId}>! You won **${giveawayName}** and received **${prizeAmount}${points.symbol}**.`
          ).catch((announceError) => {
            console.error(`⚠️ Prize awarded, but failed to announce giveaway ${giveaway.id} winner ${winnerId}:`, announceError);
          });
        }
      } else {
        const shopItem = await getPrizeShopItemByName(giveaway.prize);
        if (!shopItem || !shopItem.itemID) {
          console.error(`❌ Shop item "${giveaway.prize}" not found or missing itemID.`);
          if (channel) {
            await channel.send(`Error: Shop item "**${giveaway.prize}**" not found. Prize distribution failed.`);
          }
          continue;
        }
        await addItemToInventory(winnerId, shopItem.itemID);
        if (channel) {
          await channel.send(
            `🎉 Congrats <@${winnerId}>! You won **${giveawayName}** and received **${shopItem.name}**.`
          ).catch((announceError) => {
            console.error(`⚠️ Prize awarded, but failed to announce giveaway ${giveaway.id} winner ${winnerId}:`, announceError);
          });
        }
      }
    }

    // ✅ Cleanup
    await deleteGiveaway(giveaway.message_id);
    console.log(`✅ DEBUG: Giveaway ${giveaway.id} resolved and deleted.`);
  } catch (err) {
    console.error('⚠️ ERROR in concludeGiveaway():', err);
  }
}

function scheduleGiveawayConclusion(giveaway, reason) {
  if (!giveaway || scheduledGiveaways.has(giveaway.id)) return;
  scheduledGiveaways.add(giveaway.id);
  const remainingTime = giveaway.end_time - Date.now();
  if (remainingTime > 0) {
    scheduleAt(giveaway.end_time, () => {
      concludeGiveaway(giveaway).finally(() => scheduledGiveaways.delete(giveaway.id));
    });
    console.debug(`Scheduled giveaway ${giveaway.message_id} (${reason}) to conclude in ${formatDuration(remainingTime)}.`);
  } else {
    concludeGiveaway(giveaway).finally(() => scheduledGiveaways.delete(giveaway.id));
  }
}

function scheduleRaffleConclusion(raffle, reason) {
  if (!raffle || scheduledRaffles.has(raffle.id)) return;
  scheduledRaffles.add(raffle.id);
  const timeLeft = raffle.end_time - Date.now();
  if (timeLeft > 0) {
    scheduleAt(raffle.end_time, () => {
      concludeRaffle(raffle.id).finally(() => scheduledRaffles.delete(raffle.id));
    });
    console.debug(`Scheduled raffle "${raffle.name}" (ID: ${raffle.id}) (${reason}) in ${formatDuration(timeLeft)}.`);
  } else {
    concludeRaffle(raffle.id).finally(() => scheduledRaffles.delete(raffle.id));
  }
}

const db = require('./db'); // Now "db" is available

// Now you can do db.getRaffleParticipants, db.removeRaffleShopItem, etc.
const { concludeRaffle } = require('./commands/giveaway/raffle.js');


/**
 * Restore and schedule active giveaways on bot startup.
 */
client.once('clientReady', async () => {
  console.log(`✅ Logged in as ${client.user.tag}`);
  
  const activeGiveaways = await getPendingGiveaways();
  console.debug(`Restoring ${activeGiveaways.length} pending giveaways.`);

  for (const giveaway of activeGiveaways) {
    await syncGiveawayEntries(giveaway);
    scheduleGiveawayConclusion(giveaway, 'startup');
  }
});

client.once('clientReady', async () => {

  const activeRaffles = await getPendingRaffles();
  console.debug(`Restoring ${activeRaffles.length} pending raffles.`);

  for (const raffle of activeRaffles) {
    scheduleRaffleConclusion(raffle, 'startup');
  }
});

// =========================================
// 🏷️ TITLE GIVEAWAY REACTION HANDLERS
// =========================================

client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot || reaction.emoji.name !== '🏷️') return;
  try {
    if (reaction.partial) await reaction.fetch();
    const titleGiveaway = await getTitleGiveawayByMessageId(reaction.message.id);
    if (!titleGiveaway) return;
    await addTitleGiveawayEntry(titleGiveaway.id, user.id);
    console.log(`📌 User ${user.id} entered title giveaway ${titleGiveaway.id}`);
  } catch (err) {
    console.error('⚠️ Error recording title giveaway entry:', err);
  }
});

client.on('messageReactionRemove', async (reaction, user) => {
  if (user.bot || reaction.emoji.name !== '🏷️') return;
  try {
    if (reaction.partial) await reaction.fetch();
    const titleGiveaway = await getTitleGiveawayByMessageId(reaction.message.id);
    if (!titleGiveaway) return;
    await removeTitleGiveawayEntry(titleGiveaway.id, user.id);
    console.log(`❌ User ${user.id} removed from title giveaway ${titleGiveaway.id}`);
  } catch (err) {
    console.error('⚠️ Error removing title giveaway entry:', err);
  }
});

// =========================================
// 🏷️ TITLE GIVEAWAY CONCLUDE + RECOVERY
// =========================================

const { scheduleTitleGiveaway } = require('./commands/giveaway/title-giveaway');
let titleGiveawayRecoveryFinished = false;

client.once('clientReady', async () => {
  try {
    const pending = await getPendingTitleGiveaways();
    console.debug(`Restoring ${pending.length} pending title giveaways.`);
    for (const giveaway of pending) {
      await syncTitleGiveawayEntries(giveaway);
      scheduleTitleGiveaway(client, giveaway);
    }
  } catch (err) {
    console.error('❌ Could not restore title giveaways:', err);
  } finally {
    titleGiveawayRecoveryFinished = true;
  }
});

// Check every 60 seconds for newly-created web giveaways and raffles.
setInterval(async () => {
  try {
    const [activeGiveaways, activeRaffles] = await Promise.all([
      getPendingGiveaways(),
      getPendingRaffles(),
    ]);

    for (const giveaway of activeGiveaways) {
      scheduleGiveawayConclusion(giveaway, 'poll');
    }

    for (const raffle of activeRaffles) {
      scheduleRaffleConclusion(raffle, 'poll');
    }
  } catch (error) {
    console.error('⚠️ Error polling giveaways/raffles:', error);
  }
}, 60_000);

setInterval(async () => {
  if (!client.isReady() || !titleGiveawayRecoveryFinished) return;
  try {
    for (const giveaway of await getPendingTitleGiveaways()) {
      scheduleTitleGiveaway(client, giveaway);
    }
  } catch (err) {
    console.error('⚠️ Error polling title giveaways:', err);
  }
}, 60_000);



// ==========================
// HANDLE PREFIX-BASED COMMANDS
// ==========================
client.on('messageCreate', async (message) => {
  // Only process messages that start with the prefix.
  if (!message.content.startsWith(PREFIX)) return;
  if (!message.guild) return; // Only process guild messages.
  // Allowed roles filter check:
  if (!(await userHasAllowedRole(message.author, message.guild))) return;

  const [command, ...args] = message.content.slice(PREFIX.length).trim().split(/\s+/);
  const commandName = command.toLowerCase();

  try {
    const commandModule = commandModules[commandName];
    if (!commandModule) {
      return message.reply(`🚫 Unknown command: "${commandName}". Use \`${PREFIX}help\` for help.`);
    }
    // Execute the prefix command
    await commandModule.execute('prefix', message, args);
  } catch (error) {
    console.error('Error handling prefix command:', error);
    await message.reply('🚫 An error occurred while processing your command.');
  }
});

// ==========================
// HANDLE SLASH COMMANDS & AUTOCOMPLETE
// ==========================
client.on('interactionCreate', async (interaction) => {
  // First, handle autocomplete interactions
  if (interaction.isAutocomplete()) {
    const command = client.commands.get(interaction.commandName);
    if (command && typeof command.autocomplete === 'function') {
      try {
        await command.autocomplete(interaction);
      } catch (error) {
        console.error(`Error handling autocomplete for ${interaction.commandName}:`, error);
      }
    }
    return; // Exit after processing autocomplete
  }

  if (interaction.isModalSubmit()) {
    if (interaction.guild && !(await userHasAllowedRole(interaction.user, interaction.guild))) {
      return interaction.reply({ content: '🚫 You do not have permission to use this command.', ephemeral: true });
    }

    const modalCommandName = interaction.customId.split(':')[0];
    const command = client.commands.get(modalCommandName);

    if (command && typeof command.handleModalSubmit === 'function') {
      try {
        await command.handleModalSubmit(interaction);
      } catch (error) {
        console.error(`Error handling modal submit ${interaction.customId}:`, error);
        if (!interaction.replied && !interaction.deferred) {
          try {
            await interaction.reply({
              content: '🚫 There was an error handling that modal!',
              ephemeral: true
            });
          } catch (replyErr) {
            console.error('Failed to send modal error response:', replyErr);
          }
        }
      }
    }
    return;
  }

  // Then, handle slash commands
  if (!interaction.isCommand()) return;

  // Check for allowed roles in guild channels
  if (interaction.guild && !(await userHasAllowedRole(interaction.user, interaction.guild))) {
    return interaction.reply({ content: '🚫 You do not have permission to use this command.', ephemeral: true });
  }

  const command = client.commands.get(interaction.commandName);
  if (!command) {
    console.error(`No command matching ${interaction.commandName} was found.`);
    return interaction.reply({ content: '🚫 Command not found. Try /help.', ephemeral: true });
  }

  try {
    await command.execute(interaction);
  } catch (error) {
    console.error(`Error executing slash command ${interaction.commandName}:`, error);
    
    // Only try to respond if we haven't already
    if (!interaction.replied && !interaction.deferred) {
      try {
        await interaction.reply({ 
          content: '🚫 There was an error executing that command!', 
          ephemeral: true 
        });
      } catch (err) {
        console.error('Failed to send error response:', err);
      }
    }
  }
});


// ==========================
// 🎁 DAILY REWARDS SYSTEM SETUP
// ==========================
const userMessageCountsPath = path.join(__dirname, 'userMessageCounts.json');

// Load previous message counts from file
let userMessageCounts = new Map();
try {
  if (fs.existsSync(userMessageCountsPath)) {
    const rawData = fs.readFileSync(userMessageCountsPath);
    userMessageCounts = new Map(JSON.parse(rawData));
    console.debug('Loaded message counts from file.');
  }
} catch (error) {
  console.error("⚠️ Error loading message counts:", error);
}

// Load values from .env
const allowedChannels = process.env.MESSAGE_REWARD_CHANNELS
  ? process.env.MESSAGE_REWARD_CHANNELS.split(',').map(id => id.trim())
  : [];

const REACTION_REWARD_CHANNELS = new Set(resolveReactionRewardChannelIds());
const MESSAGE_REWARD_AMOUNT = parseInt(process.env.MESSAGE_REWARD_AMOUNT, 10) || 10;
const MESSAGE_REWARD_LIMIT = parseInt(process.env.MESSAGE_REWARD_LIMIT, 10) || 8;
const REACTION_REWARD_AMOUNT = parseInt(process.env.REACTION_REWARD_AMOUNT, 10) || 20;
const FIRST_MESSAGE_BONUS = parseInt(process.env.FIRST_MESSAGE_BONUS, 10) || 50;
const FIRST_MESSAGE_BONUS_CHANNEL = process.env.FIRST_MESSAGE_BONUS_CHANNEL || ""; // Default: all channels
const VOLT_BOMB_IMAGE_PATH = path.join(__dirname, 'website', 'public', 'VOLT_BOMB_Robot_Celebration.gif');
const VOLT_BOMB_ANNOUNCEMENT_TTL_MS = 3 * 60_000;
const voltBombConfig = resolveVoltBombConfig();
const voltBomb = createVoltBombService(sqliteDb, { config: voltBombConfig, databaseReady });
if (!voltBombConfig.enabled && voltBombConfig.reason !== 'not configured') {
  console.warn(`⚠️ Volt Bomb disabled: ${voltBombConfig.reason}.`);
}
if (voltBombConfig.enabled) {
  Promise.all([databaseReady, voltBomb.ready])
    .then(() => console.log(
      `💣 Volt Bomb armed for a random message between ${voltBombConfig.minMessages} and ${voltBombConfig.maxMessages}.`
    ))
    .catch((error) => console.error('Failed to initialize Volt Bomb:', error));
}

// Function to save message counts to file
function saveMessageCounts() {
  fs.writeFileSync(userMessageCountsPath, JSON.stringify([...userMessageCounts]), 'utf8');
}

// ==========================
// 🗓️ Helper: Get today's date in the rewards timezone.
// ==========================
function getESTDateString() {
  const { year, month, day } = getZonedParts(new Date(), 'America/New_York');
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

// ==========================
// ⏳ SCHEDULE MIDNIGHT EST RESET
// ==========================
function scheduleMidnightReset() {
  const now = new Date();
  const localNow = getZonedParts(now, 'America/New_York');
  const tomorrow = new Date(Date.UTC(localNow.year, localNow.month - 1, localNow.day + 1));
  const nextMidnight = zonedDateTimeToEpoch({
    year: tomorrow.getUTCFullYear(),
    month: tomorrow.getUTCMonth() + 1,
    day: tomorrow.getUTCDate(),
    hour: 0,
  }, 'America/New_York');
  const timeUntilMidnight = nextMidnight - now.getTime();

  console.debug(`Daily rewards reset scheduled in ${formatDuration(timeUntilMidnight)}.`);

  setTimeout(() => {
    userMessageCounts.clear();
    saveMessageCounts();
    console.log("🔄 Daily rewards counter reset at midnight EST!");
    scheduleMidnightReset(); // Schedule next reset
  }, timeUntilMidnight);
}

// Start the reset scheduler
scheduleMidnightReset();

// ==========================
// 📩 MESSAGE-BASED REWARDS + FIRST MESSAGE BONUS
// ==========================
client.on('messageCreate', async (message) => {
  if (!message.guild || message.author.bot) return;
  // Allowed roles filter check:
  if (!(await userHasAllowedRole(message.author, message.guild))) return;

  const userId = message.author.id;
  const today = getESTDateString();

  // Initialize or reset user data for a new day.
  let userData = userMessageCounts.get(userId);
  if (!userData || userData.date !== today) {
    userData = {
      date: today,
      count: 0,
      reacted: false,
      firstMessageBonusGiven: false,
    };
    userMessageCounts.set(userId, userData);
  }

  // Count every eligible message in the Volt Bomb channels, independent
  // of whether this user has reached their regular daily message reward limit.
  if (voltBombConfig.enabled && isVoltBombChannel(message.channel, voltBombConfig.categoryId, allowedChannels)) {
    try {
      const bombResult = await voltBomb.recordMessage({
        messageId: message.id,
        userId,
        channelId: message.channel.id,
        createdAt: Math.floor(message.createdTimestamp / 1000),
      });
      if (bombResult.awarded && !bombResult.duplicate) {
        console.log(
          `💥 Volt Bomb awarded ${bombResult.award.amount} to ${message.author.username} ` +
          `on message #${bombResult.award.target_messages} of sequence ${bombResult.award.sequence_number}.`
        );
        await message.reply({
          content: `💥 **VOLT BOMB!** <@${userId}> received **${bombResult.award.amount}${points.symbol}** ` +
            'for landing on the winning message! A new bomb is now armed.',
          files: fs.existsSync(VOLT_BOMB_IMAGE_PATH) ? [VOLT_BOMB_IMAGE_PATH] : [],
        }).then((announcement) => {
          setTimeout(() => {
            announcement.delete().catch((error) => console.error('Failed to delete Volt Bomb announcement:', error));
          }, VOLT_BOMB_ANNOUNCEMENT_TTL_MS).unref();
        }).catch((error) => console.error('Volt Bomb was awarded, but its announcement failed:', error));
      }
    } catch (error) {
      console.error('Failed to process Volt Bomb message:', error);
    }
  }

  // Determine if the current channel qualifies for a bonus.
  // If no bonus channel is set, allow bonus in any channel.
  const inBonusChannel = !FIRST_MESSAGE_BONUS_CHANNEL || message.channel.id === FIRST_MESSAGE_BONUS_CHANNEL;

  if (inBonusChannel) {
    await awardXP({
      userId,
      amount: progressionConfig.rewards.firstMessage,
      source: 'first_message',
      idempotencyKey: `first-message:${userId}:${today}`,
      activityAt: Math.floor(message.createdTimestamp / 1000),
      qualifiesActiveDay: true,
      referenceType: 'discord_message',
      referenceId: message.id,
      metadata: { channelId: message.channel.id },
    }).catch((error) => console.error('Failed to award first-message XP:', error));
  }

  if (allowedChannels.includes(message.channel.id)) {
    await awardCappedXP({
      userId,
      amount: progressionConfig.rewards.message,
      source: 'message',
      idempotencyKey: `message:${message.id}`,
      activityAt: Math.floor(message.createdTimestamp / 1000),
      qualifiesActiveDay: true,
      referenceType: 'discord_message',
      referenceId: message.id,
      metadata: { channelId: message.channel.id },
    }, progressionConfig.limits.messagesPerDay)
      .catch((error) => console.error('Failed to award message XP:', error));
  }

  // 🎁 Award first message bonus if not already given and if in a bonus-eligible channel.
  if (!userData.firstMessageBonusGiven && inBonusChannel) {
    userData.firstMessageBonusGiven = true;
    await updateWallet(userId, FIRST_MESSAGE_BONUS, { eventType: 'earned', source: 'first_message' });
    console.log(`🎁 First message bonus awarded to ${message.author.username} (+${FIRST_MESSAGE_BONUS}).`);
    saveMessageCounts();
  }

  // 💬 Regular message-based rewards (only in allowed channels).
  if (allowedChannels.includes(message.channel.id) && userData.count < MESSAGE_REWARD_LIMIT) {
    userData.count++;
    await updateWallet(userId, MESSAGE_REWARD_AMOUNT, { eventType: 'earned', source: 'message' });
    console.log(`⚡ Awarded ${MESSAGE_REWARD_AMOUNT} to ${message.author.username} for message #${userData.count} today.`);
    saveMessageCounts();
  }
});


// ==========================
// ⭐ REACTION-BASED REWARDS (Once Per 24 Hours Once Per Message)
// ==========================
client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot) return;
  if (!reaction.message.guild) return;
  if (!(await userHasAllowedRole(user, reaction.message.guild))) return;

  const channelId = reaction.message.channelId;
  const isUpdatesReaction = channelId === UPDATES_REWARD_CHANNEL_ID;
  if (!isUpdatesReaction && !REACTION_REWARD_CHANNELS.has(channelId)) return;

  const userId = user.id;
  // Use EST-based date here
  const today = getESTDateString();

  await awardXP({
    userId,
    amount: progressionConfig.rewards.reaction,
    source: 'reaction',
    idempotencyKey: `reaction:${userId}:${today}`,
    activityAt: Math.floor(Date.now() / 1000),
    qualifiesActiveDay: true,
    referenceType: 'discord_message',
    referenceId: reaction.message.id,
    metadata: { channelId, emoji: reaction.emoji.name },
  }).catch((error) => console.error('Failed to award reaction XP:', error));

  // Get or initialize user data
  if (!userMessageCounts.has(userId)) {
    userMessageCounts.set(userId, { date: today, count: 0, reacted: false, firstMessage: false });
  }

  const userData = userMessageCounts.get(userId);

  // Reset reaction reward eligibility if it's a new day (EST)
  if (userData.date !== today) {
    userData.date = today;
    userData.count = 0;
    userData.reacted = false;
    userData.reactedInUpdates = false;
    userData.firstMessageBonusGiven = false;
  }

  const rewardFlag = isUpdatesReaction ? 'reactedInUpdates' : 'reacted';
  if (userData[rewardFlag]) return;
  userData[rewardFlag] = true;

  const rewardAmount = isUpdatesReaction ? 8 : REACTION_REWARD_AMOUNT;
  try {
    await updateWallet(userId, rewardAmount, { eventType: 'earned', source: 'reaction', metadata: { channelId } });
  } catch (error) {
    if (userData.date === today) userData[rewardFlag] = false;
    saveMessageCounts();
    console.error('Failed to award reaction Volts:', error);
    return;
  }
  saveMessageCounts();
  console.log(`🌟 Given ${rewardAmount} to ${user.username} for reacting in a reward channel.`);
});

// ==========================
// 🎟️ RAFFLES
// ==========================

const {
  addShopItem,
  getRaffleParticipants,
  addRaffleEntry,
  removeRaffleEntry,
  clearRaffleEntries
} = require('./db');

client.on('messageReactionAdd', async (reaction, user) => {
  if (user.bot || reaction.emoji.name !== '🎟️') return;
  if (reaction.message.guild && !(await userHasAllowedRole(user, reaction.message.guild))) return;

  try {
    if (reaction.partial) await reaction.fetch();
    const raffle = await getRaffleParticipants(reaction.message.id);
    if (!raffle) return;

    await addRaffleEntry(raffle.id, user.id);
    console.log(`📌 User ${user.id} entered raffle ${raffle.id}`);
  } catch (err) {
    console.error('⚠️ Error recording raffle entry:', err);
  }
});

client.on('messageReactionRemove', async (reaction, user) => {
  if (user.bot || reaction.emoji.name !== '🎟️') return;
  if (reaction.message.guild && !(await userHasAllowedRole(user, reaction.message.guild))) return;

  try {
    if (reaction.partial) await reaction.fetch();
    const raffle = await getRaffleParticipants(reaction.message.id);
    if (!raffle) return;

    await removeRaffleEntry(raffle.id, user.id);
    console.log(`📌 User ${user.id} left raffle ${raffle.id}`);
  } catch (err) {
    console.error('⚠️ Error removing raffle entry:', err);
  }
});

// ==========================
// 🎧 VOICE PRESENCE REWARDS (DAO Call)
// ==========================

const voiceRewardConfig = {
  day: Number.parseInt(process.env.VOICE_REWARD_DAY, 10),
  hour: Number.parseInt(process.env.VOICE_REWARD_HOUR, 10),
  durationMinutes: Number.parseInt(process.env.VOICE_REWARD_DURATION, 10),
  requiredMinutes: Number.parseInt(process.env.VOICE_REWARD_MINUTES_REQUIRED, 10),
  rewardAmount: Number.parseInt(process.env.VOICE_REWARD_AMOUNT, 10),
  timeZone: process.env.VOICE_REWARD_TIME_ZONE?.trim() || 'America/New_York',
};
let isVoiceRewardTimeZoneValid = true;
try {
  new Intl.DateTimeFormat('en-US', { timeZone: voiceRewardConfig.timeZone }).format();
} catch {
  isVoiceRewardTimeZoneValid = false;
}
const isVoiceRewardConfigured =
  Boolean(process.env.VOICE_REWARD_CHANNEL_ID) &&
  isVoiceRewardTimeZoneValid &&
  Number.isInteger(voiceRewardConfig.day) && voiceRewardConfig.day >= 0 && voiceRewardConfig.day <= 6 &&
  Number.isInteger(voiceRewardConfig.hour) && voiceRewardConfig.hour >= 0 && voiceRewardConfig.hour <= 23 &&
  Number.isInteger(voiceRewardConfig.durationMinutes) && voiceRewardConfig.durationMinutes > 0 &&
  Number.isInteger(voiceRewardConfig.requiredMinutes) && voiceRewardConfig.requiredMinutes > 0 &&
  Number.isFinite(voiceRewardConfig.rewardAmount) && voiceRewardConfig.rewardAmount > 0;
let lastLoggedVoiceWindow = null;
let voiceRewardTickRunning = false;

function getWindowBounds(now = new Date()) {
  return getVoiceRewardWindow(now, voiceRewardConfig);
}

async function recordVoicePresence(userId, present, observedAtMs = Date.now()) {
  if (!isVoiceRewardConfigured) return;
  const { windowStart, windowEnd, inWindow } = getWindowBounds(new Date(observedAtMs));
  if (present && !inWindow) return;

  await setDaoCallPresence({
    userID: userId,
    meetingStartedAt: Math.floor(windowStart / 1000),
    observedAt: Math.floor(observedAtMs / 1000),
    windowEndsAt: Math.floor(windowEnd / 1000),
    present,
  });
}

client.on('voiceStateUpdate', async (oldState, newState) => {
  const userId = newState.member?.user?.id || oldState.member?.user?.id;
  const user = newState.member?.user || oldState.member?.user;
  if (!userId || user?.bot || !isVoiceRewardConfigured) return;

  const joinedChannelId = newState.channelId;
  const leftChannelId = oldState.channelId;
  const targetChannelId = process.env.VOICE_REWARD_CHANNEL_ID;

  const joinedTarget = joinedChannelId === targetChannelId && leftChannelId !== targetChannelId;
  const leftTarget = leftChannelId === targetChannelId && joinedChannelId !== targetChannelId;

  try {
    if (leftTarget) await recordVoicePresence(userId, false);
    if (joinedTarget) {
      await recordVoicePresence(userId, true);
      if (getWindowBounds().inWindow) {
        console.log(`🎙️ ${user?.tag || userId} joined the voice reward channel.`);
      }
    }
  } catch (error) {
    console.error(`❌ Failed to persist voice attendance for ${userId}:`, error);
  }
});

async function syncAndRewardVoiceAttendance() {
  if (!client.isReady() || !isVoiceRewardConfigured || voiceRewardTickRunning) return;
  voiceRewardTickRunning = true;

  try {
    const now = new Date();
    const { inWindow, windowStart, windowEnd } = getWindowBounds(now);
    const meetingStartedAt = Math.floor(windowStart / 1000);
    const windowEndsAt = Math.floor(windowEnd / 1000);
    const observedAt = Math.floor(now.getTime() / 1000);
    const shouldReconcile = inWindow || now.getTime() <= windowEnd + 5 * 60_000;

    if (inWindow && lastLoggedVoiceWindow !== meetingStartedAt) {
      console.log(`🕒 DAO call reward window started (${voiceRewardConfig.timeZone}; ${voiceRewardConfig.requiredMinutes} min required).`);
      lastLoggedVoiceWindow = meetingStartedAt;
    }

    if (shouldReconcile) {
      const channel = client.channels.cache.get(process.env.VOICE_REWARD_CHANNEL_ID)
        || await client.channels.fetch(process.env.VOICE_REWARD_CHANNEL_ID);
      if (!channel?.isVoiceBased?.()) {
        throw new Error('VOICE_REWARD_CHANNEL_ID does not resolve to a voice channel.');
      }
      const liveUserIds = new Set(
        [...channel.members.values()]
          .filter((member) => !member.user?.bot)
          .map((member) => member.id)
      );
      const existingProgress = await getDaoCallProgress(meetingStartedAt, observedAt, windowEndsAt);

      for (const row of existingProgress) {
        if (!row.joinedAt || liveUserIds.has(row.userID)) continue;
        // If an event was missed (or the bot restarted), only count through the
        // last confirmed heartbeat instead of guessing that the user stayed.
        await setDaoCallPresence({
          userID: row.userID,
          meetingStartedAt,
          observedAt: row.lastSeenAt || observedAt,
          windowEndsAt,
          present: false,
        });
      }

      for (const userId of liveUserIds) {
        await setDaoCallPresence({
          userID: userId,
          meetingStartedAt,
          observedAt: inWindow ? observedAt : windowEndsAt,
          windowEndsAt,
          present: inWindow,
        });
      }
    }

    const progressRows = await getDaoCallProgress(meetingStartedAt, observedAt, windowEndsAt);
    const rewardedAt = Math.min(observedAt, windowEndsAt);
    for (const row of progressRows) {
      const totalMinutes = Math.floor(Number(row.attendedSeconds || 0) / 60);
      if (totalMinutes >= voiceRewardConfig.requiredMinutes) {
        const result = await awardDaoCallAttendance({
          userID: row.userID,
          meetingStartedAt,
          rewardedAt,
          minutesAttended: totalMinutes,
          rewardAmount: voiceRewardConfig.rewardAmount,
        });
        if (result.awarded) {
          const user = client.users.cache.get(row.userID);
          console.log(`🏆 ${user?.tag || row.userID} awarded ${voiceRewardConfig.rewardAmount} Volts for DAO call attendance (${totalMinutes} min).`);
        }
      }
    }
  } catch (error) {
    console.error('❌ Voice reward attendance sync failed:', error);
  } finally {
    voiceRewardTickRunning = false;
  }
}

if (!isVoiceRewardConfigured) {
  console.warn('⚠️ Voice rewards are disabled because their configuration is incomplete or invalid.');
}
client.once('clientReady', syncAndRewardVoiceAttendance);
setInterval(syncAndRewardVoiceAttendance, 15_000);


// ==========================
// 🎲 TRIVIA BOT
// ==========================
const triviaQuestions = require('./questions.json');
const MS_IN_24_HOURS = 86400000;
const MS_IN_HOUR = 60 * 60 * 1000;
const MS_IN_MINUTE = 60 * 1000;
const TRIVIA_TRANSMISSION_GIF_PATH = path.join(
  __dirname,
  'website',
  'public',
  'Cyberpunk_Robot_Incoming_Transmission.gif'
);
const configuredTriviaTimeoutHours = process.env.TRIVIA_TIMEOUT_HOURS?.trim() ?? '';
const parsedTriviaTimeoutHours = Number(configuredTriviaTimeoutHours || 0);
const isTriviaTimeoutValid = Number.isFinite(parsedTriviaTimeoutHours) && parsedTriviaTimeoutHours >= 0;
const triviaTimeoutHours = isTriviaTimeoutValid
  ? parsedTriviaTimeoutHours
  : 0;
const triviaTimeoutMs = triviaTimeoutHours * MS_IN_HOUR;
const triviaAskedToday = new Set();
const triviaUserTimeouts = new Map();
let triviaCountToday = 0;
let activeCollector = null;
let triviaInProgress = false;
let triviaQueued = false;
let scheduledTriviaTimer = null;
let queuedTransmissionMessage = null;
let activeTriviaCleanupMessages = [];
let triviaDayGeneration = 0;

if (!isTriviaTimeoutValid) {
  console.warn('⚠️ TRIVIA_TIMEOUT_HOURS must be zero or a positive number; trivia user timeout is disabled.');
}

/**
 * Check whether a user is still waiting before they can answer trivia again.
 */
function isTriviaUserTimedOut(userId) {
  if (triviaTimeoutMs === 0) return false;

  const timeoutEndsAt = triviaUserTimeouts.get(userId);
  if (!timeoutEndsAt) return false;

  if (Date.now() >= timeoutEndsAt) {
    triviaUserTimeouts.delete(userId);
    return false;
  }

  return true;
}

/**
 * Get ms until next midnight EST
 */
function getMsUntilMidnightEST() {
  const now = new Date();
  const midnightEST = new Date(now.toISOString().split('T')[0] + 'T05:00:00.000Z');
  let msUntilMidnight = midnightEST.getTime() - now.getTime();
  if (msUntilMidnight <= 0) msUntilMidnight += MS_IN_24_HOURS;
  return msUntilMidnight;
}

/**
 * Get a random unused trivia question
 */
function getRandomTrivia() {
  const unused = triviaQuestions.filter(q => !triviaAskedToday.has(q.question));
  if (unused.length === 0) return null;
  return unused[Math.floor(Math.random() * unused.length)];
}

/**
 * Read the random scheduling window from the environment.
 */
function getTriviaDelayRange() {
  const rawMin = process.env.TRIVIA_MIN_DELAY_MINUTES?.trim() ?? '';
  const rawMax = process.env.TRIVIA_MAX_DELAY_MINUTES?.trim() ?? '';
  const configuredMin = Number(rawMin);
  const configuredMax = Number(rawMax);
  const isMinValid = rawMin !== '' && Number.isFinite(configuredMin) && configuredMin >= 0;
  const minMinutes = isMinValid ? configuredMin : 5;
  const isMaxValid = rawMax !== '' && Number.isFinite(configuredMax) && configuredMax >= minMinutes;
  const maxMinutes = isMaxValid
    ? configuredMax
    : Math.max(minMinutes, 15);

  if (!isMinValid) {
    console.warn('⚠️ TRIVIA_MIN_DELAY_MINUTES must be zero or a positive number; using 5 minutes.');
  }
  if (!isMaxValid) {
    console.warn('⚠️ TRIVIA_MAX_DELAY_MINUTES must be at least TRIVIA_MIN_DELAY_MINUTES; using the fallback range.');
  }

  return {
    minMs: minMinutes * MS_IN_MINUTE,
    maxMs: maxMinutes * MS_IN_MINUTE,
  };
}

function getRandomDelay(minMs, maxMs) {
  return Math.floor(minMs + Math.random() * (maxMs - minMs + 1));
}

function wait(milliseconds) {
  return new Promise(resolve => setTimeout(resolve, milliseconds));
}

async function deleteTriviaSetupMessages(messages) {
  const uniqueMessages = [...new Map(
    messages.filter(Boolean).map(message => [message.id, message])
  ).values()];

  await Promise.allSettled(uniqueMessages.map(async message => {
    if (message.deletable === false) return;
    await message.delete();
  }));
}

async function sendTriviaTransmission(channel, rewardAmount) {
  const attachmentName = path.basename(TRIVIA_TRANSMISSION_GIF_PATH);
  return channel.send({
    embeds: [{
      color: 0x00e5ff,
      title: '📡 Incoming Transmission',
      description: 'Trivia question from Solaria Prime inbound.',
      fields: [{
        name: 'How to play',
        value: 'After the countdown, use Discord’s **Reply** on the trivia question to submit your answer. ' +
          `Only your first reply counts. The first correct reply wins **${rewardAmount} Volts**.`,
      }],
      image: { url: `attachment://${attachmentName}` },
    }],
    files: [{ attachment: TRIVIA_TRANSMISSION_GIF_PATH, name: attachmentName }],
  });
}

/**
 * Pace incoming transmissions across the remaining daily question slots.
 */
function scheduleNextTriviaQuestion() {
  const maxPerDay = parseInt(process.env.TRIVIA_QUESTIONS_PER_DAY, 10) || 3;

  if (triviaInProgress || triviaQueued) {
    console.log('⏳ Trivia already in progress or queued; not scheduling another.');
    return;
  }

  if (triviaCountToday >= maxPerDay) {
    console.log(`✅ Daily trivia limit reached (${maxPerDay}).`);
    return;
  }

  const { minMs, maxMs } = getTriviaDelayRange();
  const questionDelay = getRandomDelay(minMs, maxMs);
  const timeUntilReset = getMsUntilMidnightEST();
  const latestTransmissionDelay = timeUntilReset - questionDelay - 3_000;
  if (latestTransmissionDelay < MS_IN_MINUTE) return;

  const remainingQuestions = maxPerDay - triviaCountToday;
  const averageGap = timeUntilReset / remainingQuestions;
  const maxDelay = Math.min(latestTransmissionDelay, Math.max(MS_IN_MINUTE, Math.floor(averageGap * 1.5)));
  const minDelay = Math.min(maxDelay, Math.max(MS_IN_MINUTE, Math.floor(averageGap * 0.5)));
  const transmissionDelay = getRandomDelay(minDelay, maxDelay);
  const dayGeneration = triviaDayGeneration;

  triviaQueued = true;
  console.log(`⏳ Next trivia transmission scheduled in ${formatDuration(transmissionDelay)}.`);
  scheduledTriviaTimer = setTimeout(() => {
    scheduledTriviaTimer = null;
    void postQueuedTriviaTransmission(questionDelay, dayGeneration);
  }, transmissionDelay);
}

async function postQueuedTriviaTransmission(questionDelay, dayGeneration) {
  try {
    const channel = await client.channels.fetch(process.env.TRIVIA_CHANNEL_ID);
    if (dayGeneration !== triviaDayGeneration) return;
    if (!channel || typeof channel.send !== 'function') {
      throw new Error('Trivia channel was not found or is not text-based.');
    }

    const rewardAmount = parseInt(process.env.TRIVIA_REWARD_AMOUNT, 10) || 50;
    const transmissionMessage = await sendTriviaTransmission(channel, rewardAmount);
    if (dayGeneration !== triviaDayGeneration) {
      await deleteTriviaSetupMessages([transmissionMessage]);
      return;
    }
    queuedTransmissionMessage = transmissionMessage;
    console.log(`📡 Trivia #${triviaCountToday + 1} queued; arriving in ${formatDuration(questionDelay)}.`);

    scheduledTriviaTimer = setTimeout(() => {
      scheduledTriviaTimer = null;
      triviaQueued = false;
      queuedTransmissionMessage = null;
      void askTriviaQuestion(channel, transmissionMessage, rewardAmount);
    }, questionDelay);
  } catch (error) {
    if (dayGeneration === triviaDayGeneration) triviaQueued = false;
    console.error('⚠️ Unable to queue the next trivia question:', error);
  }
}

/**
 * Ask a trivia question and wait for an answer
 */
async function askTriviaQuestion(channel, transmissionMessage, rewardAmount) {
  if (!channel) {
    triviaInProgress = false;
    return console.error("⚠️ Trivia channel not found.");
  }

  const trivia = getRandomTrivia();
  if (!trivia) {
    triviaInProgress = false;
    await deleteTriviaSetupMessages([transmissionMessage]);
    return console.warn("⚠️ No unused trivia questions left today.");
  }

  triviaInProgress = true;
  triviaAskedToday.add(trivia.question);
  triviaCountToday++;

  // Just in case something weird left a collector behind
  if (activeCollector) {
    activeCollector.stop('force-stop');
    activeCollector = null;
  }

  const setupMessages = [transmissionMessage];
  activeTriviaCleanupMessages = setupMessages;
  for (const count of [3, 2, 1]) {
    const countdownMessage = await channel.send(`**${count}...**`);
    setupMessages.push(countdownMessage);
    await wait(1000);
  }

  const questionMessage = await channel.send(`🎲 **${trivia.question}**`);
  void trackAnalyticsEvent({
    eventType: 'trivia_question_asked',
    source: 'trivia',
    uniqueKey: `trivia-question:${questionMessage.id}`,
    createdAt: Math.floor(questionMessage.createdTimestamp / 1000),
  });
  console.log(`🧠 Trivia #${triviaCountToday} asked: ${trivia.question}`);

  const usersWhoReplied = new Set();
  let winnerClaimed = false;

  const collector = channel.createMessageCollector({
    filter: msg => msg.type === MessageType.Reply &&
      msg.reference?.messageId === questionMessage.id &&
      !msg.author.bot && !isTriviaUserTimedOut(msg.author.id),
    // You might want something like 10–15 minutes here instead of 24h:
    // time: 15 * 60 * 1000,
    time: MS_IN_24_HOURS,
  });

  activeCollector = collector;

  collector.on('collect', async msg => {
    if (winnerClaimed || usersWhoReplied.has(msg.author.id)) return;
    usersWhoReplied.add(msg.author.id);

    const userAnswer = msg.content.toLowerCase().trim();
    const acceptedAnswers = trivia.answers || [trivia.answer];
    const isCorrect = acceptedAnswers.some(ans => userAnswer.includes(ans.toLowerCase()));

    if (isCorrect) {
      winnerClaimed = true;
      if (triviaTimeoutMs > 0) {
        triviaUserTimeouts.set(msg.author.id, Date.now() + triviaTimeoutMs);
      }
      collector.stop('answered');
      await deleteTriviaSetupMessages(setupMessages);
      if (activeTriviaCleanupMessages === setupMessages) activeTriviaCleanupMessages = [];
      try {
        await updateWallet(msg.author.id, rewardAmount, {
          eventType: 'earned',
          source: 'trivia',
          uniqueKey: `trivia:${questionMessage.id}:${msg.author.id}`,
          createdAt: Math.floor(msg.createdTimestamp / 1000),
        });
        await channel.send(`✅ Correct! ${msg.author} wins ${rewardAmount} Volts!`);
        console.log(`🏆 ${msg.author.tag} won trivia #${triviaCountToday} (+${rewardAmount} Volts)`);
      } catch (error) {
        console.error(`❌ Failed to finish trivia reward for ${msg.author.tag}:`, error);
      } finally {
        void scheduleNextTriviaQuestion();
      }
    }
  });

  collector.on('end', (_, reason) => {
    activeCollector = null;
    triviaInProgress = false;

    if (reason === 'answered') {
      console.log(`🎉 Trivia #${triviaCountToday} answered correctly.`);
      return;
    } else if (reason === 'reset') {
      console.log("🔁 Trivia collector stopped due to daily reset.");
      // Reset handler will schedule the next day's questions
      return;
    } else {
      console.log(`❌ Trivia collector ended with reason: ${reason}`);
    }

    // Only *now* do we consider the next question.
    void scheduleNextTriviaQuestion();
  });
}

/**
 * Resets counters and schedules the next day's trivia + next reset
 */
function scheduleTriviaReset() {
  const delay = getMsUntilMidnightEST();

  setTimeout(() => {
    triviaDayGeneration++;
    triviaAskedToday.clear();
    triviaCountToday = 0;

    if (activeCollector) {
      activeCollector.stop('reset');
      activeCollector = null;
    }

    if (scheduledTriviaTimer) {
      clearTimeout(scheduledTriviaTimer);
      scheduledTriviaTimer = null;
    }

    const staleSetupMessages = [queuedTransmissionMessage, ...activeTriviaCleanupMessages];
    queuedTransmissionMessage = null;
    activeTriviaCleanupMessages = [];
    void deleteTriviaSetupMessages(staleSetupMessages);

    triviaInProgress = false;
    triviaQueued = false;

    console.log("🔄 Trivia reset for new day.");

    // Kick off the new day's chain of questions
    void scheduleNextTriviaQuestion();

    // Schedule the next midnight reset
    scheduleTriviaReset();
  }, delay);
}

// 🟢 Start the trivia schedule once Discord is ready.
client.once('clientReady', () => {
  void scheduleNextTriviaQuestion();
  scheduleTriviaReset();
});

// ==========================
// 🚫 BANLIST – IGNORE ALL EVENTS FROM BANNED USERS
// ==========================
const BANLIST = new Set(
  (process.env.BANLIST || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean)
);

const _origEmit = client.emit;
client.emit = function(event, ...args) {
  let userId;

  // map the event to the Discord user ID involved
  switch (event) {
    case 'messageCreate':
      userId = args[0]?.author?.id;
      break;
    case 'messageReactionAdd':
    case 'messageReactionRemove':
      userId = args[1]?.id;
      break;
    case 'interactionCreate':
      userId = args[0]?.user?.id;
      break;
    case 'voiceStateUpdate':
      userId = args[1]?.member?.user?.id;
      break;
  }

  // if it’s a bot or a banned user, drop the event entirely
  if (userId && BANLIST.has(userId)) {
    console.log(`🚫 Ignored ${event} from banned user ${userId}`);
    return false;
  }

  // otherwise carry on as normal
  return _origEmit.call(this, event, ...args);
};

// ==========================
// EXPORT THE CLIENT
// ==========================
module.exports = { client };

// Finally, log in the bot with your token from .env
client.login(process.env.TOKEN);
