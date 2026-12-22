// Vilka som är ledning: roller och enskilda personer, valda under 👑 Välj ledning.
// Den som är ledning får också se loggarna och granskningskanalen. Boten kommer ihåg vad den själv har gett,
// så att bara det tas bort när någon inte är ledning längre – det du ställt in själv rörs aldrig.
const { PermissionFlagsBits: P, OverwriteType } = require('discord.js');
const db = require('../db');
const {
  COLORS, managerRoles, managerUsers, isManager, roleClash, fetchMember, inOrder, inParallel,
} = require('../util');

const SEE = P.ViewChannel | P.ReadMessageHistory;
const leadChannels = (c) => [...new Set([c.duty?.logChannel, c.inactivity?.logChannel, c.inactivity?.reviewChannel].filter(Boolean))];

// Ger dem i add tillgång till ledningens kanaler (utan add: de valda personerna) och tar bort den från dem som inte är ledning längre.
// Returnerar kanaler där det inte gick. En åt gången, så att två ändringar i rad inte krockar.
const syncAccess = (guild, add = null) => inOrder(`ledning:${guild.id}`, () => doSync(guild, add));
async function doSync(guild, add) {
  const g = db.guild(guild.id);
  const give = add ?? managerUsers(g);
  const given = g.leadAccess ??= {}; // kanal → de som boten har gett tillgång
  const roles = managerRoles(g).map((id) => guild.roles.cache.get(id)).filter((r) => r && r.id !== guild.id);
  const people = (await Promise.all(managerUsers(g).map((id) => fetchMember(guild, id)))).filter(Boolean);
  const leaders = [...roles.map((r) => [r, OverwriteType.Role]), ...people.map((m) => [m, OverwriteType.Member])];
  const ids = new Set(leaders.map(([x]) => x.id));
  const now = leadChannels(g.config);
  const failed = [];
  for (const channelId of new Set([...now, ...Object.keys(given)])) {
    const channel = guild.channels.cache.get(channelId);
    if (!channel?.permissionOverwrites) { delete given[channelId]; continue; }
    const mine = new Set(given[channelId] || []);
    const current = now.includes(channelId);
    try {
      if (current) {
        await inParallel(leaders.filter(([who]) => give.includes(who.id)), 3, async ([who, type]) => {
          if (channel.permissionsFor(who)?.has(P.ViewChannel)) return;
          await channel.permissionOverwrites.edit(who.id, { ViewChannel: true, ReadMessageHistory: true }, { type, reason: 'IBRP Polisbot: är ledning' });
          mine.add(who.id);
        });
      }
      for (const id of [...mine]) {
        if (current && ids.has(id)) continue;
        const ow = channel.permissionOverwrites.cache.get(id);
        // står det bara det boten skrev tas hela raden bort, annars bara botens del
        if (ow && ow.allow.bitfield === SEE && !ow.deny.bitfield) await ow.delete('IBRP Polisbot: är inte ledning längre');
        else if (ow) await ow.edit({ ViewChannel: null, ReadMessageHistory: null }, 'IBRP Polisbot: är inte ledning längre');
        mine.delete(id);
      }
    } catch (err) {
      console.warn(`[${guild.name}] Ledningens tillgång till #${channel.name}: ${err.message}`);
      if (current) failed.push(channelId);
    }
    if (mine.size) given[channelId] = [...mine]; else delete given[channelId];
  }
  db.save();
  return failed;
}

// Lämnar en vald person servern är hen inte ledning längre – inte heller om hen kommer tillbaka (precis som med roller)
async function onLeave(guild, userIds) {
  const g = db.guild(guild.id);
  if (!managerUsers(g).some((id) => userIds.includes(id))) return;
  g.config.managerUsers = managerUsers(g).filter((id) => !userIds.includes(id));
  db.save();
  await syncAccess(guild, []);
}

const names = (list, tag) => list.map((id) => `<${tag}${id}>`).join(' ');

/**
 * Byt vilka som är ledning. change: { roles }, { users } eller { above } (räknas roller ovanför ledningsrollen också?)
 * Returnerar rader att visa.
 */
async function change(interaction, { roles, users, above }) {
  const { guild } = interaction;
  const g = db.guild(guild.id);
  const c = g.config;
  const notes = [];
  const before = { roles: managerRoles(g), users: managerUsers(g) };
  const next = { managerRoles: before.roles, managerUsers: before.users, leadAbove: c.leadAbove };
  if (roles) {
    // t.ex. @everyone eller polisrollen – då skulle alla kunna ändra allt
    const clashes = roles.map((id) => roleClash(guild, g, 'lead', id)).filter(Boolean);
    notes.push(...clashes.map((x) => `⚠️ Hoppades över: ${x}`));
    next.managerRoles = roles.filter((id) => !roleClash(guild, g, 'lead', id));
  }
  if (users) {
    const bots = users.filter((id) => (interaction.users?.get(id) ?? guild.members.cache.get(id)?.user)?.bot);
    if (bots.length) notes.push(`⚠️ Hoppades över: ${names(bots, '@')} är en bot.`);
    next.managerUsers = users.filter((id) => !bots.includes(id));
  }
  if (above !== undefined) next.leadAbove = above;
  // stäng inte ute dig själv av misstag
  if (!isManager(interaction.member, { config: { ...c, ...next } })) {
    return ['❌ Inte sparat: då skulle du själv inte vara ledning längre. Be serverägaren göra den ändringen.'];
  }
  Object.assign(c, next);
  db.save();
  const diff = [];
  const fresh = [];
  for (const [key, tag] of [['roles', '@&'], ['users', '@']]) {
    const after = key === 'roles' ? next.managerRoles : next.managerUsers;
    const added = after.filter((id) => !before[key].includes(id)); const gone = before[key].filter((id) => !after.includes(id));
    fresh.push(...added);
    if (added.length) diff.push(`➕ ${names(added, tag)} är nu ledning`);
    if (gone.length) diff.push(`➖ ${names(gone, tag)} är inte ledning längre`);
  }
  if (above !== undefined) diff.push(above ? '⬆️ Roller ovanför ledningen räknas också som ledning' : '⬆️ Bara de valda räknas som ledning, inte roller ovanför');
  if (diff.length) require('./activity').log(guild, g, COLORS.gold, `👑 ${interaction.user} ändrade ledningen:\n${diff.join('\n')}`).catch(() => {});
  const failed = await syncAccess(guild, fresh);
  if (failed.length) notes.push(`⚠️ Boten kunde inte ändra vilka som ser ${names(failed, '#')}. Ge ledningen **Visa kanal** där själv.`);
  return [diff.length ? `✅ Sparat.\n${diff.join('\n')}` : '✅ Sparat.', ...notes];
}

module.exports = { change, syncAccess, onLeave };
