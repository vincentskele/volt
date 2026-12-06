const { SlashCommandBuilder } = require('@discordjs/builders');
const { EmbedBuilder } = require('discord.js');
const db = require('../../db');
const { points, formatCurrency } = require('../../points');

module.exports = {
  data: new SlashCommandBuilder()
    .setName('shop')
    .setDescription('View items available in the shop.'),

  async execute(interaction) {
    try {
      const items = await db.getShopItems();

      if (!items.length) {
        return interaction.reply({ content: '🚫 The shop is empty.', ephemeral: true });
      }

      // Sort items from most expensive to least expensive
      items.sort((a, b) => b.price - a.price);

      const embed = new EmbedBuilder()
        .setTitle(`🛍️ ${points.name.charAt(0).toUpperCase() + points.name.slice(1)} Shop`)
        .setColor(0xFFD700)
        .setTimestamp();

      items.forEach(item => {
        const priceLabel = item.price_item_name
          ? `${item.price} × ${item.price_item_name}`
          : formatCurrency(item.price);
        embed.addFields({
          name: `• ${item.name} — ${priceLabel}`,
          value: `*${item.description}*\n**Quantity Available:** ${item.quantity}`,
          inline: false,
        });
      });

      return interaction.reply({ embeds: [embed] });
    } catch (err) {
      console.error('View Shop Error:', err);
      return interaction.reply({ content: `🚫 Error retrieving shop: ${err.message || err}`, ephemeral: true });
    }
  },
};
