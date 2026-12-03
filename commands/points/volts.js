const { SlashCommandBuilder } = require('@discordjs/builders');
const { formatCurrency } = require('../../points');
const db = require('../../db');

module.exports = {
  // Slash command registration
  data: new SlashCommandBuilder()
    .setName('volts')
    .setDescription('Check your or another Solarian\'s Volts.')
    .addUserOption(option =>
      option.setName('solarian')
        .setDescription('The @user to check the Volts of')
        .setRequired(false)),

  // Slash command execution
  async execute(interactionOrMode, message, args) {
    if (interactionOrMode === 'prefix') {
      const targetUser = message.mentions.users.first() || message.author;
      return handleBalanceCommand(message, false, targetUser, args);
    }
    await handleBalanceCommand(interactionOrMode, true);
  },

  // Prefix command execution
  async executePrefix(message, args) {
    const targetUser = message.mentions.users.first() || message.author;
    await handleBalanceCommand(message, false, targetUser);
  },
};

// Shared command handler for both slash and prefix commands
async function handleBalanceCommand(ctx, isSlash, targetUser = null) {
  try {
    let user;

    // Resolve the user based on the command type
    if (isSlash) {
      user = ctx.options?.getUser('solarian') || ctx.user; // Slash command: options user or interaction user
    } else {
      user = targetUser; // Prefix command: resolved user from mentions or author
    }

    if (!user) {
      throw new Error('Unable to determine Solarian.');
    }

    // Fetch balances from the database
    const [{ wallet, bank }, progression] = await Promise.all([
      db.getBalances(user.id),
      db.getMemberProgression(user.id),
    ]);

    // Format the response
    const response =
      `**${user.username}'s Battery levels**\n` +
      `Solarian: ${formatCurrency(wallet)}\n` +
      `Battery bank: ${formatCurrency(bank)}\n` +
      `Total: ${formatCurrency(wallet + bank)}\n` +
      `Level ${progression.level} · ${progression.title} · ${progression.lifetimeXP.toLocaleString()} XP ` +
      `(${progression.xpRemaining.toLocaleString()} to next level)`;

    // Send the response
    if (isSlash) {
      await ctx.reply(response);
    } else {
      await ctx.channel.send(response);
    }
  } catch (error) {
    console.error('Error in volts command:', error);

    const errorMsg = '🚫 Failed to retrieve Volts.';
    if (isSlash) {
      if (ctx.replied || ctx.deferred) {
        await ctx.followUp({ content: errorMsg, ephemeral: true });
      } else {
        await ctx.reply({ content: errorMsg, ephemeral: true });
      }
    } else {
      await ctx.channel.send(errorMsg).catch(console.error);
    }
  }
}
