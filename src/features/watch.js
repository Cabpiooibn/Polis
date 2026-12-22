// Varningar för inaktiva: poliser som inte varit i tjänst på X dagar får en påminnelse i DM
// och ledningen får en lista i inaktivitetsloggen. Körs en gång om dagen kl. 12:00.
const buttons = require('../buttons');
const db = require('../db');
const t = require('../time');
const {
  COLORS, embed, sendFirst, fit, fetchAllMembers, inParallel, inactivityByUser,
} = require('../util');

const CHECK_HOUR = 12;

const limitDays = (g) => Math.max(1, Number(g.config.req?.inactiveDays) || 14);
const isOn = (g) => g.config.inactivity?.warn !== false;

// Sedan när boten har räknat tid här – ingen ska flaggas för tid innan boten fanns
function watchSince(g) {
  if (!g.watchSince) {
    let first = Date.now();
    for (const s of Object.values(g.stats)) {
      for (const p of s.history || []) if (p.start && p.start < first) first = p.start;
      if (s.lastOut && s.lastOut < first) first = s.lastOut;
    }
    g.watchSince = first;
    db.save();
  }
  return g.watchSince;
}

// Datum "ÅÅÅÅ-MM-DD" → när dagen efter börjar (svensk tid)
const dayAfter = (day) => t.dayStart(t.addDays(day, 1));

// Från vilken tidpunkt räknas personens frånvaro?
function baseline(g, member, recs = Object.values(g.inactivity)) {
  const s = g.stats[member.id];
  let since = s?.lastOut || watchSince(g);
  since = Math.max(since, member.joinedTimestamp || 0);
  const today = t.todayStr();
  for (const r of recs) {
    if (r.userId !== member.id || !['approved', 'ended'].includes(r.status) || r.from > today) continue;
    const end = r.endedEarly ?? r.to;
    if (end < today) since = Math.max(since, dayAfter(end));
  }
  return Math.min(since, Date.now());
}

// Alla poliser och hur länge sedan de var i tjänst
async function scan(guild) {
  const g = db.guild(guild.id);
  const roleId = g.config.req?.role;
  const role = roleId && guild.roles.cache.get(roleId);
  if (!role) return null;
  await fetchAllMembers(guild);
  const today = t.todayStr();
  const limit = limitDays(g);
  const now = Date.now();
  const rows = [];
  let excused = 0; let onDuty = 0;
  const recsOf = inactivityByUser(g);
  for (const m of role.members.values()) {
    if (m.user.bot) continue;
    if (g.duty[m.id]) { onDuty++; continue; }
    const recs = recsOf(m.id);
    if (recs.some((r) => ['approved', 'ended'].includes(r.status) && r.from <= today && (r.endedEarly ?? r.to) >= today)) { excused++; continue; }
    const since = baseline(g, m, recs);
    const days = Math.floor((now - since) / t.DAY);
    rows.push({
      id: m.id, member: m, since, days, lastOut: g.stats[m.id]?.lastOut || null, pending: recs.some((r) => r.status === 'pending' && r.to >= today),
    });
  }
  rows.sort((a, b) => b.days - a.days);
  return {
    rows, over: rows.filter((r) => r.days >= limit), soon: rows.filter((r) => r.days < limit && r.days >= Math.max(1, limit - 3)), excused, onDuty, total: role.members.filter((m) => !m.user.bot).size, limit, role,
  };
}

const lastSeen = (r) => (r.lastOut ? `senast i tjänst <t:${t.unix(r.lastOut)}:R>` : `aldrig i tjänst (räknat från <t:${t.unix(r.since)}:d>)`);

// /aktivitet inaktiva
// known: listan om den redan är uträknad
async function listPayload(guild, known) {
  const g = db.guild(guild.id);
  const res = known === undefined ? await scan(guild) : known;
  if (!res) {
    return { content: '❌ Ingen polisroll är vald. Välj den under 🎯 **Veckomål** i `/inställningar` (eller kör `/setup all polisroll:`).', embeds: [], files: [] };
  }
  const warned = g.inactWarned || {};
  const e = embed(guild, res.over.length ? COLORS.red : COLORS.green)
    .setTitle(`🚨 Inaktiva poliser · ${res.over.length} av ${res.total}`)
    .setDescription([
      `Gräns: **${res.limit} dagar** utan tjänst · Varningar i DM: **${isOn(g) ? 'på' : 'av'}** (kollas varje dag kl. ${CHECK_HOUR}:00)`,
      `🟢 ${res.onDuty} i tjänst nu · 💤 ${res.excused} med godkänd inaktivitet`,
    ].join('\n'))
    .setFooter({ text: 'Gränsen ändras under 🎯 Veckomål → Ändra mål · varningarna under 💤 Inaktivitet i /inställningar' });
  const line = (r) => `<@${r.id}> · **${r.days} ${r.days === 1 ? 'dag' : 'dagar'}** · ${lastSeen(r)}${r.pending ? ' · ⏳ har anmält inaktivitet' : ''}${warned[r.id] === r.since ? ' · 📩' : ''}`;
  e.addFields({ name: `🚨 ${res.limit}+ dagar · ${res.over.length}`, value: fit(res.over.map(line), 1024, '✅ Ingen!') });
  if (res.soon.length) e.addFields({ name: `⚠️ Snart · ${res.soon.length}`, value: fit(res.soon.map(line), 1024) });
  if (res.over.some((r) => warned[r.id] === r.since)) e.addFields({ name: '\u200b', value: '📩 = har fått en påminnelse i DM' });
  return { content: null, embeds: [e], files: [], allowedMentions: { parse: [] } };
}

// Den dagliga kollen: påminn de som passerat gränsen (en gång per frånvaroperiod) och säg till ledningen
async function check(guild) {
  const g = db.guild(guild.id);
  const res = await scan(guild);
  if (!res) return { warned: 0 };
  g.inactWarned ??= {};
  const overIds = new Set(res.over.map((r) => r.id));
  for (const id of Object.keys(g.inactWarned)) if (!overIds.has(id)) delete g.inactWarned[id];
  const fresh = res.over.filter((r) => !r.pending && g.inactWarned[r.id] !== r.since);
  const results = [];
  await inParallel(fresh, 3, async (r) => {
    g.inactWarned[r.id] = r.since;
    const ok = await r.member.send([
      `👋 Hej! Du har inte varit i tjänst i **${guild.name}** på **${r.days} dagar**.`,
      'Gå i tjänst så snart du kan – eller anmäl inaktivitet med `/inaktivitet anmäl` om du ska vara borta ett tag.',
    ].join('\n')).then(() => true).catch(() => false);
    results.push({ ...r, dm: ok });
  });
  results.sort((a, b) => b.days - a.days);
  db.save();
  if (results.length) {
    await sendFirst(guild, [g.config.inactivity?.logChannel, g.config.duty?.logChannel], {
      embeds: [embed(guild, COLORS.red)
        .setTitle(`🚨 ${results.length} ${results.length === 1 ? 'polis har' : 'poliser har'} inte varit i tjänst på ${res.limit}+ dagar`)
        .setDescription(fit(results.map((r) => `<@${r.id}> · **${r.days} dagar** · ${lastSeen(r)} · ${r.dm ? '📩 påmind i DM' : '❌ DM stängda'}`), 3800))
        .setFooter({ text: 'Hela listan: tryck på knappen, eller 👑 Ledning › 🚨 Inaktiva' })],
      components: [buttons.quick('showInactive', 'lead')],
      allowedMentions: { parse: [] },
    });
  }
  return { warned: results.length };
}

// Körs varje minut – kollen görs en gång om dagen från kl. 12:00
async function tick(client) {
  const p = t.parts();
  if (p.h < CHECK_HOUR) return;
  const today = t.todayStr();
  for (const guildId of db.allGuildIds()) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild || guild.available === false) continue; // inte med längre, eller Discord har problem med servern
    const g = db.guild(guildId);
    watchSince(g);
    if (g.watchDay === today) continue;
    g.watchDay = today;
    db.save();
    if (!isOn(g) || !g.config.req?.role) continue;
    await check(guild).catch((err) => console.warn(`[${guild.name}] Inaktivitetskollen: ${err.message}`));
  }
}

module.exports = {
  scan, listPayload, check, tick, baseline, watchSince, limitDays, isOn,
};
