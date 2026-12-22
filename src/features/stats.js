// Statistik för hela polisen (/aktivitet statistik) och månadsrapporten den 1:a varje månad
const { AttachmentBuilder } = require('discord.js');
const buttons = require('../buttons');
const db = require('../db');
const cards = require('../cards');
const look = require('../look');
const t = require('../time');
const {
  COLORS, embed, fetchMember, fit, sendFirst, shrinkEmbeds,
} = require('../util');
const activity = require('./activity');

const H = 3600000;
const MEDALS = ['🥇', '🥈', '🥉'];
const WEEKDAYS = ['Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör', 'Sön'];

const live = (g, id) => (g.duty[id] ? Math.min(activity.effective(g.duty[id]), activity.cfg(g).maxHours * H) : 0);

// Tid per person under en månad ("2026-12"), störst först: [{ id, ms, live }]
function monthRanking(g, key = t.monthKey()) {
  const current = key === t.monthKey();
  const rows = [];
  const ids = new Set([...Object.keys(g.stats), ...(current ? Object.keys(g.duty) : [])]);
  for (const id of ids) {
    if (g.stats[id]?.left && !g.duty[id]) continue; // har lämnat servern
    let ms = 0;
    for (const [day, v] of Object.entries(g.stats[id]?.days || {})) if (day.startsWith(key)) ms += v;
    const isLive = current && Boolean(g.duty[id]);
    if (isLive) ms += live(g, id);
    if (ms > 0) rows.push({ id, ms, live: isLive });
  }
  return rows.sort((a, b) => b.ms - a.ms);
}

// Hela polisens tid under en månad – även de som lämnat servern (precis som i veckorapporten och staplarna)
function monthTotal(g, key = t.monthKey()) {
  let ms = 0;
  for (const s of Object.values(g.stats)) for (const [day, v] of Object.entries(s.days || {})) if (day.startsWith(key)) ms += v;
  if (key === t.monthKey()) for (const id of Object.keys(g.duty)) ms += live(g, id);
  return ms;
}

// Tid per dag i en månad för hela polisen: [{ day, ms }]
function monthDays(g, key) {
  const out = [];
  const today = t.todayStr();
  for (let i = 1; i <= t.monthDays(key); i++) {
    const day = `${key}-${String(i).padStart(2, '0')}`;
    let ms = 0;
    for (const s of Object.values(g.stats)) ms += s.days?.[day] || 0;
    if (day === today) for (const id of Object.keys(g.duty)) ms += live(g, id);
    out.push({ day, ms });
  }
  return out;
}

// Allt som behövs till statistikkortet
function collect(g) {
  const now = Date.now();
  const ids = new Set([...Object.keys(g.stats), ...Object.keys(g.duty)]);
  let totalMs = 0; let totalPasses = 0;
  const best = {
    longest: null, week: null, passes: null, total: null,
  };
  const better = (key, id, value, extra) => {
    if (value > 0 && (!best[key] || value > best[key].value)) best[key] = { id, value, ...extra };
  };
  // tiden från dem som lämnat för länge sedan (städas bort, men summan finns kvar)
  totalMs += g.archive?.ms || 0;
  totalPasses += g.archive?.passes || 0;
  const curWk = t.weekKey();
  const since30 = t.addDays(t.todayStr(), -29);
  let active30 = 0;
  for (const id of ids) {
    const s = g.stats[id];
    const l = live(g, id);
    // den som lämnat servern räknas i totalen men kan inte ha rekord (namnet går inte att visa)
    const gone = s?.left && !g.duty[id];
    const tot = (s?.total.ms || 0) + l;
    totalMs += tot;
    totalPasses += s?.total.passes || 0;
    if (!gone) {
      better('total', id, tot);
      better('passes', id, s?.total.passes || 0);
      better('longest', id, Math.max(s?.total.longest || 0, l));
      for (const [wk, w] of Object.entries(s?.weeks || {})) better('week', id, w.ms + (wk === curWk ? l : 0), { wk });
      if (!s?.weeks[curWk] && l) better('week', id, l, { wk: curWk });
    }
    const recent = g.duty[id] || (s?.lastOut && s.lastOut >= now - 30 * t.DAY)
      || Object.entries(s?.days || {}).some(([day, v]) => v > 0 && day >= since30);
    if (recent && !gone) active30++;
  }
  const weeks = [];
  for (let i = 7; i >= 0; i--) {
    const wk = t.weekKey(t.weekRef(-i));
    weeks.push({ label: `V${t.weekNumber(wk)}`, ms: activity.teamTotal(g, wk).ms, current: i === 0 });
  }
  // Veckodagar de senaste 8 veckorna
  const weekdays = WEEKDAYS.map((label) => ({ label, ms: 0 }));
  const from = t.addDays(t.todayStr(), -55);
  for (const s of Object.values(g.stats)) {
    for (const [day, v] of Object.entries(s.days || {})) {
      if (day < from) continue;
      const [y, m, d] = day.split('-').map(Number);
      const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
      weekdays[wd - 1].ms += v;
    }
  }
  weekdays[t.weekday() - 1].ms += Object.keys(g.duty).reduce((sum, id) => sum + live(g, id), 0);
  const month = monthTotal(g);
  return {
    totalMs, totalPasses, best, weeks, weekdays, month, active30, onDuty: Object.keys(g.duty).length,
  };
}

async function nameOf(guild, id) {
  const m = guild.members.cache.get(id) ?? await fetchMember(guild, id);
  return cards.memberName(m);
}

// /aktivitet statistik och fliken 📈 Statistik i topplistan
async function payload(guild) {
  const g = db.guild(guild.id);
  const d = collect(g);
  const monthLabel = t.monthName(t.monthKey());
  const recs = [
    ['longest', 'LÄNGSTA PASS', (b) => t.formatDuration(b.value)],
    ['week', 'MEST PÅ EN VECKA', (b) => t.formatDuration(b.value)],
    ['passes', 'FLEST PASS TOTALT', (b) => `${b.value} pass`],
    ['total', 'MEST TID TOTALT', (b) => t.formatDuration(b.value)],
  ];
  const records = [];
  const lines = [];
  for (const [key, label, fmt] of recs) {
    const b = d.best[key];
    if (!b) continue;
    const name = await nameOf(guild, b.id);
    records.push({ label, name: b.wk ? `${name} · V${t.weekNumber(b.wk)}` : name, value: fmt(b) });
    lines.push(`**${label.charAt(0)}${label.slice(1).toLowerCase()}:** <@${b.id}> · ${fmt(b)}${b.wk ? ` (vecka ${t.weekNumber(b.wk)})` : ''}`);
  }
  const avg = d.totalPasses ? d.totalMs / d.totalPasses : 0;
  const e = embed(guild, COLORS.gold)
    .setTitle(`📈 Statistik · ${look.brandName(guild)}`)
    .setDescription([
      `**${monthLabel.charAt(0).toUpperCase()}${monthLabel.slice(1)}:** ${t.formatDuration(d.month)}`,
      `**Totalt:** ${t.formatDuration(d.totalMs)} · ${d.totalPasses} pass · snitt ${avg ? t.formatDuration(avg) : '–'} per pass`,
      `**Aktiva senaste 30 dagarna:** ${d.active30} · **i tjänst nu:** ${d.onDuty}`,
      lines.length ? `\n🏅 **Rekord**\n${lines.join('\n')}` : '\nIngen har stämplat in ännu.',
    ].join('\n'))
    .setFooter({ text: `${look.brandName(guild)} · veckodagarna räknas på de senaste 8 veckorna`, iconURL: guild.iconURL() ?? undefined });
  try {
    const png = await cards.statsCard({
      logo: await look.cardLogo(guild),
      title: 'Statistik',
      subtitle: `${look.brandName(guild)} · uppdaterad ${t.shortDate(t.todayStr())} ${t.clock(Date.now())}`,
      tiles: [
        [monthLabel.split(' ')[0].toUpperCase(), cards.fmtH(d.month)],
        ['AKTIVA 30 DAGAR', `${d.active30} st`],
        ['SNITT PER PASS', avg ? cards.fmtH(avg) : '–'],
        ['TOTALT', cards.fmtH(d.totalMs)],
      ],
      weeks: d.weeks,
      records,
      weekdays: d.weekdays,
    });
    e.setImage('attachment://statistik.png');
    return { embeds: [e], files: [new AttachmentBuilder(png, { name: 'statistik.png' })], attachments: [], components: buttons.topPage('stats'), allowedMentions: { parse: [] } };
  } catch (err) {
    console.warn('Kunde inte rita statistikkortet:', err.message);
    return { embeds: [e], files: [], attachments: [], components: buttons.topPage('stats'), allowedMentions: { parse: [] } };
  }
}

// ---------- Månadsrapport ----------

async function buildMonthReport(guild, key = t.prevMonth()) {
  const g = db.guild(guild.id);
  const rows = monthRanking(g, key);
  const teamMs = monthTotal(g, key);
  const prevMs = monthTotal(g, t.prevMonth(key));
  const avgMs = rows.length ? rows.reduce((sum, r) => sum + r.ms, 0) / rows.length : 0;
  const name = t.monthName(key);
  const title = `Månadsrapport · ${name}`;
  const lines = [`**Hela polisen:** ${t.formatDuration(teamMs)}`];
  if (prevMs > 0) {
    const diff = Math.round(((teamMs - prevMs) / prevMs) * 100);
    lines.push(`${diff >= 0 ? '📈' : '📉'} ${diff >= 0 ? '+' : ''}${diff} % jämfört med ${t.monthName(t.prevMonth(key)).split(' ')[0]}`);
  }
  if (rows.length) {
    lines.push(`👮 ${rows.length} ${rows.length === 1 ? 'polis' : 'poliser'} i tjänst · snitt ${t.formatDuration(avgMs)} per person`);
  } else {
    lines.push('Ingen var i tjänst den här månaden.');
  }
  const e = embed(guild, COLORS.gold).setTitle(`📅 ${title}`).setDescription(lines.join('\n'));
  if (rows.length) {
    e.addFields({ name: '🏆 Topp 10', value: fit(rows.slice(0, 10).map((x, i) => `${MEDALS[i] ?? `**${i + 1}.**`} <@${x.id}> · ${t.formatDuration(x.ms)}`), 1024) });
  }
  const files = [];
  try {
    const top = rows.slice(0, 5);
    const members = await Promise.all(top.map((x) => fetchMember(guild, x.id)));
    const avatars = await Promise.all(members.map((m) => (m ? cards.loadAvatar(cards.avatarUrl(m.user)) : null)));
    const days = monthDays(g, key);
    const png = await cards.reportCard({
      logo: await look.cardLogo(guild),
      title,
      subtitle: `${look.brandName(guild)} · 1–${days.length} ${name.split(' ')[0]}`,
      changeLabel: 'MOT FÖRRA MÅNADEN',
      mvpLabel: 'MEST TID',
      chartLabel: 'TIMMAR PER DAG',
      teamMs,
      prevMs,
      goalMs: 0,
      active: rows.length,
      avgMs,
      mvp: top.length ? { name: cards.memberName(members[0]), avatar: avatars[0], ms: top[0].ms } : null,
      top: top.map((x, i) => ({ name: cards.memberName(members[i]), avatar: avatars[i], ms: x.ms })),
      days: days.map((x, i) => ({ label: String(i + 1), ms: x.ms })),
    });
    files.push(new AttachmentBuilder(png, { name: 'manadsrapport.png' }));
    e.setImage('attachment://manadsrapport.png');
  } catch (err) { console.warn('Kunde inte rita månadsrapporten:', err.message); }
  return { embeds: shrinkEmbeds([e]), files, allowedMentions: { parse: [] } };
}

async function sendMonthReport(guild, key = t.prevMonth()) {
  const g = db.guild(guild.id);
  const targets = [g.config.req?.channel, g.config.duty?.logChannel].filter(Boolean);
  if (!targets.length) return { ok: false, error: 'Ingen rapportkanal är vald.' };
  const res = await sendFirst(guild, targets, { ...(await buildMonthReport(guild, key)), components: [buttons.quick('page', 'top')] });
  if (res.msg) return { ok: true, channelId: res.channelId };
  return { ok: false, error: `Månadsrapporten kunde inte skickas (${res.problems.map((x) => x.why).join('; ')}).` };
}

// Körs varje minut: månadsrapporten den 1:a kl. 00:10 (eller så fort boten är igång igen)
async function tick(client) {
  const p = t.parts();
  if (p.d === 1 && p.h === 0 && p.min < 10) return;
  const prev = t.prevMonth();
  for (const guildId of db.allGuildIds()) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild || guild.available === false) continue; // inte med längre, eller Discord har problem med servern
    const g = db.guild(guildId);
    // Första gången: skicka inte rapport för en månad som redan har gått
    if (!g.lastMonthReport) { g.lastMonthReport = prev; db.save(); continue; }
    const retry = g.monthRetry?.month === prev ? g.monthRetry : null;
    if (g.lastMonthReport >= prev && !retry) continue;
    // Gick det inte (Discord ligger nere, boten saknar rätt)? Var 5:e minut första timmen, sedan en gång i timmen (högst ett dygn)
    if (retry && Date.now() - retry.at < (retry.tries < 12 ? 5 : 60) * 60000) continue;
    const tries = (retry?.tries || 0) + 1;
    g.lastMonthReport = prev;
    g.monthRetry = tries < 36 ? { month: prev, tries, at: Date.now() } : null;
    db.save();
    const r = await sendMonthReport(guild, prev).catch((err) => ({ ok: false, error: err.message }));
    if (r.ok || !(g.config.req?.channel || g.config.duty?.logChannel)) g.monthRetry = null;
    else if (tries === 1) console.warn(`[${guild.name}] Månadsrapport: ${r.error} Boten försöker igen.`);
    db.save();
  }
}

module.exports = {
  collect, payload, monthRanking, monthTotal, monthDays, buildMonthReport, sendMonthReport, tick,
};
