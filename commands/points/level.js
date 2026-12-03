const { SlashCommandBuilder } = require('@discordjs/builders');
const { EmbedBuilder } = require('discord.js');
const db = require('../../db');

function progressBar(percent) {
  const filled = Math.max(0, Math.min(10, Math.round(Number(percent) / 10)));
  return `${'█'.repeat(filled)}${'░'.repeat(10 - filled)}`;
}

async function sendLevel(ctx, target, isSlash) {
  try {
    const stats = await db.getMemberProgression(target.id);
    const embed = new EmbedBuilder()
      .setTitle(`☀️ ${target.username} — Level ${stats.level}`)
      .setColor(0xffcc00)
      .setDescription(`**${stats.title}**\n${progressBar(stats.progressPercent)} ${stats.progressPercent}%`)
      .addFields(
        { name: 'Lifetime XP', value: stats.lifetimeXP.toLocaleString(), inline: true },
        { name: 'Next level', value: `${stats.xpRemaining.toLocaleString()} XP`, inline: true },
        { name: 'Weekly consistency', value: `${stats.activity.weekActiveDays}/${stats.activity.weeklyGoal} active days`, inline: true },
      );
    if (stats.nextMilestone) {
      embed.setFooter({ text: `Next milestone: ${stats.nextMilestone.title} at level ${stats.nextMilestone.level}` });
    }
    return isSlash ? ctx.reply({ embeds: [embed] }) : ctx.channel.send({ embeds: [embed] });
  } catch (error) {
    console.error('Level command failed:', error);
    const content = '🚫 Failed to retrieve progression.';
    return isSlash ? ctx.reply({ content, ephemeral: true }) : ctx.channel.send(content);
  }
}

module.exports = {
  data: new SlashCommandBuilder()
    .setName('level')
    .setDescription('View your or another Solarian\'s level and XP.')
    .addUserOption((option) => option
      .setName('solarian')
      .setDescription('The member whose progression you want to view')
      .setRequired(false)),

  async execute(interactionOrMode, message) {
    if (interactionOrMode === 'prefix') {
      return sendLevel(message, message.mentions.users.first() || message.author, false);
    }
    const target = interactionOrMode.options.getUser('solarian') || interactionOrMode.user;
    return sendLevel(interactionOrMode, target, true);
  },
};
