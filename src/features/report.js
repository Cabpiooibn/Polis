// Veckorapport, livepanel och påminnelser
const {
  AttachmentBuilder, PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder, ButtonStyle,
} = require('discord.js');
const db = require('../db');
const charts = require('../charts');
const cards = require('../cards');
const look = require('../look');
const t = require('../time');
const {
  COLORS, EPHEMERAL, embed, send, bar, fit, fetchMember, shrinkEmbeds, fetchTextChannel, removeOldPanels,
  ensureBotAccess, quickButtons, fetchAllMembers, inOrder,
} = require('../util');
const watch = require('./watch');
const activity = require('./activity');
const inactivity = require('./inactivity');

const H = 3600000;

async function roleMembers(guild, roleId) {
  const role = guild.roles.cache.get(roleId);
  if (!role) return null;
  await fetchAllMembers(guild);
  return [...role.members.values()].filter((m) => !m.user.bot);
}

const DAYS = ['Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör', 'Sön'];

// Personligt mål: vilka klarade, vilka ligger under, vem var inaktiv och vem har inte synts på länge
async function goalStatus(guild, g, rows, range) {
  const r = g.config.req || {};
  if (!r.role) return null;
  const members = await roleMembers(guild, r.role);
  if (!members) return null;
  const byId = new Map(rows.map((x) => [x.id, x.ms]));
  const goal = (r.hours || 0) * H;
  const ok = []; const under = []; const excused = []; const gone = [];
  const days = r.inactiveDays || 14;
  const today = t.todayStr();
  for (const m of members) {
    const ms = byId.get(m.id) || 0;
    const isExcused = inactivity.inactiveDuring(g, m.id, range.from, range.to);
    if (goal) {
      if (ms >= goal) ok.push({ id: m.id, ms });
      else if (isExcused) excused.push(m.id);
      else under.push({ id: m.id, ms });
    }
    const lastOut = g.stats[m.id]?.lastOut;
    const onDuty = Boolean(g.duty[m.id]);
    const nowInactive = inactivity.inactiveDuring(g, m.id, today, today);
    // Samma räkning som varningarna: ny medlem eller nyss tillbaka från inaktivitet räknas inte
    if (!onDuty && !nowInactive && Date.now() - watch.baseline(g, m) > days * t.DAY) gone.push({ id: m.id, lastOut });
  }
  ok.sort((a, b) => b.ms - a.ms);
  under.sort((a, b) => a.ms - b.ms);
  return {
    members, goal, ok, under, excused, gone, days,
  };
}

async function buildReport(guild, period = 'forra') {
  const g = db.guild(guild.id);
  const r = g.config.req || {};
  const now = new Date();
  const ref = period === 'forra' ? t.weekRef(-1, now) : now;
  const range = t.weekRange(ref);
  const wk = t.weekKey(ref);
  const prevWk = t.weekKey(t.weekRef(-1, ref));
  const rows = activity.ranking(g, period);
  const team = activity.teamTotal(g, wk);
  const prevTeam = activity.teamTotal(g, prevWk);
  // snittet räknas på dem som räknas (den som lämnat servern finns i totalen men inte bland personerna)
  const avgMs = rows.length ? rows.reduce((sum, x) => sum + x.ms, 0) / rows.length : 0;
  const status = await goalStatus(guild, g, rows, range);
  const title = `Veckorapport · vecka ${t.weekNumber(wk)}`;
  const subtitle = `${look.brandName(guild)} · ${t.shortDate(range.from)} – ${t.shortDate(range.to)}${period === 'vecka' ? ' · hittills' : ''}`;

  // Översikt i text (namnen går att klicka på)
  const lines = [];
  let teamLine = `**${t.formatDuration(team.ms)}** · ${team.passes} pass`;
  if (r.teamHours) teamLine += ` · lagmål ${r.teamHours} h ${team.ms >= r.teamHours * H ? '✅' : '❌'}`;
  lines.push(`**Hela polisen:** ${teamLine}`);
  if (prevTeam.ms > 0) {
    const diff = Math.round(((team.ms - prevTeam.ms) / prevTeam.ms) * 100);
    lines.push(`${diff >= 0 ? '📈' : '📉'} ${diff >= 0 ? '+' : ''}${diff} % jämfört med vecka ${t.weekNumber(prevWk)}`);
  }
  if (rows.length) {
    lines.push(`👮 ${rows.length} ${rows.length === 1 ? 'polis' : 'poliser'} i tjänst · snitt ${t.formatDuration(avgMs)} per person`);
  } else {
    lines.push(period === 'forra' ? 'Ingen var i tjänst den veckan.' : 'Ingen har stämplat in den här veckan ännu.');
  }
  const overview = embed(guild, COLORS.gold)
    .setTitle(`📊 ${title}${period === 'vecka' ? ' · hittills' : ''}`)
    .setDescription(lines.join('\n'));
  if (rows.length) {
    overview.addFields({
      name: '🏆 Topp 10',
      value: fit(rows.slice(0, 10).map((x, i) => `${['🥇', '🥈', '🥉'][i] ?? `**${i + 1}.**`} <@${x.id}> · ${t.formatDuration(x.ms)} · ${x.passes} pass`), 1024),
    });
  }
  const embeds = [overview];
  const files = [];

  // Rapportkortet (bild)
  const days = activity.dayHours(g, range.from);
  const today = t.todayStr();
  try {
    const top = rows.slice(0, 5);
    const members = await Promise.all(top.map((x) => fetchMember(guild, x.id)));
    const avatars = await Promise.all(members.map((m) => (m ? cards.loadAvatar(cards.avatarUrl(m.user)) : null)));
    const png = await cards.reportCard({
      logo: await look.cardLogo(guild),
      title,
      subtitle,
      teamMs: team.ms,
      prevMs: prevTeam.ms,
      goalMs: (r.teamHours || 0) * H,
      active: rows.length,
      avgMs,
      mvpLabel: 'MEST TID',
      mvp: top.length ? { name: cards.memberName(members[0]), avatar: avatars[0], ms: top[0].ms, passes: top[0].passes } : null,
      top: top.map((x, i) => ({ name: cards.memberName(members[i]), avatar: avatars[i], ms: x.ms, passes: x.passes, live: x.live })),
      days: days.map((x, i) => ({ label: DAYS[i], ms: x.ms, today: period === 'vecka' && x.day === today })),
      done: status?.goal ? status.ok.length : 0,
      members: status?.goal ? status.members.length : 0,
    });
    files.push(new AttachmentBuilder(png, { name: 'veckorapport.png' }));
    overview.setImage('attachment://veckorapport.png');
  } catch (err) {
    console.warn('Kunde inte rita rapportkortet:', err.message);
    try {
      const png = await charts.barChart(days.map((x, i) => ({ label: DAYS[i], value: x.ms / H, highlight: x.day === today && period === 'vecka' })), {
        title: `Vecka ${t.weekNumber(wk)} · timmar per dag`, subtitle,
      });
      files.push(new AttachmentBuilder(png, { name: 'vecka.png' }));
      overview.setImage('attachment://vecka.png');
    } catch (err2) { console.warn('Kunde inte rita diagram:', err2.message); }
  }

  // Personligt mål
  if (status) {
    const {
      members, goal, ok, under, excused, gone,
    } = status;
    const e = embed(guild, under.length ? COLORS.red : COLORS.green);
    if (goal) {
      e.setTitle(`🎯 Personligt mål · ${r.hours} h per person`)
        .setDescription(`**${ok.length} av ${members.length}** klarade målet${excused.length ? ` · ${excused.length} med godkänd inaktivitet` : ''}\n${bar(members.length ? ok.length / members.length : 0)}`)
        .addFields(
          { name: `✅ Klarade · ${ok.length}`, value: fit(ok.map((x) => `<@${x.id}> · ${t.formatDuration(x.ms)}`), 1024, 'Ingen') },
          { name: `⏳ Under målet · ${under.length}`, value: fit(under.map((x) => `<@${x.id}> · ${t.formatDuration(x.ms)} (${t.formatDuration(goal - x.ms)} kvar)`), 1024, '✅ Ingen!') },
        );
      if (excused.length) e.addFields({ name: `💤 Godkänd inaktivitet · ${excused.length}`, value: fit(excused.map((id) => `<@${id}>`)) });
    } else {
      e.setTitle('👮 Aktivitet').setDescription(`${members.length} poliser · inget personligt veckomål är satt (ändra under 🎯 Veckomål i \`/inställningar\`).`);
    }
    if (gone.length) {
      e.addFields({
        name: `🚨 Inte i tjänst på ${status.days}+ dagar · ${gone.length}`,
        value: fit(gone.map((x) => `<@${x.id}> · ${x.lastOut ? `senast <t:${t.unix(x.lastOut)}:R>` : 'aldrig'}`)),
      });
    }
    embeds.push(e);
  }
  return { embeds: shrinkEmbeds(embeds), files, allowedMentions: { parse: [] } };
}

// Var ska rapporten? Rapportkanalen, annars aktivitetsloggen
function reportChannels(g) {
  return [...new Set([g.config.req?.channel, g.config.duty?.logChannel].filter(Boolean))];
}

function whyCantSend(guild, channel) {
  if (!channel) return 'kanalen finns inte längre';
  const perms = channel.permissionsFor?.(guild.members.me);
  const need = [[P.ViewChannel, 'Visa kanal'], [P.SendMessages, 'Skicka meddelanden'], [P.EmbedLinks, 'Bädda in länkar'], [P.AttachFiles, 'Bifoga filer']];
  const missing = need.filter(([bit]) => !perms?.has(bit)).map(([, n]) => n);
  return missing.length ? `boten saknar ${missing.join(', ')} i ${channel}` : null;
}

/**
 * Skickar rapporten och sparar hur det gick. Returnerar { ok, channelId, error }.
 */
async function sendReport(guild, period = 'forra') {
  const g = db.guild(guild.id);
  const targets = reportChannels(g);
  const wk = period === 'forra' ? t.prevWeekKey() : t.weekKey();
  let result = { ok: false, channelId: null, error: 'Ingen rapportkanal är vald. Välj en under 🎯 Veckomål i `/inställningar` (eller kör `/setup all`).' };
  if (targets.length) {
    const payload = { ...(await buildReport(guild, period)), components: [quickButtons('me', 'top', 'stats')] };
    const errors = [];
    for (const id of targets) {
      const channel = await fetchTextChannel(guild, id);
      if (channel) await ensureBotAccess(guild, channel);
      const why = whyCantSend(guild, channel);
      if (why) { errors.push(`<#${id}>: ${why}`); continue; }
      try {
        await channel.send(payload);
        result = { ok: true, channelId: id, error: errors.length ? `Rapportkanalen gick inte (${errors.join('; ')}), så rapporten skickades i <#${id}>.` : null };
        break;
      } catch (err) { errors.push(`<#${id}>: ${err.message}`); }
    }
    if (!result.ok) result = { ok: false, channelId: null, error: `Rapporten kunde inte skickas – ${errors.join('; ')}.` };
  }
  g.lastReport = {
    week: wk, at: Date.now(), ok: result.ok, channelId: result.channelId, error: result.error,
  };
  db.save();
  if (!result.ok) console.error(`[${guild.name}] Veckorapport: ${result.error.replace(/<#(\d+)>/g, '#$1').replace(/\*\*/g, '')}`);
  return result;
}

// Textrad till menyn: hur gick senaste rapporten och när kommer nästa
function statusLine(guild) {
  const g = db.guild(guild.id);
  const lr = g.lastReport;
  const last = lr
    ? (lr.ok ? `✅ vecka ${t.weekNumber(lr.week)} skickades <t:${t.unix(lr.at)}:R> i <#${lr.channelId}>` : `⚠️ vecka ${t.weekNumber(lr.week)} kunde inte skickas: ${lr.error}`)
    : 'ingen skickad än';
  const panel = g.config.req?.panelMessageId ? `<#${g.config.req.panelChannel}> (uppdateras var 15:e min)` : 'ingen – tryck **📌 Panel**';
  return `**Livepanel:** ${panel}\n**Senaste rapport:** ${last}\n**Nästa rapport:** måndag 00:05 (vecka ${t.weekNumber(t.weekKey())})`;
}

async function sendReminders(guild, g) {
  const r = g.config.req || {};
  if (!r.reminders || !r.hours || !r.role) return 0;
  const members = await roleMembers(guild, r.role);
  if (!members) return 0;
  const goal = r.hours * H;
  const today = t.todayStr();
  let sent = 0;
  const behind = [];
  for (const m of members) {
    if (inactivity.inactiveDuring(g, m.id, today, today)) continue;
    const ms = activity.weekMs(g, m.id);
    if (ms >= goal) continue;
    behind.push({ id: m.id, ms });
    const ok = await m.send(`👋 Hej! Påminnelse från **${guild.name}**: du har **${t.formatDuration(ms)}** av veckomålet ${r.hours} h.\n${bar(ms / goal)}\nDet är ${t.formatDuration(goal - ms)} kvar – veckan nollställs måndag 00:00.`).then(() => true).catch(() => false);
    if (ok) sent++;
  }
  if (r.reminderChannel && behind.length) {
    behind.sort((a, b) => a.ms - b.ms);
    const shown = behind.slice(0, 80); // fler namn får inte plats i ett meddelande
    await send(guild, r.reminderChannel, {
      content: `${shown.map((x) => `<@${x.id}>`).join(' ')}${behind.length > shown.length ? ` …och ${behind.length - shown.length} till` : ''}`,
      embeds: [embed(guild, COLORS.gold)
        .setTitle(`🔔 Påminnelse · veckomål ${r.hours} h`)
        .setDescription(`Veckan nollställs **måndag 00:00**. De här har inte nått målet än:\n\n${fit(behind.map((x) => `⏳ <@${x.id}> · ${t.formatDuration(x.ms)} (${t.formatDuration(goal - x.ms)} kvar)`), 3500)}`)],
      allowedMentions: { users: shown.map((x) => x.id) },
    });
  }
  return sent;
}

// ---------- Livepanel i rapportkanalen ----------
// Visar veckan hittills som rapportkort och uppdateras av sig själv var 15:e minut.
function panelButtons() {
  return [new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('rep:forra').setLabel('Förra veckan').setEmoji('⏮️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId('duty:me').setLabel('Min tid').setEmoji('📊').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('rep:refresh').setLabel('Uppdatera').setEmoji('🔄').setStyle(ButtonStyle.Secondary),
  )];
}

async function panelPayload(guild) {
  const payload = await buildReport(guild, 'vecka');
  const first = payload.embeds[0];
  first.setFooter({ text: `${look.brandName(guild)} · uppdateras automatiskt · slutrapporten kommer måndag 00:05` });
  return { ...payload, components: panelButtons() };
}

const postPanel = (guild, channel) => inOrder(`panel:req:${guild.id}`, () => doPostPanel(guild, channel));
async function doPostPanel(guild, channel) {
  const g = db.guild(guild.id);
  g.config.req = { ...(g.config.req || {}) };
  await removeOldPanels(guild, g.config.req);
  await ensureBotAccess(guild, channel);
  const msg = await channel.send(await panelPayload(guild));
  g.config.req.panelChannel = channel.id;
  g.config.req.panelMessageId = msg.id;
  g.reportPanelAt = Date.now();
  db.save();
  return msg;
}

async function updatePanel(guild) {
  const g = db.guild(guild.id);
  const { panelChannel, panelMessageId } = g.config.req || {};
  if (!panelChannel || !panelMessageId) return false;
  g.reportPanelAt = Date.now(); // även om något går fel – försök igen om 15 min, inte varje minut
  const ch = await fetchTextChannel(guild, panelChannel);
  if (!ch) { // kanalen finns inte längre
    if (guild.available === false) return false; // Discord har problem med servern just nu – inget är borttaget
    g.config.req.panelMessageId = null;
    db.save();
    return false;
  }
  let gone = false;
  const msg = await ch.messages.fetch(panelMessageId).catch((err) => { gone = err.code === 10008; return null; });
  // bara om panelen verkligen är raderad läggs en ny upp – annars skulle ett tillfälligt fel ge dubbla paneler
  // en raderad panel kan ligga kvar i botens minne – då märks det först när den ska ändras
  if (msg) {
    await msg.edit({ ...(await panelPayload(guild)), attachments: [] })
      .catch((err) => { if (err.code !== 10008) throw err; gone = true; });
    if (!gone) return true;
  }
  if (gone && g.config.req.panelMessageId === panelMessageId) await postPanel(guild, ch).catch(() => {});
  return gone;
}

async function handleButton(interaction) {
  const action = interaction.customId.split(':')[1];
  if (action === 'forra') {
    await interaction.deferReply({ flags: EPHEMERAL });
    return interaction.editReply(await buildReport(interaction.guild, 'forra'));
  }
  if (action === 'refresh') {
    const g = db.guild(interaction.guild.id);
    if (Date.now() - (g.reportPanelAt || 0) < 60000) return interaction.reply({ content: '⏳ Panelen uppdaterades nyss – vänta en minut.', flags: EPHEMERAL });
    await interaction.deferUpdate();
    g.reportPanelAt = Date.now();
    return interaction.editReply({ ...(await panelPayload(interaction.guild)), attachments: [] });
  }
  return null;
}

// Nästa försök när rapporten inte gick att skicka: var 5:e minut första timmen, sedan en gång i timmen (högst ett dygn)
const RETRY_MAX = 36;
const retryDue = (r) => r && r.tries < RETRY_MAX && Date.now() - r.at >= (r.tries < 12 ? 5 : 60) * 60000;

// Skicka slutrapporten. Går det inte (Discord ligger nere, boten saknar rätt) försöker boten igen senare i stället för att tappa veckan.
async function sendFinal(guild, g, week) {
  const tries = (g.reportRetry?.week === week ? g.reportRetry.tries : 0) + 1;
  g.reportRetry = { week, tries, at: Date.now() }; // sparas innan, så att den inte glöms om boten startas om mitt i
  db.save();
  const r = await sendReport(guild, 'forra').catch((err) => ({ ok: false, error: err.message }));
  if (r.ok || !reportChannels(g).length) g.reportRetry = null;
  else if (tries === 1) console.warn(`[${guild.name}] Veckorapporten kunde inte skickas – boten försöker igen.`);
  db.save();
  if (!r.ok) return;
  // Lägg livepanelen under slutrapporten igen, nu för den nya veckan
  const ch = g.config.req?.panelChannel && await fetchTextChannel(guild, g.config.req.panelChannel);
  if (ch) await postPanel(guild, ch).catch((err) => console.warn('Kunde inte lägga upp rapportpanelen:', err.message));
}

async function tick(client) {
  const p = t.parts();
  const day = t.weekday();
  // Rapporten skickas måndag 00:05 – var boten avstängd då skickas den så fort den är igång igen
  const reportTime = !(day === 1 && p.h === 0 && p.min < 5);
  // Påminnelsen fredag 18:00 – missad påminnelse skickas under helgen
  const reminderTime = day >= 6 || (day === 5 && p.h >= 18);
  const prev = t.prevWeekKey();
  const cur = t.weekKey();
  for (const guildId of db.allGuildIds()) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild || guild.available === false) continue; // inte med längre, eller Discord har problem med servern
    const g = db.guild(guildId);
    // Första gången (eller första gången med efterhandsutskick): rapportera inte veckor då boten inte fanns
    if (!g.reportCatchup) {
      if (!g.lastReportWeek || g.lastReportWeek < prev) g.lastReportWeek = prev;
      if (reminderTime) g.lastReminderWeek = cur;
      g.reportCatchup = true;
      db.save();
    }
    if (reportTime && g.lastReportWeek !== prev) {
      g.lastReportWeek = prev;
      await sendFinal(guild, g, prev);
    } else if (g.config.req?.panelMessageId && Date.now() - (g.reportPanelAt || 0) >= 15 * 60000) {
      await updatePanel(guild).catch((err) => console.warn('Kunde inte uppdatera rapportpanelen:', err.message));
    }
    if (g.reportRetry && g.reportRetry.week !== prev) { g.reportRetry = null; db.save(); } // en ny vecka har börjat
    if (retryDue(g.reportRetry)) await sendFinal(guild, g, prev);
    if (reminderTime && g.lastReminderWeek !== cur) {
      g.lastReminderWeek = cur;
      db.save();
      await sendReminders(guild, g);
    }
  }
}

module.exports = {
  buildReport, sendReport, statusLine, tick, sendReminders, postPanel, updatePanel, panelPayload, handleButton,
};
