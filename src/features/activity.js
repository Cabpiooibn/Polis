// Aktivitetssystemet: stämpla in/ut, "Är du kvar?", livepanel, statistik och topplistor
const { AttachmentBuilder, PermissionFlagsBits } = require('discord.js');
const buttons = require('../buttons');
const look = require('../look');
const charts = require('../charts');
const cards = require('../cards');
const db = require('../db');
const t = require('../time');
const {
  COLORS, EPHEMERAL, embed, addRole, removeRole, setRole, fetchMember, isManager, bar, fit, fetchTextChannel, removeOldPanels,
  roleProblem, managerUsers, sendFirst, ensureBotAccess, queueRole, inOrder, hasLeft, fetchAllMembers, sendLog, inParallel,
} = require('../util');

const DEFAULTS = { checkHours: 4, maxHours: 12, remindEvery: 2 };
const REMIND_TEXT = 'Glöm inte att stämpla ut! AFK tid eller "Glömt" stämpla ut leder till återställd tid.';
const CHECK_REPLY_MIN = 15;   // så länge man har på sig att svara på "Är du kvar?"
const H = 3600000;
const MEDALS = ['🥇', '🥈', '🥉'];

const cfg = (g) => ({ ...DEFAULTS, ...(g.config.duty || {}) });
const req = (g) => g.config.req || {};
const lazyInactivity = () => require('./inactivity');

// ---------- Data ----------

function effective(d, now = Date.now()) {
  // pausedMs/pauseStart finns bara kvar i pass från gamla versioner (paus är borttaget)
  const pause = d.pauseStart && d.pauseStart < now ? now - d.pauseStart : 0;
  return Math.max(0, now - d.start - (d.pausedMs || 0) - pause);
}

function userStats(g, id) {
  return (g.stats[id] ??= { total: { ms: 0, passes: 0, longest: 0 }, weeks: {}, history: [], lastOut: null });
}

function weekRec(s, wk) {
  return (s.weeks[wk] ??= { ms: 0, passes: 0, longest: 0 });
}

function pruneWeeks(s) {
  const keys = Object.keys(s.weeks);
  if (keys.length <= 60) return;
  keys.sort();
  while (keys.length > 60) delete s.weeks[keys.shift()];
}

// extra: t.ex. { added: true, by } för pass som ledningen lagt till i efterhand
function record(g, id, ms, start, end, extra = null) {
  const s = userStats(g, id);
  const w = weekRec(s, t.weekKey(new Date(end)));
  w.ms += ms; w.passes += 1; w.longest = Math.max(w.longest, ms);
  s.total.ms += ms; s.total.passes += 1; s.total.longest = Math.max(s.total.longest, ms);
  s.history.push({ start, end, ms, ...(extra || {}) });
  s.history.sort((a, b) => b.end - a.end); // senaste först, även när ett äldre pass läggs till
  // de 25 senaste passen + alla från de senaste 60 dagarna (så att ett pass i efterhand alltid syns och kan ångras)
  const keepFrom = Date.now() - 61 * 86400000;
  s.history = s.history.filter((p, i) => i < 25 || p.end >= keepFrom).slice(0, 150);
  s.lastOut = Math.max(s.lastOut || 0, end);
  addDay(s, t.todayStr(new Date(end)), ms);
  pruneWeeks(s);
}

// Ta bort ett avslutat pass (t.ex. ett som lades till av misstag). Veckan, totalen och dagarna minskar lika mycket.
function unrecord(g, id, start, end, ms) {
  const s = g.stats[id];
  if (!s) return 0;
  const wk = t.weekKey(new Date(end));
  const w = weekRec(s, wk);
  const take = Math.max(0, Math.min(ms, w.ms));
  w.ms -= take;
  if (w.passes > 0) w.passes -= 1;
  s.total.ms = Math.max(0, s.total.ms - take);
  if (s.total.passes > 0) s.total.passes -= 1;
  // dagarna: passets dag först, sedan resten av den veckan
  let left = take;
  const endDay = t.todayStr(new Date(end));
  const { from } = t.weekRange(new Date(end));
  const days = Object.keys(s.days || {}).filter((d) => d >= from && d <= t.addDays(from, 6) && d !== endDay).sort().reverse();
  for (const day of [endDay, ...days]) {
    if (!left) break;
    const n = Math.min(left, s.days?.[day] || 0);
    if (n) { s.days[day] -= n; left -= n; }
  }
  s.history = s.history.filter((p) => !(p.start === start && p.end === end));
  const inWeek = s.history.filter((p) => t.weekKey(new Date(p.end)) === wk).map((p) => p.ms);
  if (w.longest === ms) w.longest = Math.max(0, ...inWeek);
  if (s.total.longest === ms) s.total.longest = Math.max(0, ...s.history.map((p) => p.ms), ...Object.values(s.weeks).map((x) => x.longest || 0));
  if (s.lastOut === end) s.lastOut = s.history.length ? Math.max(...s.history.map((p) => p.end)) : null;
  return take;
}

function addDay(s, day, ms) {
  s.days ??= {};
  s.days[day] = Math.max(0, (s.days[day] || 0) + ms);
  const keys = Object.keys(s.days);
  if (keys.length <= 70) return;
  keys.sort();
  while (keys.length > 70) delete s.days[keys.shift()];
}

// Lägg till eller ta bort tid den här veckan. Man kan inte ta bort mer än veckan har –
// veckan, totalen och dagarna ändras alltid lika mycket. Returnerar hur mycket som faktiskt ändrades.
function adjust(g, id, ms) {
  const s = userStats(g, id);
  const w = weekRec(s, t.weekKey());
  const delta = Math.max(-w.ms, ms);
  w.ms += delta;
  s.total.ms = Math.max(0, s.total.ms + delta);
  if (delta >= 0) {
    addDay(s, t.todayStr(), delta);
  } else {
    // ta bort från de senaste dagarna i veckan först
    let left = -delta;
    const { from } = t.weekRange();
    for (const day of Object.keys(s.days || {}).filter((x) => x >= from).sort().reverse()) {
      const take = Math.min(left, s.days[day]);
      s.days[day] -= take;
      left -= take;
      if (!left) break;
    }
  }
  return delta;
}

// Timmar per dag för en vecka (måndag–söndag), en person eller hela polisen
function dayHours(g, fromDate, userId = null) {
  const out = [];
  const today = t.todayStr();
  const who = userId ? [g.stats[userId]] : Object.values(g.stats);
  for (let i = 0; i < 7; i++) {
    const day = t.addDays(fromDate, i);
    let ms = 0;
    for (const s of who) ms += s?.days?.[day] || 0;
    if (day === today) for (const id of userId ? [userId] : Object.keys(g.duty)) ms += liveMs(g, id);
    out.push({ day, ms });
  }
  return out;
}

function liveMs(g, id) {
  const d = g.duty[id];
  return d ? Math.min(effective(d), cfg(g).maxHours * H) : 0;
}

function weekMs(g, id, wk = t.weekKey()) {
  return (g.stats[id]?.weeks[wk]?.ms || 0) + (wk === t.weekKey() ? liveMs(g, id) : 0);
}

// [{ id, ms, passes, live }] sorterat
function ranking(g, period = 'vecka') {
  const wk = period === 'forra' ? t.prevWeekKey() : t.weekKey();
  const ids = new Set([...Object.keys(g.stats), ...Object.keys(g.duty)]);
  const rows = [];
  for (const id of ids) {
    const s = g.stats[id];
    if (s?.left && !g.duty[id]) continue; // har lämnat servern – syns inte i topplistor och rapporter
    let ms; let passes;
    if (period === 'totalt') { ms = s?.total.ms || 0; passes = s?.total.passes || 0; } else { ms = s?.weeks[wk]?.ms || 0; passes = s?.weeks[wk]?.passes || 0; }
    const live = period !== 'forra' && Boolean(g.duty[id]);
    if (live) ms += liveMs(g, id);
    if (ms > 0) rows.push({ id, ms, passes, live });
  }
  return rows.sort((a, b) => b.ms - a.ms);
}

// En persons tid denna månad (dagarna sparas i 70 dagar, så en hel månad finns alltid)
function monthMs(g, id, key = t.monthKey()) {
  let ms = 0;
  for (const [day, v] of Object.entries(g.stats[id]?.days || {})) if (day.startsWith(key)) ms += v;
  return ms + (key === t.monthKey() ? liveMs(g, id) : 0);
}

function teamTotal(g, wk = t.weekKey()) {
  let ms = 0; let passes = 0;
  for (const s of Object.values(g.stats)) { ms += s.weeks[wk]?.ms || 0; passes += s.weeks[wk]?.passes || 0; }
  if (wk === t.weekKey()) for (const id of Object.keys(g.duty)) ms += liveMs(g, id);
  return { ms, passes };
}

// Antal veckor i rad (bakåt från förra veckan) med klarat personligt mål
function streak(g, id) {
  const goal = (req(g).hours || 0) * H;
  if (!goal) return 0;
  const s = g.stats[id];
  if (!s) return 0;
  let n = 0;
  for (let i = 1; i <= 52; i++) {
    if ((s.weeks[t.weekKey(t.weekRef(-i))]?.ms || 0) >= goal) n++; else break;
  }
  if (weekMs(g, id) >= goal) n++;
  return n;
}

// ---------- Stämpla ----------

async function log(guild, g, color, text) {
  await sendLog(guild, cfg(g).logChannel, embed(guild, color).setDescription(text));
}

// Tjänstrollen: den valda – annars en befintlig "I Tjänst" – annars skapas den
const DUTY_NAMES = ['i tjänst', 'i-tjänst', 'i tjanst', 'tjänst', 'on duty', 'in tjänst'];
const roleWords = (x) => String(x).toLowerCase().replace(/[^a-z0-9åäöéü\- ]/g, '').trim().replace(/\s+/g, ' ');

const roleLocks = new Map();
// Bara en åt gången per server, så att rollen inte skapas två gånger om två går i tjänst samtidigt
function ensureDutyRole(guild, g) {
  const running = roleLocks.get(guild.id);
  if (running) return running;
  const p = findOrCreateDutyRole(guild, g).finally(() => roleLocks.delete(guild.id));
  roleLocks.set(guild.id, p);
  return p;
}

async function findOrCreateDutyRole(guild, g) {
  const current = g.config.duty?.role;
  if (current && guild.roles.cache.has(current)) return current;
  let role = guild.roles.cache.find((r) => !r.managed && r.id !== guild.id && DUTY_NAMES.includes(roleWords(r.name)));
  if (!role && guild.members.me?.permissions.has(PermissionFlagsBits.ManageRoles)) {
    role = await guild.roles.create({
      name: 'I Tjänst', colors: { primaryColor: 0x2ecc71 }, hoist: true, mentionable: false, permissions: [], reason: 'IBRP Polisbot: tjänstrollen saknades',
    }).catch((err) => { console.warn(`[${guild.name}] Kunde inte skapa tjänstrollen: ${err.message}`); return null; });
  }
  if (!role) return null;
  g.config.duty = { ...(g.config.duty || {}), role: role.id };
  db.save();
  return role.id;
}

// Säg till ledningen i aktivitetsloggen (högst en gång i timmen) när rollen inte går att ge
async function warnRole(guild, g, text) {
  const now = Date.now();
  if (now - (g.dutyRoleWarnAt || 0) < 3600000) return;
  g.dutyRoleWarnAt = now;
  console.warn(`[${guild.name}] Tjänstrollen: ${text.replace(/\*\*/g, '').replace(/<@&(\d+)>/g, (m, id) => `@${guild.roles.cache.get(id)?.name ?? id}`)}`);
  await log(guild, g, COLORS.gold, `⚠️ **Tjänstrollen kunde inte ges:** ${text}`);
}

// Svaret räknas ut direkt; roll, logg och panel sköts i `after` (fast: true = vänta inte på dem)
async function clockIn(guild, member, { fast = false } = {}) {
  const g = db.guild(guild.id);
  const d = g.duty[member.id];
  if (d) {
    return { ok: false, text: `🟢 Du är redan i tjänst sedan <t:${t.unix(d.start)}:t> · passet hittills **${t.formatDuration(effective(d))}**.` };
  }
  // Är en polisroll vald kan bara poliser (och ledningen) gå i tjänst – t.ex. inte de med rollen Kriminell
  const polis = req(g).role;
  if (polis && guild.roles.cache.has(polis) && polis !== guild.id && member.roles?.cache && !member.roles.cache.has(polis) && !isManager(member, g)) {
    return { ok: false, text: `⛔ Bara de med rollen <@&${polis}> kan gå i tjänst. Säg till ledningen om du ska ha den.` };
  }
  const now = Date.now();
  g.duty[member.id] = { start: now, confirmedAt: now, check: null };
  if (g.stats[member.id]?.left) delete g.stats[member.id].left; // tillbaka i servern
  db.save();
  const text = [
    '🟢 Du är nu **i tjänst**. Lycka till på passet!',
    ...(cfg(g).checkHours ? [`-# Efter ${cfg(g).checkHours} h frågar jag om du är kvar. Glöm inte att gå ur tjänst när du slutar.`] : []),
  ].join('\n');
  const after = (async () => {
    const roleId = await ensureDutyRole(guild, g);
    let roleWarn = null;
    if (!roleId) roleWarn = 'Det finns ingen tjänstroll och boten får inte skapa en (den saknar **Hantera roller**).';
    else if (g.duty[member.id] && !(await addRole(member, roleId, 'Gick i tjänst'))) {
      const problem = roleProblem(guild, roleId);
      if (problem) roleWarn = problem;
      else queueRole(g, member.id, roleId, true, 'duty'); // tillfälligt fel hos Discord – boten försöker igen om en minut
    }
    if (roleWarn) await warnRole(guild, g, roleWarn);
    const endedInactivity = await lazyInactivity().endEarly(guild, member.id, 'Du gick i tjänst');
    schedulePanel(guild);
    await log(guild, g, COLORS.green, `🟢 ${member} gick **i tjänst** <t:${t.unix(now)}:t>.${endedInactivity ? '\n💤 Inaktiviteten avslutades automatiskt.' : ''}`);
    const extra = [];
    if (endedInactivity) extra.push('💤 Din inaktivitet avslutades eftersom du gick i tjänst. Välkommen tillbaka!');
    if (roleWarn) extra.push(`⚠️ Du fick inte tjänstrollen: ${roleWarn}\nSäg till ledningen.`);
    return extra.join('\n') || null;
  })();
  if (fast) return { ok: true, text, after };
  const extra = await after;
  return { ok: true, text: extra ? `${text}\n${extra}` : text };
}

const OUT_REASONS = {
  check: `⏱️ svarade inte på "Är du kvar?" inom ${CHECK_REPLY_MIN} min`,
  max: 'nådde maxlängden för ett pass',
  left: 'lämnade servern',
};

async function clockOut(guild, userId, {
  by = null, reason = null, endAt = null, fast = false,
} = {}) {
  const g = db.guild(guild.id);
  const d = g.duty[userId];
  if (!d) return { ok: false, text: '⚪ Du är inte i tjänst just nu.' };
  let end = endAt ?? Date.now();
  let ms = effective(d, end);
  const cap = cfg(g).maxHours * H;
  const capped = ms > cap;
  if (capped) {
    ms = cap;
    // passet räknas som slut när maxlängden nåddes – inte nu (t.ex. om boten var avstängd), så att det hamnar på rätt dag och vecka
    end = Math.min(end, d.start + (d.pausedMs || 0) + cap);
  }
  record(g, userId, ms, d.start, end);
  if (reason === 'left') g.stats[userId].left = Date.now(); // syns inte längre i topplistor och rapporter
  delete g.duty[userId];
  db.save();

  const week = weekMs(g, userId);
  const goal = (req(g).hours || 0) * H;
  const lines = [`🔴 Du är nu **ur tjänst**. Passet blev **${t.formatDuration(ms)}**.`];
  if (goal) lines.push(`Veckan: ${t.formatDuration(week)} av ${req(g).hours} h\n${bar(week / goal)}${week >= goal ? ' ✅' : ''}`);
  else lines.push(`Veckan hittills: ${t.formatDuration(week)}`);
  if (capped) lines.push(`⚠️ Passet begränsades till ${cfg(g).maxHours} h.`);

  const after = (async () => {
    schedulePanel(guild);
    // (har hen redan gått i tjänst igen ska rollen vara kvar)
    if (reason !== 'left') await setRole(guild, g, userId, cfg(g).role, false, 'duty', 'Gick ur tjänst', () => !g.duty[userId]);
    if (d.check) await closeCheck(guild, d.check, reason === 'check' ? '⏱️ Du svarade inte, så du stämplades ut automatiskt.' : '🔴 Du är utstämplad.');
    let line = `🔴 <@${userId}> gick **ur tjänst** · pass **${t.formatDuration(ms)}** · veckan ${t.formatDuration(week)}`;
    if (reason) line = `⏱️ <@${userId}> stämplades ut automatiskt (${OUT_REASONS[reason]}) · pass **${t.formatDuration(ms)}**`;
    else if (by) line += `\nUtstämplad av ${by}.`;
    await log(guild, g, reason ? COLORS.gold : COLORS.red, line);
    return null;
  })();
  if (!fast) await after;
  return {
    ok: true, ms, text: lines.join('\n'), after,
  };
}

// ---------- Svaren ----------

// Svara direkt med texten och knapparna; ev. varningar (t.ex. om rollen) kommer efteråt
async function answer(interaction, r, { update = false } = {}) {
  const g = db.guild(interaction.guild.id);
  const components = buttons.myPage(g, interaction.user.id);
  if (update) await interaction.update({ content: r.text, embeds: [], attachments: [], components });
  else await interaction.reply({ content: r.text, components, flags: EPHEMERAL });
  const extra = r.after ? await r.after.catch((err) => { console.warn('Efter stämpling:', err.message); return null; }) : null;
  if (extra) await interaction.followUp({ content: extra, flags: EPHEMERAL }).catch(() => {});
}

// ---------- "Är du kvar?" ----------

// who = servern, och personen om frågan ligger i en kanal (så att ingen annan kan svara)
const checkButtons = (who) => buttons.row(buttons.button('stay', { add: who }), buttons.button('leave', { add: who }));

async function sendCheck(guild, g, userId) {
  const d = g.duty[userId];
  const member = await fetchMember(guild, userId);
  const e = embed(guild, COLORS.gold)
    .setTitle('👋 Är du fortfarande i tjänst?')
    .setDescription(`Du har varit i tjänst i **${t.formatDuration(effective(d))}** i ${guild.name}.\nSvara inom **${CHECK_REPLY_MIN} min**, annars stämplas du ut automatiskt (tiden räknas fram till nu).`);
  let msg = null; let channelId = null; let viaDm = false;
  if (member) {
    msg = await member.send({ embeds: [e], components: [checkButtons(guild.id)] }).catch(() => null);
    if (msg) { channelId = msg.channelId; viaDm = true; }
  }
  if (!msg) {
    // Stängda DM: fråga i tjänstekanalen, som poliserna ser (loggen ser bara ledningen)
    const sent = await sendFirst(guild, [cfg(g).panelChannel, cfg(g).logChannel], {
      content: `<@${userId}>`, embeds: [e], components: [checkButtons(`${guild.id}:${userId}`)], allowedMentions: { users: [userId] },
    });
    msg = sent.msg;
    channelId = sent.channelId;
  }
  if (!msg) {
    // Frågan kunde inte skickas någonstans – stämpla inte ut någon som aldrig fick frågan. Försök igen om en kvart.
    if (!d.askAgain) console.warn(`[${guild.name}] Kunde inte skicka "Är du kvar?" till ${userId} (stängda DM och ingen loggkanal, eller så svarar inte Discord).`);
    d.askAgain = Date.now() + CHECK_REPLY_MIN * 60000;
    db.save();
    return;
  }
  delete d.askAgain;
  d.check = { sentAt: Date.now(), channelId, messageId: msg.id, dm: viaDm };
  db.save();
}

async function closeCheck(guild, check, text) {
  if (!check?.messageId || !check.channelId) return;
  try {
    const ch = guild.client.channels.cache.get(check.channelId) ?? (await guild.client.channels.fetch(check.channelId));
    if (check.dm) await ch.messages.edit(check.messageId, { content: null, embeds: [embed(guild, COLORS.gray).setDescription(text)], components: [] });
    else await ch.messages.delete(check.messageId); // frågan låg i en kanal – ta bort den så att kanalen inte fylls
  } catch { /* meddelandet kan vara borttaget */ }
}

async function handleStill(interaction) {
  const [, action, guildId, ownerId] = interaction.customId.split(':');
  const userId = ownerId || interaction.user.id;
  if (interaction.user.id !== userId) {
    return interaction.reply({ content: 'Den här frågan är inte till dig.', flags: EPHEMERAL });
  }
  const guild = interaction.client.guilds.cache.get(guildId);
  if (!guild) return interaction.update({ components: [] });
  const g = db.guild(guildId);
  const d = g.duty[userId];
  if (d && action === 'yes') { // sparas först, så att svaret räknas även om Discord strular
    d.confirmedAt = Date.now();
    d.check = null;
    db.save();
  }
  await interaction.deferUpdate();
  if (!d) {
    return interaction.editReply({ content: null, embeds: [embed(guild, COLORS.gray).setDescription('Du är inte i tjänst längre.')], components: [] });
  }
  let reply;
  if (action === 'yes') {
    reply = embed(guild, COLORS.green).setDescription(`✅ Toppen! Passet fortsätter. Nästa koll om ${cfg(g).checkHours} h.`);
  } else {
    d.check = null; // meddelandet uppdateras här i stället
    reply = embed(guild, COLORS.red).setDescription((await clockOut(guild, userId)).text);
  }
  if (!ownerId) return interaction.editReply({ content: null, embeds: [reply], components: [] });
  // Frågan låg i en kanal: ta bort den och svara bara personen
  await interaction.deleteReply().catch(() => {});
  return interaction.followUp({ embeds: [reply], flags: EPHEMERAL });
}

// ---------- Livepanel ----------

const HOW_TO = [
  'Tryck **Gå i tjänst** när passet börjar och **Gå ur tjänst** när du slutar.',
  '👤 **Min sida** visar din tid, dina pass och topplistan.',
].join('\n');

// Text-panel (används om bilden inte går att rita)
function textPanel(guild) {
  const g = db.guild(guild.id);
  const onDuty = Object.entries(g.duty).sort((a, b) => a[1].start - b[1].start);
  const dutyLines = onDuty.map(([id, d]) => `🟢 <@${id}> · i tjänst sedan <t:${t.unix(d.start)}:R>`);
  const wk = t.weekKey();
  const team = teamTotal(g, wk);
  const r = req(g);
  const teamLine = r.teamHours
    ? `**${t.formatDuration(team.ms)}** av ${r.teamHours} h · ${team.passes} pass\n${bar(team.ms / (r.teamHours * H))}`
    : `**${t.formatDuration(team.ms)}** · ${team.passes} pass`;
  const top = ranking(g, 'vecka').slice(0, 3).map((x, i) => `${MEDALS[i]} <@${x.id}> · ${t.formatDuration(x.ms)}${x.live ? ' 🟢' : ''}`);
  const brand = look.branding(guild);
  const e = embed(guild, onDuty.length ? COLORS.green : null)
    .setTitle(`🚓 Tjänstepanel · ${look.brandName(guild)}`)
    .setDescription(HOW_TO)
    .addFields(
      { name: `🟢 I tjänst nu · ${onDuty.length}`, value: fit(dutyLines, 1024, 'Ingen är i tjänst just nu.') },
      { name: `📅 Vecka ${t.weekNumber(wk)} · hela polisen`, value: teamLine },
      { name: '🏆 Veckans topp 3', value: top.length ? top.join('\n') : 'Ingen tid ännu den här veckan.' },
    )
    .setFooter({ text: `${look.brandName(guild)} · uppdateras automatiskt`, iconURL: guild.iconURL() ?? undefined });
  if (brand.thumb) e.setThumbnail(brand.thumb);
  if (r.hours) e.addFields({ name: '🎯 Personligt veckomål', value: `${r.hours} h per person · nollställs måndag 00:00` });
  return { embeds: [...brand.topEmbeds, e], components: buttons.dutyPanel(), files: brand.files, allowedMentions: { parse: [] } };
}

// Livepanelen som bild: vem som är i tjänst, veckans tid och topp 3
async function panelPayload(guild) {
  const g = db.guild(guild.id);
  try {
    const onDuty = Object.entries(g.duty).sort((a, b) => a[1].start - b[1].start);
    // bilden visar högst 12 – hämta inget om de andra
    const people = await Promise.all(onDuty.slice(0, 12).map(async ([id, d]) => {
      const m = guild.members.cache.get(id) ?? await fetchMember(guild, id);
      return {
        name: cards.memberName(m),
        avatar: m ? await cards.loadAvatar(cards.avatarUrl(m.user)) : null,
        ms: Math.min(effective(d), cfg(g).maxHours * H),
        since: t.clock(d.start),
      };
    }));
    const wk = t.weekKey();
    const team = teamTotal(g, wk);
    const r = req(g);
    const top = await Promise.all(ranking(g, 'vecka').slice(0, 3).map(async (x) => {
      const m = guild.members.cache.get(x.id) ?? await fetchMember(guild, x.id);
      return {
        name: cards.memberName(m), avatar: m ? await cards.loadAvatar(cards.avatarUrl(m.user)) : null, ms: x.ms, live: x.live,
      };
    }));
    const png = await cards.dutyPanelCard({
      logo: await look.cardLogo(guild),
      title: 'Tjänstepanel',
      subtitle: `${look.brandName(guild)} · vecka ${t.weekNumber(wk)}${r.hours ? ` · veckomål ${r.hours} h per person` : ''}`,
      onDuty: people,
      onDutyCount: onDuty.length,
      teamMs: team.ms,
      goalMs: (r.teamHours || 0) * H,
      prevMs: teamTotal(g, t.prevWeekKey()).ms,
      passes: team.passes,
      weekLabel: `VECKA ${t.weekNumber(wk)} · HELA POLISEN${r.teamHours ? ' · LAGMÅL' : ''}`,
      top,
    });
    const e = embed(guild, onDuty.length ? COLORS.green : null)
      .setTitle(`🚓 Tjänstepanel · ${look.brandName(guild)}`)
      .setDescription([
        `${onDuty.length ? `🟢 **${onDuty.length}** i tjänst just nu` : '⚪ Ingen i tjänst just nu'} · uppdaterad <t:${t.unix(Date.now())}:R>`,
        HOW_TO,
      ].join('\n'))
      .setImage('attachment://tjanstepanel.png')
      .setFooter({ text: `${look.brandName(guild)} · uppdateras automatiskt`, iconURL: guild.iconURL() ?? undefined });
    return {
      embeds: [e], components: buttons.dutyPanel(), files: [new AttachmentBuilder(png, { name: 'tjanstepanel.png' })], allowedMentions: { parse: [] },
    };
  } catch (err) {
    console.warn('Kunde inte rita tjänstepanelen:', err.message);
    return textPanel(guild);
  }
}

// En åt gången – två tryck på Lägg upp panelen ska inte ge två paneler
const postPanel = (guild, channel) => inOrder(`panel:duty:${guild.id}`, () => doPostPanel(guild, channel));
async function doPostPanel(guild, channel) {
  const g = db.guild(guild.id);
  await removeOldPanels(guild, g.config.duty);
  await ensureBotAccess(guild, channel);
  const msg = await channel.send(await panelPayload(guild));
  g.config.duty = { ...(g.config.duty || {}), panelChannel: channel.id, panelMessageId: msg.id };
  db.save();
  return msg;
}

// Bara en uppdatering åt gången per server – annars kan en raderad panel läggas upp två gånger
const panelBusy = new Map();
function updatePanel(guild) {
  const running = panelBusy.get(guild.id);
  if (running) { running.again = true; return running.p; }
  const state = { again: false };
  state.p = (async () => {
    try {
      do { state.again = false; await doUpdatePanel(guild); } while (state.again);
    } finally { panelBusy.delete(guild.id); }
  })();
  panelBusy.set(guild.id, state);
  return state.p;
}

async function doUpdatePanel(guild) {
  const g = db.guild(guild.id);
  const { panelChannel, panelMessageId } = g.config.duty || {};
  if (!panelChannel || !panelMessageId) return;
  const ch = await fetchTextChannel(guild, panelChannel);
  if (!ch) return;
  await ensureBotAccess(guild, ch);
  // bilden ritas om varje gång, så de gamla filerna byts alltid ut
  const payload = { ...(await panelPayload(guild)), attachments: [] };
  try {
    await ch.messages.edit(panelMessageId, payload);
  } catch (err) {
    if (err.code === 10008) { // panelen raderad – lägg upp en ny (om ingen ny redan lagts upp under tiden)
      if (g.config.duty?.panelMessageId !== panelMessageId) return;
      try { await postPanel(guild, ch); } catch { /* ignorera */ }
    } else if (Date.now() - (panelWarned.get(guild.id) || 0) > 3600000) {
      panelWarned.set(guild.id, Date.now());
      console.warn(`[${guild.name}] Tjänstepanelen kunde inte uppdateras i #${ch.name}: ${err.message}`);
    }
  }
}
const panelWarned = new Map();

const panelTimers = new Map();
const panelDrawn = new Map();
// Panelen ritas om 1 s efter en ändring (flera ändringar samtidigt = en omritning), men högst var tredje sekund
function schedulePanel(guild) {
  if (panelTimers.has(guild.id)) return;
  const since = Date.now() - (panelDrawn.get(guild.id) || 0);
  panelTimers.set(guild.id, setTimeout(() => {
    panelTimers.delete(guild.id);
    panelDrawn.set(guild.id, Date.now());
    updatePanel(guild).catch(() => {});
  }, Math.min(3000, Math.max(1000, 3000 - since))));
}

// ---------- Statistik ----------

async function statsPayload(guild, user) {
  const g = db.guild(guild.id);
  const id = user.id;
  const member = user.roles?.cache ? user : await fetchMember(guild, id);
  const u = member?.user ?? user.user ?? user;
  const s = g.stats[id] ?? { total: { ms: 0, passes: 0, longest: 0 }, weeks: {}, history: [], lastOut: null };
  const d = g.duty[id];
  const goal = (req(g).hours || 0) * H;
  const rank = ranking(g, 'vecka');
  const pos = rank.findIndex((x) => x.id === id);
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const wk = t.weekKey(t.weekRef(-i));
    weeks.push({ label: `V${t.weekNumber(wk)}`, ms: (s.weeks[wk]?.ms || 0) + (i === 0 ? liveMs(g, id) : 0), current: i === 0 });
  }
  const e = statsEmbed(guild, member ?? user);
  try {
    const avatar = await cards.loadAvatar(cards.avatarUrl(u));
    const png = await cards.dutyCard({
      logo: await look.cardLogo(guild),
      name: cards.memberName(member ?? u),
      org: look.brandName(guild),
      avatar,
      onDuty: Boolean(d),
      shiftMs: d ? effective(d) : 0,
      weekMs: weekMs(g, id),
      goalMs: goal,
      weekLabel: `VECKA ${t.weekNumber(t.weekKey())}`,
      lastWeekMs: s.weeks[t.prevWeekKey()]?.ms || 0,
      monthMs: monthMs(g, id),
      totalMs: s.total.ms + liveMs(g, id),
      passes: s.total.passes,
      place: pos >= 0 ? pos + 1 : null,
      placeOf: rank.length,
      streak: streak(g, id),
      weeks,
    });
    // Bilden visar siffrorna – behåll bara status och senaste pass i texten
    const compact = embed(guild, d ? COLORS.green : null)
      .setAuthor({ name: `Tjänstekort – ${member?.displayName ?? u.username}`, iconURL: u.displayAvatarURL?.() })
      .setDescription(e.data.description ?? null)
      .setImage('attachment://tjanstekort.png');
    const last = (e.data.fields || []).find((f) => f.name === 'Senaste passen');
    if (last) compact.addFields(last);
    return { embeds: [compact], files: [new AttachmentBuilder(png, { name: 'tjanstekort.png' })], attachments: [] };
  } catch (err) {
    console.warn('Kunde inte rita tjänstekort:', err.message);
    try {
      const png = await charts.barChart(weeks.map((w) => ({ label: w.label, value: w.ms / H, highlight: w.current })), { title: 'Timmar per vecka', subtitle: 'Senaste 8 veckorna', goal: goal / H });
      e.setImage('attachment://tid.png');
      return { embeds: [e], files: [new AttachmentBuilder(png, { name: 'tid.png' })] };
    } catch { return { embeds: [e] }; }
  }
}

function statsEmbed(guild, user) {
  const g = db.guild(guild.id);
  const id = user.id;
  const s = g.stats[id] ?? { total: { ms: 0, passes: 0, longest: 0 }, weeks: {}, history: [], lastOut: null };
  const d = g.duty[id];
  const wk = t.weekKey();
  const week = weekMs(g, id);
  const weekPasses = s.weeks[wk]?.passes || 0;
  const last = s.weeks[t.prevWeekKey()] || { ms: 0, passes: 0 };
  const total = s.total.ms + liveMs(g, id);
  const r = req(g);
  const name = user.displayName ?? user.username;

  let status = '⚪ Inte i tjänst';
  if (d) status = `🟢 I tjänst sedan <t:${t.unix(d.start)}:t> · passet hittills **${t.formatDuration(effective(d))}**`;
  else if (s.lastOut) status += ` · senast i tjänst <t:${t.unix(s.lastOut)}:R>`;

  const rank = ranking(g, 'vecka');
  const pos = rank.findIndex((x) => x.id === id);

  const e = embed(guild, d ? COLORS.green : null)
    .setAuthor({ name: `Tjänstetid – ${name}`, iconURL: user.displayAvatarURL?.() })
    .setDescription(status);

  let weekValue = `**${t.formatDuration(week)}** · ${weekPasses} pass`;
  if (r.hours) {
    const left = r.hours * H - week;
    weekValue += `\n${bar(week / (r.hours * H))}\n${left > 0 ? `${t.formatDuration(left)} kvar till målet ${r.hours} h` : `✅ Veckomålet ${r.hours} h är klart!`}`;
  }
  e.addFields(
    { name: `📅 Vecka ${t.weekNumber(wk)}`, value: weekValue },
    { name: 'Förra veckan', value: `${t.formatDuration(last.ms)} · ${last.passes} pass`, inline: true },
    { name: 'Denna månad', value: t.formatDuration(monthMs(g, id)), inline: true },
    { name: 'Totalt', value: `${t.formatDuration(total)} · ${s.total.passes} pass`, inline: true },
    { name: 'Placering', value: pos >= 0 ? `#${pos + 1} av ${rank.length} denna vecka` : 'Ingen tid denna vecka', inline: true },
    { name: 'Snitt per pass', value: s.total.passes ? t.formatDuration(s.total.ms / s.total.passes) : '–', inline: true },
    { name: 'Längsta pass', value: s.total.longest ? t.formatDuration(s.total.longest) : '–', inline: true },
  );
  const st = streak(g, id);
  e.addFields({ name: 'Svit', value: st ? `🔥 ${st} ${st === 1 ? 'vecka' : 'veckor'} i rad med klarat mål` : '–', inline: true });
  const hist = s.history.slice(0, 5).map((p) => `• <t:${t.unix(p.start)}:d> <t:${t.unix(p.start)}:t>–<t:${t.unix(p.end)}:t> · ${t.formatDuration(p.ms)}${p.added ? ' ✏️' : ''}`);
  if (hist.length) e.addFields({ name: 'Senaste passen', value: hist.join('\n') });
  return e;
}

function leaderboardText(guild, period = 'vecka', viewerId = null) {
  const g = db.guild(guild.id);
  const rows = ranking(g, period);
  const lines = rows.slice(0, 15).map((r, i) => `${MEDALS[i] ?? `**${i + 1}.**`} <@${r.id}> · ${t.formatDuration(r.ms)} · ${r.passes} pass${r.live ? ' 🟢' : ''}`);
  const pos = viewerId ? rows.findIndex((r) => r.id === viewerId) : -1;
  if (pos >= 15) lines.push(`\n**Du:** #${pos + 1} · ${t.formatDuration(rows[pos].ms)}`);
  return { rows, lines, pos };
}

function periodTitle(period) {
  const wk = period === 'forra' ? t.prevWeekKey() : t.weekKey();
  return period === 'totalt' ? 'Topplista · totalt' : `Topplista · vecka ${t.weekNumber(wk)}`;
}

async function leaderboardImage(guild, period, viewerId = null, limit = 10) {
  const { rows, pos } = leaderboardText(guild, period, viewerId);
  const top = rows.slice(0, limit);
  const members = await Promise.all(top.map((r) => fetchMember(guild, r.id)));
  const avatars = await Promise.all(members.map((m) => (m ? cards.loadAvatar(cards.avatarUrl(m.user)) : null)));
  let subtitle = look.brandName(guild);
  if (period !== 'totalt') {
    const range = t.weekRange(period === 'forra' ? t.weekRef(-1) : new Date());
    subtitle += ` · ${t.shortDate(range.from)} – ${t.shortDate(range.to)}`;
  }
  const you = pos >= limit ? { place: pos + 1, ms: rows[pos].ms } : null;
  return cards.leaderboardCard(top.map((r, i) => ({
    name: cards.memberName(members[i]), avatar: avatars[i], ms: r.ms, passes: r.passes, live: r.live,
  })), {
    title: periodTitle(period), subtitle, you, logo: await look.cardLogo(guild),
  });
}

async function leaderboardPayload(guild, period = 'vecka', viewerId = null) {
  const { lines, pos, rows } = leaderboardText(guild, period, viewerId);
  const e = embed(guild, COLORS.gold).setTitle(`🏆 ${periodTitle(period)}`)
    .setFooter({ text: `${look.brandName(guild)} · 🟢 = i tjänst nu`, iconURL: guild.iconURL() ?? undefined });
  try {
    const png = await leaderboardImage(guild, period, viewerId);
    e.setImage('attachment://topplista.png')
      .setDescription(pos >= 0 ? `Din placering: **#${pos + 1}** av ${rows.length} · ${t.formatDuration(rows[pos].ms)}` : (rows.length ? 'Du har ingen tid under perioden ännu.' : 'Ingen har stämplat in under perioden ännu.'));
    return { embeds: [e], files: [new AttachmentBuilder(png, { name: 'topplista.png' })], attachments: [], components: buttons.topPage(period), allowedMentions: { parse: [] } };
  } catch (err) {
    console.warn('Kunde inte rita topplista:', err.message);
    e.setDescription(lines.length ? lines.join('\n') : 'Ingen har stämplat in under perioden ännu.');
    return { embeds: [e], files: [], attachments: [], components: buttons.topPage(period), allowedMentions: { parse: [] } };
  }
}

function statusEmbed(guild) {
  const g = db.guild(guild.id);
  const list = Object.entries(g.duty).sort((a, b) => a[1].start - b[1].start);
  return embed(guild, COLORS.green)
    .setTitle(`🚓 I tjänst just nu · ${list.length}`)
    .setDescription(fit(list.map(([id, d]) => `🟢 <@${id}> · ${t.formatDuration(effective(d))} (sedan <t:${t.unix(d.start)}:t>)`), 4000, 'Ingen är i tjänst just nu.'));
}

function historyEmbed(guild, user) {
  const g = db.guild(guild.id);
  const s = g.stats[user.id];
  const d = g.duty[user.id];
  const lines = (s?.history || []).slice(0, 20).map((p) => `• <t:${t.unix(p.start)}:d> <t:${t.unix(p.start)}:t>–<t:${t.unix(p.end)}:t> · **${t.formatDuration(p.ms)}**${p.added ? ' ✏️' : ''}`);
  const head = [];
  if (d) head.push(`🟢 **Pågående pass** sedan <t:${t.unix(d.start)}:t> · ${t.formatDuration(effective(d))}`);
  if (s?.total.passes) head.push(`Totalt **${s.total.passes} pass** · ${t.formatDuration(s.total.ms)} · längsta ${t.formatDuration(s.total.longest)}`);
  return embed(guild)
    .setTitle(`🗂️ Passhistorik – ${user.displayName ?? user.username}`)
    .setDescription([...head, head.length ? '' : null, lines.length ? lines.join('\n') : 'Inga avslutade pass ännu.'].filter((x) => x !== null).join('\n').slice(0, 4000));
}

// ---------- Påminnelse att stämpla ut ----------
// Var X:e timme (00, 02, 04 … med 2 h) pingas tjänstrollen – bara när någon är i tjänst.

const sendOutReminder = (guild, g) => inOrder(`påminnelse:${guild.id}`, () => doSendOutReminder(guild, g));
async function doSendOutReminder(guild, g) {
  const c = cfg(g);
  const channelId = c.remindChannel || c.panelChannel;
  if (!channelId) return { ok: false, error: 'Ingen kanal är vald för påminnelsen.' };
  const role = c.role && guild.roles.cache.get(c.role);
  // Rollen måste gå att pinga (boten har inte "Nämn @everyone"). Den öppnas bara medan påminnelsen skickas,
  // så att inte vem som helst på servern kan pinga alla i tjänst.
  let opened = false;
  if (role && !role.mentionable && !guild.members.me?.permissions.has(PermissionFlagsBits.MentionEveryone) && !roleProblem(guild, role.id)) {
    g.pingOpen = role.id; // skrivs upp, så att rollen stängs igen även om boten startas om mitt i
    db.save();
    opened = await role.setMentionable(true, 'IBRP Polisbot: påminnelsen att stämpla ut pingar rollen').then(() => true, (err) => {
      console.warn(`[${guild.name}] Kunde inte göra ${role.name} pingbar: ${err.message}`);
      if (typeof err.code === 'number') delete g.pingOpen; // Discord sa nej, så den är inte öppnad (vid nätfel är det inte säkert)
      return false;
    });
  }
  const pingable = !role || opened || role.mentionable || guild.members.me?.permissions.has(PermissionFlagsBits.MentionEveryone);
  // Ta bort förra påminnelsen så att kanalen inte fylls
  if (g.remindMsg?.messageId) {
    const old = await fetchTextChannel(guild, g.remindMsg.channelId);
    await old?.messages.delete(g.remindMsg.messageId).catch(() => {});
    g.remindMsg = null;
  }
  const text = `${(c.remindText || REMIND_TEXT).trim()}${role ? ` ${role}` : ''}`;
  const res = await sendFirst(guild, [channelId], {
    content: text.slice(0, 2000), components: [buttons.quick('out', 'page')], allowedMentions: { roles: role ? [role.id] : [] },
  });
  await closePing(guild, g);
  if (!res.msg) {
    const why = res.problems.map((x) => x.why).join('; ');
    console.warn(`[${guild.name}] Påminnelsen att stämpla ut gick inte: ${why}`);
    return { ok: false, error: `Påminnelsen kunde inte skickas i <#${channelId}> (${why}).` };
  }
  g.remindMsg = { channelId: res.channelId, messageId: res.msg.id };
  db.save();
  return { ok: true, channelId: res.channelId, warn: pingable ? null : `${role} går inte att pinga – boten kan inte ändra rollen. Slå på **Tillåt att alla @nämner den här rollen** på rollen, eller dra botens roll ovanför den.` };
}

// Ingen annan ska kunna pinga alla i tjänst när påminnelsen är skickad. Går det inte provar boten igen varje minut.
async function closePing(guild, g) {
  if (!g.pingOpen) return;
  const role = guild.roles.cache.get(g.pingOpen);
  // (role.mentionable går inte att lita på här: Discord berättar om ändringen först en stund efteråt)
  if (role && (roleProblem(guild, role.id) || !(await role.setMentionable(false, 'IBRP Polisbot: påminnelsen är skickad').then(() => true, () => false)))) return;
  delete g.pingOpen;
  db.save();
}

async function remindTick(guild, g) {
  if (g.pingOpen) await inOrder(`påminnelse:${guild.id}`, () => closePing(guild, g));
  const every = Number(cfg(g).remindEvery) || 0;
  if (!every) return;
  const slot = `${t.todayStr()}:${Math.floor(t.parts().h / every)}`;
  if (g.remindSlot === slot) return;
  const first = !g.remindSlot;
  g.remindSlot = slot;
  db.save();
  if (first || !Object.keys(g.duty).length) return; // inte direkt efter start, och bara när någon är i tjänst
  await sendOutReminder(guild, g);
}

// ---------- Schemaläggare (varje minut) ----------

let panelTick = 0;
async function tick(client) {
  const now = Date.now();
  panelTick++;
  for (const guildId of db.allGuildIds()) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild || guild.available === false) continue; // inte med längre, eller Discord har problem med servern
    const g = db.guild(guildId);
    const c = cfg(g);
    await inParallel(Object.entries(g.duty), 5, async ([userId, d]) => {
      // ett fel för en person (t.ex. Discord strular) ska inte stoppa kollen av de andra
      try { await tickDuty(guild, g, c, userId, d, now); await giveMissingRole(guild, g, userId, d, now); } catch (err) { console.warn(`[${guild.name}] Tjänstekollen för ${userId}: ${err.message}`); }
    });
    await retryRoles(guild, g).catch((err) => console.warn(`[${guild.name}] Roller: ${err.message}`));
    await remindTick(guild, g).catch((err) => console.warn(`[${guild.name}] Påminnelsen att stämpla ut: ${err.message}`));
    // Bilden ritas om var 5:e minut när någon är i tjänst, annars var 30:e minut
    if (panelTick % (Object.keys(g.duty).length ? 5 : 30) === 0) await updatePanel(guild).catch(() => {});
  }
}

// Roller som inte gick att ge/ta bort förut – försök igen om det fortfarande ska vara så.
// Ger upp efter 120 försök (två timmar när boten är igång) – räknas i försök, inte tid, så att en avstängd bot inte gör att det glöms.
async function retryRoles(guild, g) {
  if (!g.roleRetry?.length) return;
  for (const x of [...g.roleRetry]) {
    if (!g.roleRetry.includes(x)) continue; // ersatt av något nyare under tiden
    // bara den som är klar tas bort – andra kan ha köats medan boten väntade på Discord
    if (await retryRole(guild, g, x)) g.roleRetry = g.roleRetry.filter((y) => y !== x);
  }
  db.save();
}

// Returnerar true när raden är klar (lyckades, inte aktuell längre eller gav upp)
async function retryRole(guild, g, x) {
  const today = t.todayStr();
  if (!guild.roles.cache.has(x.roleId)) return true;
  if (x.kind === 'gammal') { // en roll som bytts ut ska bort – om den inte används till något igen
    const c = g.config;
    if ([c.duty?.role, c.inactivity?.role, c.req?.role, c.welcome?.role, ...(c.managerRoles || [])].includes(x.roleId)) return true;
  } else if (x.kind === 'duty' || x.kind === 'inact') {
    const shouldHave = x.kind === 'duty' ? Boolean(g.duty[x.userId]) : lazyInactivity().inactiveDuring(g, x.userId, today, today, true);
    if (shouldHave !== x.want) return true;
  } else if (x.kind === 'start') { // startrollen till en ny medlem
    if (g.config.welcome?.disabled || g.config.welcome?.role !== x.roleId) return true;
  } else return true; // Veckans polis finns inte längre
  if (roleProblem(guild, x.roleId)) return false; // t.ex. saknar boten Hantera roller: vänta tills det är fixat
  x.tries = (x.tries || 0) + 1;
  if (x.tries > 120) { console.warn(`[${guild.name}] Gav upp att ${x.want ? 'ge' : 'ta bort'} rollen ${x.roleId} för ${x.userId}.`); return true; }
  const member = guild.members.cache.get(x.userId) ?? await guild.members.fetch(x.userId).catch((err) => (err.code === 10007 ? 'gone' : null));
  if (member === 'gone') return true; // har lämnat servern
  if (!member) return false; // Discord svarade inte – försök igen nästa minut
  return x.want ? addRole(member, x.roleId, 'Försöker igen') : removeRole(member, x.roleId, 'Försöker igen');
}

// I tjänst men utan tjänstrollen (t.ex. låg botens roll för lågt när hen stämplade in)? Ge den så fort det går – högst 5 försök per pass.
async function giveMissingRole(guild, g, userId, d, now) {
  const roleId = cfg(g).role;
  if (g.duty[userId] !== d || !roleId || now - d.start < 120000 || (d.roleTries || 0) >= 5) return;
  if (g.roleRetry?.some((x) => x.userId === userId && x.roleId === roleId) || roleProblem(guild, roleId)) return;
  const member = await fetchMember(guild, userId);
  if (!member || member.roles.cache.has(roleId)) return;
  d.roleTries = (d.roleTries || 0) + 1;
  await addRole(member, roleId, 'Är i tjänst');
  db.save();
}

// Byttes tjänstrollen eller inaktiv-rollen? De som ska ha den just nu får den nya och blir av med den gamla.
// Ett byte i taget – byter man två gånger snabbt ska alla ändå hamna på den sista rollen.
const moveRole = (guild, use, oldId) => inOrder(`rollbyte:${guild.id}`, () => doMoveRole(guild, use, oldId));
async function doMoveRole(guild, use, oldId) {
  const g = db.guild(guild.id);
  const newId = g.config[use]?.role ?? null;
  if (oldId === newId) return;
  const kind = use === 'duty' ? 'duty' : 'inact';
  const today = t.todayStr();
  const recs = Object.values(g.inactivity).filter((r) => r.status === 'approved' && r.from <= today && r.to >= today);
  const ids = use === 'duty' ? Object.keys(g.duty) : [...new Set(recs.map((r) => r.userId))];
  const c = g.config;
  // den gamla rollen rörs inte om den används till något annat (t.ex. polisrollen valdes av misstag)
  const other = [c.req?.role, c.welcome?.role, c.duty?.role, c.inactivity?.role, ...(c.managerRoles || [])];
  const takeOld = oldId && guild.roles.cache.has(oldId) && !other.includes(oldId);
  const giveNew = newId && !roleProblem(guild, newId);
  // alla skrivs upp först, så att ingen glöms om boten startas om mitt i bytet
  for (const userId of ids) {
    if (giveNew) queueRole(g, userId, newId, true, kind);
    if (takeOld) queueRole(g, userId, oldId, false, 'gammal');
  }
  if (use === 'inactivity') for (const r of recs) r.roleGiven = Boolean(giveNew);
  db.save();
  await inParallel(ids, 5, async (userId) => {
    if (giveNew) await setRole(guild, g, userId, newId, true, kind, 'Rollen byttes', () => use !== 'duty' || Boolean(g.duty[userId]));
    if (takeOld) await setRole(guild, g, userId, oldId, false, 'gammal', 'Rollen byttes');
  });
}

// Vid start, efter ett längre avbrott och en gång om dagen: vad har hänt som boten inte fick veta?
// Vilka har lämnat (eller kommit tillbaka), och har någon fel roll? Returnerar false om det inte gick att ta reda på än.
async function syncLeft(guild) {
  const g = db.guild(guild.id);
  const ids = new Set([...Object.keys(g.stats), ...Object.keys(g.duty)]);
  const away = Object.values(g.inactivity).filter((r) => r.status === 'approved' && r.roleGiven);
  if (!ids.size && !away.length && !managerUsers(g).length) return true;
  // är listan inte komplett rörs inget
  if (!(await fetchAllMembers(guild)) || guild.members.cache.size < guild.memberCount * 0.95) return false;
  const gone = new Set();
  await inParallel([...ids, ...managerUsers(g)].filter((id) => !guild.members.cache.has(id) && !(g.stats[id]?.left && !g.duty[id])), 3, async (id) => {
    if (await hasLeft(guild, id)) gone.add(id);
  });
  for (const id of ids) {
    if (guild.members.cache.has(id)) { if (g.stats[id]) delete g.stats[id].left; continue; }
    if (!gone.has(id)) continue; // har redan markerats, eller så är det inte säkert
    if (g.duty[id]) await clockOut(guild, id, { reason: 'left' });
    else g.stats[id].left ??= Date.now();
  }
  await require('./leaders').onLeave(guild, [...gone]);
  // rollerna försvinner när man lämnar servern: den som är inaktiv får rollen igen när hen är tillbaka
  const inactRole = g.config.inactivity?.role;
  for (const r of away) if (!guild.members.cache.get(r.userId)?.roles.cache.has(inactRole)) r.roleGiven = false;
  db.save();
  // den som stämplat i boten förut och har tjänstrollen kvar fast hen inte är i tjänst blir av med den
  const { role } = cfg(g);
  const stale = roleProblem(guild, role) ? [] : [...guild.roles.cache.get(role).members.keys()].filter((id) => g.stats[id] && !g.duty[id]);
  await inParallel(stale, 2, (id) => (g.duty[id] ? null : setRole(guild, g, id, role, false, 'duty', 'Är inte i tjänst', () => !g.duty[id])));
  return true;
}

// Sedan när har folk kunnat svara? (Infinity medan boten är utan anslutning: då stämplas ingen ut för att hen inte svarat)
let onlineSince = 0;
const setOnlineSince = (ms) => { onlineSince = ms; };

async function tickDuty(guild, g, c, userId, d, now) {
  if (g.duty[userId] !== d) return; // stämplade ut (eller in igen) medan de andra kollades
  if (d.pauseStart) { // pass som var pausat när boten uppdaterades (paus finns inte längre) – fortsätt passet
    d.pausedMs = (d.pausedMs || 0) + Math.max(0, now - d.pauseStart);
    d.pauseStart = null;
    d.confirmedAt = now;
    db.save();
  }
  // (var boten avstängd kunde ingen svara – då räknas de 15 minuterna från att den startade)
  if (d.check && now - Math.max(d.check.sentAt, onlineSince) >= CHECK_REPLY_MIN * 60000) {
    await clockOut(guild, userId, { reason: 'check', endAt: d.check.sentAt });
  } else if (effective(d, now) >= c.maxHours * H) {
    await clockOut(guild, userId, { reason: 'max' });
    await notify(guild, userId, `⏱️ Du stämplades ut i **${guild.name}** efter ${c.maxHours} h, som är maxlängden för ett pass.`);
  } else if (c.checkHours && !d.check && now - d.confirmedAt >= c.checkHours * H && now >= (d.askAgain || 0)) {
    await sendCheck(guild, g, userId);
  }
}

async function notify(guild, userId, text) {
  const member = await fetchMember(guild, userId);
  await member?.send(text).catch(() => {});
}

// ---------- Interaktioner ----------

// Varje flik på Min sida. update = knappen sitter i ett privat svar, så samma meddelande byts ut (annars kommer ett nytt).
// Discord får svar direkt, sedan ritas bilden.
async function showPage(interaction, update, build) {
  if (update) await interaction.deferUpdate(); else await interaction.deferReply({ flags: EPHEMERAL });
  return interaction.editReply({
    content: null, files: [], attachments: [], allowedMentions: { parse: [] }, ...(await build(interaction.guild, db.guild(interaction.guild.id))),
  });
}

// Min tid: tjänstekortet
const showMe = (interaction, update) => showPage(interaction, update, async (guild, g) => ({
  ...(await statsPayload(guild, interaction.member)), components: buttons.myPage(g, interaction.user.id, 'me'),
}));

// Topplistan och statistiken delar flikrad
const showTop = (interaction, update, tab = 'vecka') => showPage(interaction, update, (guild) => (tab === 'stats'
  ? require('./stats').payload(guild)
  : leaderboardPayload(guild, tab, interaction.user.id)));

// Mina pass: de senaste 20 passen och summeringen. Ingen bild, så den visas direkt.
function showHistory(interaction, update) {
  const g = db.guild(interaction.guild.id);
  const payload = {
    content: null, embeds: [historyEmbed(interaction.guild, interaction.member)], components: buttons.myPage(g, interaction.user.id, 'hist'), allowedMentions: { parse: [] },
  };
  if (update) return interaction.update({ ...payload, attachments: [] });
  return interaction.reply({ ...payload, flags: EPHEMERAL });
}

// duty:<vad>[:u]
async function handleButton(interaction) {
  const [, action, flag] = interaction.customId.split(':');
  const update = flag === 'u';
  const { guild } = interaction;
  switch (action) {
    case 'in': return answer(interaction, await clockIn(guild, interaction.member, { fast: true }), { update });
    case 'out': return answer(interaction, await clockOut(guild, interaction.user.id, { fast: true }), { update });
    case 'me': return showMe(interaction, update);
    case 'hist': return showHistory(interaction, update);
    case 'top': return showTop(interaction, update);
    case 'stats': return showTop(interaction, update, 'stats'); // under gamla rapporter
    // knappar från äldre versioner (enheter och paus finns inte längre)
    case 'go': case 'goselect': return answer(interaction, await clockIn(guild, interaction.member, { fast: true }));
    case 'unit': return answer(interaction, await clockIn(guild, interaction.member, { fast: true }), { update: true });
    case 'pause':
      return interaction.reply({
        content: 'Paus finns inte längre. Gå ur tjänst när du slutar och i tjänst igen när du är tillbaka.', components: buttons.myPage(db.guild(guild.id), interaction.user.id), flags: EPHEMERAL,
      });
    default: return null;
  }
}

// lb:vecka / lb:forra / lb:totalt / lb:stats
async function handleLeaderboardButton(interaction) {
  const tab = interaction.customId.split(':')[1];
  return ['vecka', 'forra', 'totalt', 'stats'].includes(tab) ? showTop(interaction, true, tab) : null;
}

async function handleTjanst(interaction) {
  const sub = interaction.options.getSubcommand();
  const { guild } = interaction;
  if (sub === 'status') return interaction.reply({ embeds: [statusEmbed(guild)], allowedMentions: { parse: [] } });
  if (sub === 'in') return answer(interaction, await clockIn(guild, interaction.member, { fast: true }));
  if (sub === 'ut') return answer(interaction, await clockOut(guild, interaction.user.id, { fast: true }));
  if (sub === 'paus') return interaction.reply({ content: 'Paus finns inte längre.', flags: EPHEMERAL });
  if (sub === 'min-tid') return showMe(interaction, false);
  return null;
}

// Ledningen lägger till eller drar av minuter den här veckan. Returnerar texten att svara med.
async function adjustMinutes(guild, by, userId, minutes, why) {
  const g = db.guild(guild.id);
  const done = Math.round(adjust(g, userId, minutes * 60000) / 60000);
  db.save();
  schedulePanel(guild);
  const sign = done > 0 ? '+' : '';
  const capped = done !== minutes ? ` (det fanns bara ${-done} min att ta bort den här veckan)` : '';
  await log(guild, g, COLORS.gold, `✏️ ${by} justerade <@${userId}>s tid med **${sign}${done} min** (vecka ${t.weekNumber(t.weekKey())}).\nAnledning: ${why}`);
  return `✅ <@${userId}> fick **${sign}${done} min** denna vecka${capped}.`;
}

async function handleAktivitet(interaction, report) {
  const g = db.guild(interaction.guild.id);
  const sub = interaction.options.getSubcommand();
  const { guild } = interaction;

  if (sub === 'topplista') return showTop(interaction, false, interaction.options.getString('period') ?? 'vecka');
  if (sub === 'statistik') return showTop(interaction, false, 'stats');
  if (sub === 'person') {
    const user = interaction.options.getUser('medlem');
    // ledningen får knapparna för att ändra tid och pass direkt
    return showPage(interaction, false, async () => (isManager(interaction.member, g)
      ? require('./lead').personPayload(guild, user.id, '', user)
      : statsPayload(guild, (await fetchMember(guild, user.id)) ?? user)));
  }

  if (!isManager(interaction.member, g)) {
    return interaction.reply({ content: '⛔ Det här kan bara ledningen göra.', flags: EPHEMERAL });
  }
  if (sub === 'inaktiva') {
    await interaction.deferReply({ flags: EPHEMERAL });
    return interaction.editReply(await require('./watch').listPayload(guild));
  }
  if (sub === 'historik') {
    const user = interaction.options.getUser('medlem');
    await interaction.deferReply({ flags: EPHEMERAL });
    return interaction.editReply(await require('./passes').historyPayload(guild, user.id));
  }
  if (sub === 'rapport') {
    const period = interaction.options.getString('period') ?? 'vecka';
    await interaction.deferReply({ flags: EPHEMERAL });
    if (interaction.options.getBoolean('skicka')) {
      const r = await report.sendReport(guild, period);
      return interaction.editReply({ content: r.ok ? `✅ Rapporten skickades i <#${r.channelId}>.${r.error ? `\n⚠️ ${r.error}` : ''}` : `❌ ${r.error}`, allowedMentions: { parse: [] } });
    }
    return interaction.editReply(await report.buildReport(guild, period));
  }
  if (sub === 'justera') {
    const user = interaction.options.getUser('medlem');
    const minutes = interaction.options.getInteger('minuter');
    const why = interaction.options.getString('anledning') ?? 'Ingen anledning angiven';
    await interaction.deferReply({ flags: EPHEMERAL });
    return interaction.editReply({ content: await adjustMinutes(guild, interaction.user, user.id, minutes, why), allowedMentions: { parse: [] } });
  }
  if (sub === 'lägg-till-pass') return require('./passes').handleAddSlash(interaction);
  if (sub === 'stämpla-ut') {
    const user = interaction.options.getUser('medlem');
    await interaction.deferReply({ flags: EPHEMERAL });
    const r = await clockOut(guild, user.id, { by: interaction.user });
    return interaction.editReply({ content: r.ok ? `✅ <@${user.id}> är utstämplad (${t.formatDuration(r.ms)}).` : `<@${user.id}> är inte i tjänst.`, allowedMentions: { parse: [] } });
  }
  return null;
}

module.exports = {
  DEFAULTS, H, cfg, effective, ranking, teamTotal, weekMs, monthMs, streak, userStats, record, unrecord, adjust, log, historyEmbed,
  clockIn, clockOut, ensureDutyRole, adjustMinutes, statusEmbed, panelPayload, postPanel, updatePanel, schedulePanel,
  statsEmbed, statsPayload, dayHours, leaderboardPayload, leaderboardImage, tick, handleButton, handleLeaderboardButton, handleStill,
  handleTjanst, handleAktivitet, sendCheck, sendOutReminder, remindTick, REMIND_TEXT, moveRole, syncLeft, setOnlineSince,
};
