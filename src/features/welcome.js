const { AttachmentBuilder } = require('discord.js');
const db = require('../db');
const look = require('../look');
const cards = require('../cards');
const { embed, send, addRole, COLORS } = require('../util');

const DEFAULT_TEXT = 'Hej {user}, välkommen till **{server}**! Vi är glada att ha dig här.';

function render(text, member) {
  return String(text || DEFAULT_TEXT)
    .replace(/\\n/g, '\n')
    // funktioner i stället för text: ett namn med t.ex. "$&" ska visas som det är
    .replace(/\{user\}/gi, () => `${member}`)
    .replace(/\{namn\}/gi, () => member.displayName)
    .replace(/\{server\}/gi, () => member.guild.name)
    .replace(/\{antal\}/gi, () => String(member.guild.memberCount));
}

// Bildkortet är på som standard – kan stängas av i /inställningar › Välkomst
async function buildWelcome(member, cfg = {}) {
  const e = embed(member.guild, COLORS.ice)
    .setTitle(`Välkommen till ${member.guild.name}!`)
    .setDescription(render(cfg.text, member))
    .setFooter({ text: `Du är medlem nummer ${member.guild.memberCount}`, iconURL: member.guild.iconURL() ?? undefined });
  const payload = { content: `${member}`, embeds: [e], allowedMentions: { users: [member.id] } };
  if (cfg.image === false) {
    e.setThumbnail(member.user.displayAvatarURL({ size: 256 }));
    return payload;
  }
  try {
    const avatar = await cards.loadAvatar(cards.avatarUrl(member.user));
    const png = await cards.welcomeCard({
      logo: await look.cardLogo(member.guild),
      name: cards.memberName(member, 'Ny medlem'), avatar, server: member.guild.name, count: member.guild.memberCount,
    });
    e.setImage('attachment://valkommen.png');
    payload.files = [new AttachmentBuilder(png, { name: 'valkommen.png' })];
  } catch (err) {
    console.warn('Kunde inte rita välkomstbild:', err.message);
    e.setThumbnail(member.user.displayAvatarURL({ size: 256 }));
  }
  return payload;
}

async function onMemberJoin(member) {
  const g = db.guild(member.guild.id);
  const cfg = g.config.welcome;
  if (!cfg || cfg.disabled || member.user.bot) return;
  if (cfg.role) await addRole(member, cfg.role, 'Välkomstroll');
  if (cfg.channel) await send(member.guild, cfg.channel, await buildWelcome(member, cfg));
}

module.exports = { onMemberJoin, buildWelcome, DEFAULT_TEXT };
