const { AttachmentBuilder } = require('discord.js');
const db = require('../db');
const look = require('../look');
const cards = require('../cards');
const {
  embed, send, addRole, queueRole, setRole, roleProblem, givesLead, fetchAllMembers, fit, inOrder, inParallel, COLORS,
} = require('../util');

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

// Är startrollen en ledningsroll? Valet kan vara gammalt, eller så har rollen fått fler behörigheter efteråt.
// Boten ger den inte, och säger till i loggen (en gång per roll) vilka som redan har den.
const checkStartRole = (guild) => inOrder(`startroll:${guild.id}`, () => doCheckStartRole(guild)); // två samtidigt ska inte ge två meddelanden
async function doCheckStartRole(guild) {
  const g = db.guild(guild.id);
  const id = g.config.welcome?.disabled ? null : g.config.welcome?.role;
  if (!id || !guild.roles.cache.has(id) || !givesLead(guild, g, id)) {
    if (g.startRoleWarned) { delete g.startRoleWarned; db.save(); }
    return;
  }
  if (g.startRoleWarned === id) return;
  const role = guild.roles.cache.get(id);
  console.warn(`[${guild.name}] Startrollen @${role.name} ger ledningens rättigheter. Boten ger den inte till nya medlemmar.`);
  await fetchAllMembers(guild);
  const have = [...role.members.values()].filter((m) => !m.user.bot).sort((a, b) => (b.joinedTimestamp || 0) - (a.joinedTimestamp || 0));
  const sent = await send(guild, g.config.duty?.logChannel ?? g.config.inactivity?.logChannel, {
    embeds: [embed(guild, COLORS.red)
      .setTitle('⚠️ Startrollen är en ledningsroll')
      .setDescription(`Nya medlemmar har kunnat få ${role} när de gick med, och den ger ledningens rättigheter. Boten ger den inte längre.\n\n**Gör så här**\n1. Välj en annan startroll i \`/inställningar\` › 👋 Välkomst.\n2. Ta bort ${role} från dem nedan som inte är ledning.`)
      .addFields({ name: `Har rollen nu (${have.length})`, value: fit(have.map((m) => `${m} · gick med <t:${Math.floor((m.joinedTimestamp || 0) / 1000)}:d>`)) })],
    allowedMentions: { parse: [] },
  });
  if (sent) { g.startRoleWarned = id; db.save(); }
}

// Gick någon med medan boten var borta? Då får hen startrollen nu – om hen inte har fått någon annan roll under tiden.
async function giveMissed(guild, since) {
  const g = db.guild(guild.id);
  const w = g.config.welcome;
  if (!since || !w?.role || w.disabled || roleProblem(guild, w.role) || !(await fetchAllMembers(guild))) return;
  const from = since - 120000; // hostens klocka kan gå lite fel mot Discords
  const list = [...guild.members.cache.values()].filter((m) => !m.user.bot && m.joinedTimestamp > from && !m.roles.cache.some((r) => r.id !== guild.id));
  await inParallel(list, 2, (m) => setRole(guild, g, m.id, w.role, true, 'start', 'Gick med medan boten var borta'));
  if (list.length) console.log(`[${guild.name}] ${list.length} som gick med medan boten var borta har fått startrollen.`);
}

async function onMemberJoin(member) {
  const g = db.guild(member.guild.id);
  const cfg = g.config.welcome;
  if (!cfg || cfg.disabled || member.user.bot) return;
  if (cfg.role && !(await addRole(member, cfg.role, 'Välkomstroll'))) {
    if (!roleProblem(member.guild, cfg.role)) queueRole(g, member.id, cfg.role, true, 'start'); // Discord strulade – försök igen om en minut
    else checkStartRole(member.guild).catch((err) => console.warn('Startrollen:', err.message));
  }
  if (cfg.channel) await send(member.guild, cfg.channel, await buildWelcome(member, cfg));
}

module.exports = { onMemberJoin, giveMissed, checkStartRole, buildWelcome, DEFAULT_TEXT };
