// Pass i efterhand: ledningen lägger till ett pass för någon som glömde stämpla in – eller tar bort ett pass som blev fel.
// /aktivitet lägg-till-pass, och knapparna i /aktivitet historik.
const {
  ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder,
  StringSelectMenuBuilder,
} = require('discord.js');
const buttons = require('../buttons');
const db = require('../db');
const t = require('../time');
const {
  COLORS, EPHEMERAL, isManager, fetchMember,
} = require('../util');
const activity = require('./activity');

const H = 3600000;
const MAX_AGE_DAYS = 60; // så långt bakåt finns dagarna och veckorna sparade
const NOT_ALLOWED = '⛔ Bara ledningen kan lägga till eller ta bort pass.';
const WEEKDAYS = ['mån', 'tis', 'ons', 'tor', 'fre', 'lör', 'sön'];

const clock = (ms) => t.clock(ms);
function when(start, end) {
  const day = t.todayStr(new Date(start));
  const wd = WEEKDAYS[t.weekday(new Date(start)) - 1];
  const endDay = t.todayStr(new Date(end));
  return `${wd} ${t.shortDate(day)} ${clock(start)}–${clock(end)}${endDay !== day ? ` (${t.shortDate(endDay)})` : ''}`;
}

/**
 * Räknar ut ett pass från datum, start och slut. Slut före start = passet gick över midnatt.
 * Returnerar { start, end, ms } eller { error }.
 */
function parsePass(dateIn, fromIn, toIn, now = Date.now()) {
  const today = t.todayStr(new Date(now));
  let day = t.parseDate(dateIn, new Date(now));
  if (!day) return { error: 'Jag förstod inte datumet. Skriv t.ex. **idag**, **igår**, **24/12** eller **2026-12-24**.' };
  // utan årtal menas senast passerade dagen (pass ligger bakåt i tiden)
  if (day > today && !/\d{4}/.test(String(dateIn))) {
    const [y, m, d] = day.split('-').map(Number);
    const back = `${y - 1}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    if (t.parseDate(back) && back >= t.addDays(today, -MAX_AGE_DAYS)) day = back;
  }
  if (day > today) return { error: 'Datumet ligger i framtiden.' };
  if (day < t.addDays(today, -MAX_AGE_DAYS)) return { error: `Pass kan läggas till högst ${MAX_AGE_DAYS} dagar bakåt.` };
  const a = t.parseClock(fromIn);
  const b = t.parseClock(toIn);
  if (!a || !b) return { error: 'Jag förstod inte klockslagen. Skriv t.ex. **18:00** och **21:30**.' };
  if (a.h % 24 === b.h % 24 && a.min === b.min) return { error: 'Start och slut är samma klockslag.' };
  const start = t.localTime(day, a.h === 24 ? 0 : a.h, a.min);
  let end = t.localTime(day, b.h, b.min);
  if (end <= start) end = t.localTime(t.addDays(day, 1), b.h === 24 ? 0 : b.h, b.min); // över midnatt
  const ms = end - start;
  if (ms < 60000) return { error: 'Passet måste vara minst 1 minut.' };
  if (ms > 24 * H) return { error: 'Ett pass kan vara högst 24 timmar.' };
  if (end > now + 60000) return { error: `Passet slutar ${clock(end)} – det har inte hänt än. Lägg till det när det är slut.` };
  return { start, end, ms };
}

// Krockar passet med ett annat pass eller med pågående tjänst?
function overlap(g, userId, start, end) {
  const d = g.duty[userId];
  if (d && end > d.start) return `<@${userId}> är i tjänst sedan ${clock(d.start)} – passet krockar med det.`;
  const hit = (g.stats[userId]?.history || []).find((p) => start < p.end && end > p.start);
  return hit ? `Passet krockar med ett pass som redan finns: ${when(hit.start, hit.end)}.` : null;
}

async function logLine(guild, g, color, text) {
  await activity.log(guild, g, color, text).catch(() => {});
}

// Lägg till passet. Returnerar { ok, text, components } att svara med.
async function addPass(guild, by, user, dateIn, fromIn, toIn, reasonIn) {
  const g = db.guild(guild.id);
  if (user.bot) return { ok: false, text: '❌ Botar kan inte ha pass.' };
  const p = parsePass(dateIn, fromIn, toIn);
  if (p.error) return { ok: false, text: `❌ ${p.error}` };
  const clash = overlap(g, user.id, p.start, p.end);
  if (clash) return { ok: false, text: `❌ ${clash}` };
  const reason = String(reasonIn || '').trim().slice(0, 200) || null;
  activity.record(g, user.id, p.ms, p.start, p.end, { added: true, by: by.id });
  if (guild.members.cache.has(user.id)) delete g.stats[user.id].left;
  db.save();
  activity.schedulePanel(guild);
  const week = g.stats[user.id].weeks[t.weekKey(new Date(p.end))]?.ms || 0;
  const wk = t.weekNumber(t.weekKey(new Date(p.end)));
  await logLine(guild, g, COLORS.gold, `✏️ ${by} lade till ett pass för <@${user.id}>: **${when(p.start, p.end)}** · ${t.formatDuration(p.ms)}${reason ? `\nAnledning: ${reason}` : ''}`);
  return {
    ok: true,
    text: `✅ Passet är tillagt för <@${user.id}>: **${when(p.start, p.end)}** · **${t.formatDuration(p.ms)}**\nVecka ${wk} har nu ${t.formatDuration(week)}.${p.ms > activity.cfg(g).maxHours * H ? `\n⚠️ Passet är längre än maxlängden (${activity.cfg(g).maxHours} h) – kontrollera att tiderna stämmer.` : ''}`,
    components: [buttons.row(buttons.button('passUndo', { add: `${user.id}:${p.start}:${p.end}` }), buttons.button('passHist', { add: `${user.id}:u` }), buttons.button('person', { add: user.id }))],
  };
}

// Historiken för ledningen: med ➕ Lägg till pass och en lista för att ta bort ett pass
async function historyPayload(guild, userId, note = '') {
  const g = db.guild(guild.id);
  const member = await fetchMember(guild, userId);
  const user = member ?? guild.client.users.cache.get(userId) ?? { id: userId, username: 'okänd' };
  const e = activity.historyEmbed(guild, user);
  const s = g.stats[userId];
  if ((s?.history || []).some((p) => p.added)) e.setFooter({ text: '✏️ = tillagt i efterhand av ledningen' });
  const rows = [buttons.row(buttons.button('passAdd', { add: userId }), buttons.button('person', { add: userId, label: 'Tillbaka' }))];
  const list = (s?.history || []).slice(0, 25);
  if (list.length) {
    rows.unshift(buttons.row(
      new StringSelectMenuBuilder().setCustomId(`pass:del:${userId}`).setPlaceholder('🗑️ Ta bort ett pass…').setMinValues(1).setMaxValues(1)
        .addOptions(list.map((p) => ({
          label: when(p.start, p.end).slice(0, 100),
          description: `${t.formatDuration(p.ms)}${p.added ? ' · tillagt i efterhand' : ''}`.slice(0, 100),
          value: `${p.start}:${p.end}`,
        }))),
    ));
  }
  return {
    content: note || null, embeds: [e], components: rows, files: [], attachments: [], allowedMentions: { parse: [] },
  };
}

function addModal(userId) {
  return new ModalBuilder().setCustomId(`pass:modal:${userId}`).setTitle('Lägg till pass').addLabelComponents(
    new LabelBuilder().setLabel('Datum').setDescription('idag, igår, 24/12 eller 2026-12-24')
      .setTextInputComponent(new TextInputBuilder().setCustomId('date').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(14).setValue('idag')),
    new LabelBuilder().setLabel('Började').setDescription('T.ex. 18:00')
      .setTextInputComponent(new TextInputBuilder().setCustomId('from').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(5).setPlaceholder('18:00')),
    new LabelBuilder().setLabel('Slutade').setDescription('T.ex. 21:30 – före starttiden = över midnatt')
      .setTextInputComponent(new TextInputBuilder().setCustomId('to').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(5).setPlaceholder('21:30')),
    new LabelBuilder().setLabel('Anledning (visas i loggen)')
      .setTextInputComponent(new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Short).setRequired(false).setMaxLength(200).setPlaceholder('Glömde stämpla in')),
  );
}

// /aktivitet lägg-till-pass (ledningskollen görs i handleAktivitet)
async function handleAddSlash(interaction) {
  const o = interaction.options;
  await interaction.deferReply({ flags: EPHEMERAL });
  const r = await addPass(interaction.guild, interaction.user, o.getUser('medlem'), o.getString('datum'), o.getString('start'), o.getString('slut'), o.getString('anledning'));
  return interaction.editReply({ content: r.text, components: r.components ?? [], allowedMentions: { parse: [] } });
}

async function handleComponent(interaction) {
  const g = db.guild(interaction.guild.id);
  if (!isManager(interaction.member, g)) return interaction.reply({ content: NOT_ALLOWED, flags: EPHEMERAL });
  const [, action, userId, a, b] = interaction.customId.split(':');
  const { guild } = interaction;

  if (action === 'add') return interaction.showModal(addModal(userId));
  if (action === 'hist') { // :u = i samma meddelande
    if (a === 'u') await interaction.deferUpdate(); else await interaction.deferReply({ flags: EPHEMERAL });
    return interaction.editReply(await historyPayload(guild, userId));
  }
  if (action === 'undo' || action === 'del') {
    const toPerson = buttons.row(buttons.button('person', { add: userId }));
    const [startS, endS] = action === 'undo' ? [a, b] : String(interaction.values?.[0] || '').split(':');
    const start = Number(startS); const end = Number(endS);
    const pass = (g.stats[userId]?.history || []).find((p) => p.start === start && p.end === end);
    if (!pass) {
      const msg = '⚪ Passet finns inte längre (det är redan borttaget).';
      if (action === 'undo') return interaction.update({ content: msg, components: [toPerson] });
      await interaction.deferUpdate();
      return interaction.editReply(await historyPayload(guild, userId, msg));
    }
    activity.unrecord(g, userId, start, end, pass.ms);
    db.save();
    activity.schedulePanel(guild);
    const text = `🗑️ Passet **${when(start, end)}** (${t.formatDuration(pass.ms)}) för <@${userId}> är borttaget.`;
    // svara Discord direkt – loggen och historiken kan ta en stund
    if (action === 'undo') await interaction.update({ content: `↩️ Ångrat. ${text}`, components: [toPerson], allowedMentions: { parse: [] } });
    else await interaction.deferUpdate();
    await logLine(guild, g, COLORS.red, `🗑️ ${interaction.user} tog bort ett pass för <@${userId}>: **${when(start, end)}** · ${t.formatDuration(pass.ms)}${pass.added ? ' (tillagt i efterhand)' : ''}`);
    if (action === 'del') return interaction.editReply(await historyPayload(guild, userId, text));
    return null;
  }
  return null;
}

async function handleModal(interaction) {
  const g = db.guild(interaction.guild.id);
  if (!isManager(interaction.member, g)) return interaction.reply({ content: NOT_ALLOWED, flags: EPHEMERAL });
  const userId = interaction.customId.split(':')[2];
  // formuläret öppnas alltid från ett privat svar – byt ut det
  if (interaction.isFromMessage()) await interaction.deferUpdate(); else await interaction.deferReply({ flags: EPHEMERAL });
  const user = (await fetchMember(interaction.guild, userId))?.user ?? await interaction.client.users.fetch(userId).catch(() => null);
  if (!user) return interaction.editReply({ content: '❌ Hittade inte medlemmen.', embeds: [], attachments: [], components: [] });
  const f = (id) => interaction.fields.getTextInputValue(id);
  const r = await addPass(interaction.guild, interaction.user, user, f('date'), f('from'), f('to'), f('reason'));
  // blev det fel går det att försöka igen direkt
  const again = [buttons.row(buttons.button('passAdd', { add: userId, label: 'Försök igen' }), buttons.button('person', { add: userId, label: 'Tillbaka' }))];
  return interaction.editReply({
    content: r.text, embeds: [], attachments: [], components: r.components ?? again, allowedMentions: { parse: [] },
  });
}

module.exports = {
  parsePass, overlap, addPass, historyPayload, handleAddSlash, handleComponent, handleModal,
};
