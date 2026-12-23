const {
  EmbedBuilder, PermissionFlagsBits, PermissionsBitField, MessageFlags, OverwriteType,
} = require('discord.js');

const COLORS = {
  blue: 0x3b86e0,
  ice: 0x5fb8f0,
  gold: 0xf2c14e,
  green: 0x2ecc71,
  red: 0xe74c3c,
  gray: 0x7f8c8d,
};

const EPHEMERAL = MessageFlags.Ephemeral;

function brandName(guild) {
  try { return require('./db').guild(guild.id).config.look?.name || guild.name; } catch { return guild.name; }
}

function brandColor(guild) {
  try { return require('./db').guild(guild.id).config.look?.color ?? COLORS.ice; } catch { return COLORS.ice; }
}

// color = null -> serverns egen färg
function embed(guild, color = null) {
  const e = new EmbedBuilder().setColor(color ?? (guild ? brandColor(guild) : COLORS.ice)).setTimestamp(new Date());
  if (guild) e.setFooter({ text: brandName(guild), iconURL: guild.iconURL() ?? undefined });
  return e;
}

function managerRoles(g) {
  const c = g?.config || {};
  return Array.isArray(c.managerRoles) ? c.managerRoles : [];
}

// Enskilda personer som är ledning, utöver rollerna
function managerUsers(g) {
  const list = g?.config?.managerUsers;
  return Array.isArray(list) ? list : [];
}

// Roller som boten delar ut eller som alla poliser har. Ligger de högt upp i rollistan (t.ex. I Tjänst överst så att den
// syns bra) ska de ändå aldrig göra någon till ledning.
const everydayRoles = (g) => [g?.config?.duty?.role, g?.config?.inactivity?.role, g?.config?.req?.role, g?.config?.welcome?.role].filter(Boolean);

// Ledning = serverägaren, "Hantera server", en vald person, en ledningsroll – eller en roll som ligger ovanför ledningen i
// rollistan (det sista går att stänga av under 👑 Välj ledning)
function isManager(member, g) {
  if (!member) return false;
  if (member.guild?.ownerId && member.id === member.guild.ownerId) return true;
  if (member.permissions?.has(PermissionFlagsBits.ManageGuild)) return true;
  if (managerUsers(g).includes(member.id)) return true;
  const ids = managerRoles(g).filter((id) => id !== member.guild?.id); // @everyone räknas aldrig som ledning
  const cache = member.roles?.cache;
  if (!cache) return false;
  if (ids.some((r) => cache.has(r))) return true;
  if (g?.config?.leadAbove === false) return false;
  // "Över ledningen": högsta egna roll (inte bot-/boostroller) ligger ovanför den lägsta ledningsrollen
  const roleCache = member.guild?.roles?.cache;
  if (!roleCache || typeof cache.values !== 'function') return false;
  const leadPositions = ids.map((id) => roleCache.get(id)?.position).filter((p) => typeof p === 'number');
  if (!leadPositions.length) return false;
  const lowestLead = Math.min(...leadPositions);
  const skip = everydayRoles(g);
  const own = [...cache.values()].filter((r) => r && !r.managed && r.id !== member.guild.id && !skip.includes(r.id)).map((r) => r.position);
  return own.length > 0 && Math.max(...own) > lowestLead;
}

// Roller som ligger ovanför den lägsta ledningsrollen – de räknas också som ledning (visas så att man kan kolla)
function rolesAboveLead(guild, g) {
  if (g?.config?.leadAbove === false) return [];
  const ids = managerRoles(g).filter((id) => id !== guild.id);
  const pos = ids.map((id) => guild.roles.cache.get(id)?.position).filter((p) => typeof p === 'number');
  if (!pos.length) return [];
  const lowest = Math.min(...pos);
  const skip = everydayRoles(g);
  return [...guild.roles.cache.values()]
    .filter((r) => r.position > lowest && !r.managed && r.id !== guild.id && !ids.includes(r.id) && !skip.includes(r.id))
    .sort((a, b) => b.position - a.position);
}

function leadSummary(guild, g, max = 8) {
  if (g?.config?.leadAbove === false) return 'Roller ovanför ledningen räknas inte.';
  const above = rolesAboveLead(guild, g);
  if (!above.length) return 'Inga andra roller ligger ovanför ledningen.';
  const shown = above.slice(0, max).map((r) => `${r}`).join(' ');
  return `Räknas också som ledning (ligger ovanför): ${shown}${above.length > max ? ` och ${above.length - max} till` : ''}`;
}

async function fetchTextChannel(guild, id) {
  if (!id) return null;
  try {
    const ch = guild.channels.cache.get(id) ?? (await guild.channels.fetch(id));
    return ch?.isTextBased() ? ch : null;
  } catch {
    return null;
  }
}

async function send(guild, channelId, payload) {
  const ch = await fetchTextChannel(guild, channelId);
  if (!ch) return null;
  await ensureBotAccess(guild, ch); // fixar botens behörighet i kanalen om den saknas
  try {
    return await ch.send(payload);
  } catch (err) {
    console.warn(`[${guild.name}] Kunde inte skriva i kanal ${channelId}: ${err.message}`);
    return null;
  }
}

// Vad boten behöver i en kanal för att kunna skriva sina meddelanden
const CHANNEL_NEEDS = [
  [PermissionFlagsBits.ViewChannel, 'Visa kanal'], [PermissionFlagsBits.SendMessages, 'Skicka meddelanden'],
  [PermissionFlagsBits.EmbedLinks, 'Bädda in länkar'], [PermissionFlagsBits.AttachFiles, 'Bifoga filer'],
  [PermissionFlagsBits.ReadMessageHistory, 'Läs meddelandehistorik'],
];

function channelMissing(guild, channel) {
  const perms = channel?.permissionsFor?.(guild.members.me);
  return CHANNEL_NEEDS.filter(([bit]) => !perms?.has(bit)).map(([, n]) => n);
}

// Ge boten det den behöver i kanalen (om den får ändra kanalens behörigheter). Returnerar det som fortfarande saknas.
// Misslyckas det försöker boten inte igen i samma kanal förrän efter 30 min (force: ledningen försöker själv – prova direkt).
const accessFailed = new Map();
async function ensureBotAccess(guild, channel, { force = false } = {}) {
  if (!channel) return ['kanalen finns inte'];
  let missing = channelMissing(guild, channel);
  if (!missing.length) return missing;
  const me = guild.members.me;
  if (!me?.permissions.has(PermissionFlagsBits.ManageRoles) && !me?.permissions.has(PermissionFlagsBits.Administrator)) return missing;
  if (!force && Date.now() - (accessFailed.get(channel.id) || 0) < 30 * 60000) return missing;
  try {
    await channel.permissionOverwrites.edit(me.id, {
      ViewChannel: true, SendMessages: true, EmbedLinks: true, AttachFiles: true, ReadMessageHistory: true,
    }, { type: OverwriteType.Member, reason: 'IBRP Polisbot: behöver kunna skriva här' });
    // Hämta kanalen igen så att de nya behörigheterna syns direkt
    await guild.channels.fetch(channel.id, { force: true }).catch(() => null);
    missing = channelMissing(guild, channel);
    if (!missing.length) console.log(`[${guild.name}] Gav boten behörighet i #${channel.name}.`);
    else accessFailed.set(channel.id, Date.now());
  } catch (err) {
    accessFailed.set(channel.id, Date.now());
    console.warn(`[${guild.name}] Kunde inte ge boten behörighet i #${channel.name}: ${err.message}`);
  }
  return missing;
}

// Kan boten skapa kanaler i kategorin? (privata kategorier kan vara dolda för den)
function categoryOk(guild, category) {
  const perms = category?.permissionsFor?.(guild.members.me);
  return Boolean(perms?.has(PermissionFlagsBits.ViewChannel) && perms.has(PermissionFlagsBits.ManageChannels));
}

// Discord säger nej till hela kanalen om en enda rättighet i listan är en som boten inte själv har (t.ex. röst eller
// Hantera meddelanden, kopierad från kategorin). Ta bort dem – de som styr vem som ser och skriver har boten alltid.
function allowedOverwrites(guild, list) {
  const mine = guild.members.me.permissions;
  if (mine.has(PermissionFlagsBits.Administrator)) return list;
  const mask = mine.bitfield & ~PermissionFlagsBits.ManageRoles;
  return list.map((o) => ({ ...o, allow: PermissionsBitField.resolve(o.allow ?? 0n) & mask, deny: PermissionsBitField.resolve(o.deny ?? 0n) & mask }));
}

/**
 * Skicka i första kanalen som fungerar. Fixar botens behörighet om det går.
 * Returnerar { msg, channelId, problems: [{ id, why }] }.
 */
async function sendFirst(guild, channelIds, payload) {
  const problems = [];
  for (const id of [...new Set(channelIds.filter(Boolean))]) {
    const ch = await fetchTextChannel(guild, id);
    if (!ch) { problems.push({ id, why: 'kanalen finns inte längre' }); continue; }
    const missing = await ensureBotAccess(guild, ch);
    if (missing.length) { problems.push({ id, why: `boten saknar ${missing.join(', ')}` }); continue; }
    try {
      const msg = await ch.send(payload);
      return { msg, channelId: id, problems };
    } catch (err) {
      problems.push({ id, why: err.message });
    }
  }
  return { msg: null, channelId: null, problems };
}

// Gör rollen den som får den till ledning? (vald ledningsroll, eller Administratör/Hantera server)
// En sådan roll delar boten aldrig ut själv – annars blir t.ex. alla nya medlemmar ledning.
const powerful = (role) => Boolean(role?.permissions?.has?.(PermissionFlagsBits.ManageGuild));
const givesLead = (guild, g, roleId) => managerRoles(g).includes(roleId) || powerful(guild.roles.cache.get(roleId));

// Kan boten ge/ta bort rollen?
function roleProblem(guild, roleId) {
  const role = guild.roles.cache.get(roleId);
  if (!role) return 'Rollen finns inte längre.';
  const me = guild.members.me;
  if (!me.permissions.has(PermissionFlagsBits.ManageRoles)) return 'Boten saknar behörigheten **Hantera roller**.';
  if (role.managed) return `${role} styrs av en annan integration och kan inte delas ut.`;
  if (givesLead(guild, require('./db').guild(guild.id), roleId)) return `${role} ger ledningens rättigheter, så boten delar aldrig ut den. Välj en annan roll.`;
  if (role.position >= me.roles.highest.position) {
    return `Botens roll måste ligga **ovanför** ${role} i rollistan (Serverinställningar › Roller).`;
  }
  return null;
}

// Kör en sak i taget per nyckel, i den ordning de kom (dubbeltryck på mobilen ska inte göra saker två gånger samtidigt)
const chains = new Map();
function inOrder(key, fn) {
  const p = (chains.get(key) ?? Promise.resolve()).catch(() => {}).then(fn);
  chains.set(key, p);
  const done = () => { if (chains.get(key) === p) chains.delete(key); };
  p.then(done, done);
  return p;
}

// Discord berättar om en rolländring först en stund efteråt. Kom därför ihåg vad boten själv nyss gjorde –
// annars tror den att rollen saknas (eller finns) när någon går i och ur tjänst direkt efter varandra.
const lastRole = new Map(); // server:person:roll → { has, at }
async function changeRole(member, roleId, want, reason) {
  if (!roleId || !member) return true;
  const key = `${member.guild?.id}:${member.id}:${roleId}`;
  return inOrder(`roll:${key}`, async () => {
    const last = lastRole.get(key);
    const unsure = last && last.has !== want && Date.now() - last.at < 120000;
    if (member.roles.cache.has(roleId) === want && !unsure) return true;
    if (want && givesLead(member.guild, require('./db').guild(member.guild.id), roleId)) return false; // varför: se roleProblem
    let ok = true;
    try { await (want ? member.roles.add(roleId, reason) : member.roles.remove(roleId, reason)); } catch (err) {
      console.warn(`Kunde inte ${want ? 'ge' : 'ta bort'} roll ${roleId} ${want ? 'till' : 'från'} ${member.user.tag}: ${err.message}`);
      ok = false;
    }
    lastRole.delete(key);
    lastRole.set(key, { has: want, at: Date.now() });
    if (lastRole.size > 1000) lastRole.delete(lastRole.keys().next().value);
    return ok;
  });
}
const addRole = (member, roleId, reason) => changeRole(member, roleId, true, reason);
const removeRole = (member, roleId, reason) => changeRole(member, roleId, false, reason);

/**
 * Går rollen att använda till det här? Returnerar varför inte, annars null.
 * use: 'duty' (I Tjänst), 'inactivity' (Inaktiv), 'req' (polisroll), 'lead' (ledning), 'welcome' (startroll)
 */
function roleClash(guild, g, use, roleId) {
  const role = guild.roles.cache.get(roleId);
  if (!role) return null;
  if (role.id === guild.id) return '@everyone går inte att välja här. Välj en riktig roll.';
  if (role.managed) return `${role} styrs av en annan bot eller integration och går inte att använda.`;
  const c = g.config;
  const lead = managerRoles(g).includes(roleId);
  const police = c.req?.role === roleId;
  const given = [['duty', 'tjänstrollen'], ['inactivity', 'inaktiv-rollen']].find(([k]) => k !== use && c[k]?.role === roleId)?.[1];
  if (!lead && ['duty', 'inactivity', 'welcome'].includes(use) && powerful(role)) {
    return `${role} har behörigheten **Hantera server** eller **Administratör** – då skulle alla som får den kunna ändra allt. Välj en annan roll.`;
  }
  if (use === 'duty' || use === 'inactivity') {
    const lose = use === 'duty' ? 'går ur tjänst' : 'kommer tillbaka';
    if (police) return `${role} är polisrollen – då skulle folk bli av med den när de ${lose}. Välj en egen roll.`;
    if (lead) return `${role} är en ledningsroll – då skulle vem som helst bli ledning en stund. Välj en egen roll.`;
    if (c.welcome?.role === roleId) return `${role} är startrollen – då skulle folk bli av med den när de ${lose}. Välj en egen roll.`;
    if (given) return `${role} används redan som ${given}. Välj en egen roll.`;
  }
  if (use === 'req') {
    if (lead) return `${role} är en ledningsroll – då skulle alla poliser bli ledning. Välj rollen som alla poliser har, eller byt ledningsroll först.`;
    if (given) return `${role} används som ${given}. Välj rollen som alla poliser har.`;
  }
  if (use === 'lead') {
    if (police) return `${role} är polisrollen – då skulle alla poliser bli ledning. Välj ledningens egen roll.`;
    if (given) return `${role} används som ${given} – då skulle alla som får den bli ledning. Välj ledningens egen roll.`;
    if (c.welcome?.role === roleId) return `${role} är startrollen – då skulle alla nya medlemmar bli ledning. Välj ledningens egen roll.`;
  }
  if (use === 'welcome') {
    if (lead || rolesAboveLead(guild, g).some((r) => r.id === roleId)) return `${role} räknas som ledning – då skulle alla nya medlemmar bli ledning. Välj en annan roll.`;
    if (given) return `${role} används som ${given}. Välj en annan roll.`;
  }
  return null;
}

// Gick det inte att ge eller ta bort en roll (t.ex. Discord strulade en stund)? Spara det och försök igen varje minut.
// kind: 'duty' (I Tjänst), 'inact' (Inaktiv) eller 'gammal' (roll som bytts ut) – så att det bara görs om det fortfarande stämmer.
function queueRole(g, userId, roleId, want, kind) {
  if (!roleId) return null;
  const x = { userId, roleId, want, kind, since: Date.now() };
  g.roleRetry = [...(g.roleRetry || []).filter((y) => !(y.userId === userId && y.roleId === roleId)), x];
  require('./db').save();
  return x;
}

// Ge eller ta bort en roll så att det säkert blir gjort: det skrivs upp först och stryks när det är klart.
// Stängs boten av mitt i (t.ex. vid en uppdatering) görs det vid nästa start.
// still(): stämmer det fortfarande när personen är hämtad? (hen kan ha gått i tjänst igen under tiden)
async function setRole(guild, g, userId, roleId, want, kind, reason, still = () => true) {
  const x = queueRole(g, userId, roleId, want, kind);
  if (!x) return;
  const member = await fetchMember(guild, userId);
  if (!member || !still() || !(await changeRole(member, roleId, want, reason))) return; // står kvar och provas igen om en minut
  g.roleRetry = g.roleRetry.filter((y) => y !== x);
  require('./db').save();
}

async function fetchMember(guild, userId) {
  try { return guild.members.cache.get(userId) ?? (await guild.members.fetch(userId)); } catch { return null; }
}

// Har personen verkligen lämnat servern? Frågar Discord om just den – bara "finns inte" räknas, inte att Discord strular.
const hasLeft = (guild, userId) => guild.members.fetch(userId).then(() => false, (err) => err.code === 10007);

// Hela medlemslistan – högst var 6:e timme per server (Discord begränsar det, och boten får ändringar löpande ändå).
// Returnerar true om listan är komplett.
const membersFetched = new Map(); // server → { at, job, failed }
async function fetchAllMembers(guild) {
  const last = membersFetched.get(guild.id);
  if (last && Date.now() - last.at < (last.failed ? 60000 : 6 * 3600000)) return last.job; // hämtas den just nu väntar alla på samma hämtning
  const entry = { at: Date.now(), failed: false };
  entry.job = Promise.resolve().then(() => guild.members.fetch({ time: 60000 })).then((all) => { forgetGone(guild, all, entry.at); return true; }, (err) => {
    console.warn(`[${guild.name}] Kunde inte hämta alla medlemmar (använder de kända): ${err.message}`);
    entry.failed = true;
    return false;
  });
  membersFetched.set(guild.id, entry);
  return entry.job;
}

// Den som lämnade under ett avbrott ligger annars kvar i minnet som medlem (Discord berättar inte om det efteråt)
function forgetGone(guild, all, since) {
  if (!(all?.size >= guild.memberCount * 0.95)) return; // listan är inte hel
  for (const [id, m] of guild.members.cache) {
    if (!all.has(id) && id !== guild.client.user?.id && (m.joinedTimestamp || 0) < since - 60000) guild.members.cache.delete(id);
  }
}
// Efter ett längre avbrott: hämta listan på nytt nästa gång den behövs
const forgetMembers = (guild) => membersFetched.delete(guild.id);

// ▰▰▰▱▱▱ 50 %
function bar(frac, len = 12) {
  const f = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
  const n = Math.round(f * len);
  return `${'▰'.repeat(n)}${'▱'.repeat(len - n)} ${Math.floor(f * 100)} %`;
}

// Lista som får plats i ett embed-fält (max 1024 tecken)
function fit(lines, max = 1024, empty = '–') {
  let out = '';
  let i = 0;
  for (; i < lines.length; i++) {
    const add = (out ? '\n' : '') + lines[i];
    if ((out + add).length > max - 25) break;
    out += add;
  }
  if (i < lines.length) out += `\n…och ${lines.length - i} till`;
  return out || empty;
}

// Byt panelkanal men kom ihåg den gamla panelen så att den kan tas bort när den nya läggs upp
function setPanelChannel(section, channelId) {
  if (section.panelChannel && section.panelChannel !== channelId && section.panelMessageId) {
    section.prevPanelChannel = section.panelChannel;
    section.prevPanelMessageId = section.panelMessageId;
    section.panelMessageId = null;
  }
  section.panelChannel = channelId ?? null;
  return section;
}

// Ta bort gamla panelmeddelanden innan en ny panel läggs upp (så det inte blir dubbletter)
async function removeOldPanels(guild, section) {
  if (!section) return;
  const pairs = [[section.prevPanelChannel, section.prevPanelMessageId], [section.panelChannel, section.panelMessageId]];
  for (const [ch, msg] of pairs) {
    if (!ch || !msg) continue;
    const channel = await fetchTextChannel(guild, ch);
    await channel?.messages.delete(msg).catch(() => {});
  }
  delete section.prevPanelChannel;
  delete section.prevPanelMessageId;
}

// Discord tillåter högst 6000 tecken totalt i alla embeds i ett meddelande
function embedsLength(embeds) {
  let n = 0;
  for (const e of embeds) {
    const d = e.data ?? e;
    n += (d.title?.length || 0) + (d.description?.length || 0) + (d.footer?.text?.length || 0) + (d.author?.name?.length || 0);
    for (const f of d.fields || []) n += f.name.length + f.value.length;
  }
  return n;
}

// Korta de längsta fälten/beskrivningarna tills allt får plats
function shrinkEmbeds(embeds, max = 5800) {
  let guard = 0;
  while (embedsLength(embeds) > max && guard++ < 50) {
    let best = null;
    for (const e of embeds) {
      const d = e.data ?? e;
      if (d.description && (!best || d.description.length > best.len)) best = { obj: d, key: 'description', len: d.description.length };
      for (const f of d.fields || []) if (!best || f.value.length > best.len) best = { obj: f, key: 'value', len: f.value.length };
    }
    if (!best || best.len < 40) break;
    const lines = best.obj[best.key].split('\n');
    // är listan redan kortad ska de som togs bort då räknas med ("…och 52 till", inte "…och 4 till")
    const cut = lines.at(-1).match(/^…och (\d+) till$/);
    if (cut) lines.pop();
    const hidden = cut ? Number(cut[1]) : 0;
    const keep = Math.max(1, Math.floor(lines.length * 0.7));
    if (keep < lines.length) best.obj[best.key] = `${lines.slice(0, keep).join('\n')}\n…och ${lines.length - keep + hidden} till`;
    else if (hidden && lines[0]?.length < 200) best.obj[best.key] = `…och ${lines.length + hidden} till`;
    else best.obj[best.key] = `${best.obj[best.key].slice(0, Math.floor(best.len * 0.7))}…`;
  }
  return embeds;
}

// Loggen: är ett meddelande redan på väg samlas nästa rader ihop och skickas tillsammans (högst 10 i varje).
// Discord släpper bara igenom ungefär ett meddelande i sekunden per kanal – annars skulle 200 stämplingar ta flera minuter.
const logs = new Map(); // kanal → { busy, items }
function sendLog(guild, channelId, e) {
  if (!channelId) return Promise.resolve();
  if (!logs.has(channelId)) logs.set(channelId, { busy: false, items: [] });
  const q = logs.get(channelId);
  const sent = new Promise((resolve) => { q.items.push({ e, resolve }); });
  if (!q.busy) drainLog(guild, channelId, q);
  return sent;
}

async function drainLog(guild, channelId, q) {
  q.busy = true;
  while (q.items.length) {
    const part = [q.items.shift()];
    while (q.items.length && part.length < 10 && embedsLength([...part, q.items[0]].map((x) => x.e)) < 5500) part.push(q.items.shift());
    await send(guild, channelId, { embeds: part.map((x) => x.e), allowedMentions: { parse: [] } }).catch(() => null);
    for (const x of part) x.resolve();
  }
  q.busy = false;
  logs.delete(channelId);
}

// Gör något för många på en gång, men högst n samtidigt (Discord bromsar den som skickar för mycket)
async function inParallel(list, n, fn) {
  const items = [...list];
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (items.length) await fn(items.shift());
  }));
}

async function dm(user, payload) {
  try { await user.send(payload); return true; } catch { return false; }
}

// Alla inaktiviteter sorterade per person – när många poliser ska kollas på en gång slipper man leta igenom allas för var och en
function inactivityByUser(g) {
  const map = new Map();
  for (const r of Object.values(g.inactivity)) {
    if (map.has(r.userId)) map.get(r.userId).push(r); else map.set(r.userId, [r]);
  }
  return (userId) => map.get(userId) || [];
}

module.exports = {
  inactivityByUser,
  channelMissing, ensureBotAccess, sendFirst, inOrder, roleClash, categoryOk, allowedOverwrites,
  COLORS, EPHEMERAL, embed, isManager, managerRoles, managerUsers, brandName, brandColor, fetchTextChannel, send, roleProblem, givesLead, powerful,
  addRole, removeRole, queueRole, setRole, fetchMember, hasLeft, fetchAllMembers, forgetMembers, dm, rolesAboveLead, leadSummary, bar, fit, setPanelChannel, removeOldPanels, embedsLength, shrinkEmbeds, sendLog, inParallel,
};
