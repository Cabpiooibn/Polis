// /ledning: allt ledningen gör i vardagen, med knappar. Allt visas i samma privata meddelande.
//   Första sidan → I tjänst · Anmälningar · Inaktiva · Veckorapport · Välj ledning · Inställningar
//   Välj en polis → tjänstekortet med Stämpla ut, Lägg till pass, Justera tid, Visa passen
const {
  UserSelectMenuBuilder, StringSelectMenuBuilder, ModalBuilder, LabelBuilder, TextInputBuilder, TextInputStyle,
} = require('discord.js');
const buttons = require('../buttons');
const cards = require('../cards');
const db = require('../db');
const look = require('../look');
const t = require('../time');
const {
  COLORS, EPHEMERAL, embed, isManager, fetchMember, fit, bar,
} = require('../util');
const activity = require('./activity');
const inactivity = require('./inactivity');
const watch = require('./watch');
const report = require('./report');

const { H } = activity;
const NOT_ALLOWED = '⛔ Den här delen är bara för ledningen.';
const MAX_MINUTES = 10000;
const QUIET = { parse: [] };

const back = () => buttons.row(buttons.button('leadBack'));
// Varje sida byter ut allt i meddelandet: text, bild och knappar
const page = (p) => ({
  content: null, embeds: [], files: [], attachments: [], components: [], allowedMentions: QUIET, ...p,
});

// Lista med högst 25 poliser. Den man väljer öppnas.
function pickList(guild, people, placeholder) {
  if (!people.length) return [];
  const options = people.slice(0, 25).map(({ id, text }) => ({
    label: cards.memberName(guild.members.cache.get(id)).slice(0, 100) || 'Okänd', description: String(text).slice(0, 100), value: id,
  }));
  return [buttons.row(new StringSelectMenuBuilder().setCustomId('led:val').setPlaceholder(placeholder).addOptions(options))];
}

const pendingOf = (g) => Object.values(g.inactivity).filter((r) => r.status === 'pending').sort((a, b) => a.id - b.id);

// ---------- Första sidan ----------

function inactiveText(res, over) {
  if (res === 'väntar') return 'medlemslistan hämtas, titta igen om en stund';
  if (!res) return 'välj polisroll under 🎯 Veckomål i inställningarna';
  return `${over} (minst ${res.limit} dagar utan tjänst)`;
}

async function homePayload(guild, note = '') {
  const g = db.guild(guild.id);
  const onDuty = Object.keys(g.duty).length;
  const pending = pendingOf(g).length;
  // medlemslistan kan ta en stund precis efter start – vänta inte på den här
  const res = await Promise.race([watch.scan(guild), new Promise((r) => { setTimeout(r, 4000, 'väntar').unref(); })]);
  const over = res?.over?.length ?? 0;
  const goal = g.config.req?.teamHours || 0;
  const { ms } = activity.teamTotal(g);
  const e = embed(guild)
    .setTitle(`👑 Ledning · ${look.brandName(guild)}`)
    .setDescription([
      `🚓 **I tjänst:** ${onDuty}`,
      `📥 **Anmälningar som väntar:** ${pending}`,
      `🚨 **Inaktiva poliser:** ${inactiveText(res, over)}`,
      `📊 **Vecka ${t.weekNumber(t.weekKey())}:** ${t.formatDuration(ms)}${goal ? ` av ${goal} h\n${bar(ms / (goal * H))}` : ''}`,
      '',
      'Välj en polis i listan för att se tiden, stämpla ut eller ändra pass.',
    ].join('\n'));
  // blå = det finns något att titta på
  const count = (name, n) => buttons.button(name, { label: `${{ onDuty: 'I tjänst', requests: 'Anmälningar', inactive: 'Inaktiva' }[name]} (${n})`, style: n ? buttons.BLUE : buttons.GRAY });
  return page({
    content: note || null,
    embeds: [e],
    components: [
      buttons.row(new UserSelectMenuBuilder().setCustomId('led:val').setPlaceholder('👮 Välj en polis…')),
      buttons.row(count('onDuty', onDuty), count('requests', pending), count('inactive', over)),
      buttons.row(buttons.button('report'), buttons.button('leaders'), buttons.button('settings')),
    ],
  });
}

// ---------- Sidorna ----------

function onDutyPayload(guild) {
  const g = db.guild(guild.id);
  const people = Object.entries(g.duty).sort((a, b) => a[1].start - b[1].start)
    .map(([id, d]) => ({ id, text: `I tjänst i ${t.formatDuration(activity.effective(d))} (sedan ${t.clock(d.start)})` }));
  return page({ embeds: [activity.statusEmbed(guild)], components: [...pickList(guild, people, '👮 Öppna en polis, t.ex. för att stämpla ut…'), back()] });
}

function requestsPayload(guild, note = '') {
  const list = pendingOf(db.guild(guild.id));
  const e = embed(guild, list.length ? COLORS.gold : COLORS.green)
    .setTitle(`📥 Anmälningar som väntar · ${list.length}`)
    .setDescription(fit(list.map((r) => `**#${r.id}** · <@${r.userId}> · ${t.prettyDate(r.from)} – ${t.prettyDate(r.to)}`), 4000, '✅ Inget väntar på svar.'));
  const rows = [];
  if (list.length) {
    rows.push(buttons.row(new StringSelectMenuBuilder().setCustomId('led:anmval').setPlaceholder('📥 Öppna en anmälan för att svara…').addOptions(list.slice(0, 25).map((r) => ({
      label: `#${r.id} · ${cards.memberName(guild.members.cache.get(r.userId))}`.slice(0, 100),
      description: `${t.shortDate(r.from)} – ${t.shortDate(r.to)} · ${String(r.reason || '').replace(/\s+/g, ' ')}`.slice(0, 100),
      value: String(r.id),
    })))));
  }
  return page({ content: note || null, embeds: [e], components: [...rows, back()] });
}

function requestPayload(guild, rec) {
  return page({
    embeds: [inactivity.reviewEmbed(guild, rec)],
    components: [buttons.row(
      buttons.custom(`led:ja:${rec.id}`, 'Godkänn', '✅', buttons.GREEN), buttons.custom(`led:nej:${rec.id}`, 'Neka', '❌', buttons.RED), buttons.custom('led:anm', 'Tillbaka', '⬅️'),
    )],
  });
}

async function inactivePayload(guild) {
  const res = await watch.scan(guild);
  const people = (res?.over ?? []).map((r) => ({ id: r.id, text: `${r.days} dagar utan tjänst` }));
  return page({ ...(await watch.listPayload(guild, res)), components: [...pickList(guild, people, '👮 Öppna en polis…'), back()] });
}

async function reportPayload(guild, period, note = '') {
  const p = await report.buildReport(guild, period);
  const tab = (key, label, emoji) => buttons.custom(`led:rapport:${key}`, label, emoji, key === period ? buttons.BLUE : buttons.GRAY);
  return page({
    ...p,
    content: note || null,
    components: [
      buttons.row(tab('vecka', 'Denna vecka', '📅'), tab('forra', 'Förra veckan', '⏮️')),
      buttons.row(buttons.custom(`led:skicka:${period}`, 'Skicka i kanalen', '📤', buttons.GREEN), buttons.button('leadBack')),
    ],
  });
}

// ---------- En polis ----------

// user: om personen inte är kvar i servern (då går den bara att titta på via det Discord skickade med)
async function personPayload(guild, userId, note = '', user = null) {
  const g = db.guild(guild.id);
  const member = await fetchMember(guild, userId) ?? user ?? await guild.client.users.fetch(userId).catch(() => null);
  if (!member) return page({ content: '❌ Hittade inte personen.', components: [back()] });
  const today = t.todayStr();
  const away = inactivity.inactiveDuring(g, userId, today, today, true);
  return page({
    ...(await activity.statsPayload(guild, member)),
    content: note || null,
    components: [
      buttons.row(
        buttons.button('personOut', { add: userId, disabled: !g.duty[userId] }),
        buttons.button('passAdd', { add: userId }),
        buttons.button('personAdjust', { add: userId }),
        buttons.button('passHist', { add: `${userId}:u` }),
      ),
      buttons.row(...(away ? [buttons.button('personBack', { add: userId })] : []), buttons.button('leadBack')),
    ],
  });
}

const shortInput = (id, max) => new TextInputBuilder().setCustomId(id).setStyle(TextInputStyle.Short).setMaxLength(max);
const adjustModal = (userId) => new ModalBuilder().setCustomId(`led:justera:${userId}`).setTitle('Justera tid den här veckan').addLabelComponents(
  new LabelBuilder().setLabel('Minuter').setDescription('T.ex. 30 för att lägga till, -30 för att dra av')
    .setTextInputComponent(shortInput('minutes', 6).setRequired(true).setPlaceholder('30')),
  new LabelBuilder().setLabel('Anledning (visas i loggen)')
    .setTextInputComponent(shortInput('reason', 200).setRequired(false).setPlaceholder('Glömde stämpla in')),
);

function parseMinutes(text) {
  const n = Number(String(text).trim().replace(/\s+/g, '').replace(/[−–]/, '-').replace(/min(uter)?$/i, ''));
  return Number.isInteger(n) && n !== 0 && Math.abs(n) <= MAX_MINUTES ? n : null;
}

// ---------- Händelser ----------

async function open(interaction) {
  if (!isManager(interaction.member, db.guild(interaction.guild.id))) return interaction.reply({ content: NOT_ALLOWED, flags: EPHEMERAL });
  await interaction.deferReply({ flags: EPHEMERAL });
  return interaction.editReply(await homePayload(interaction.guild));
}

// led:<sida>[:<vad>]
async function handleComponent(interaction) {
  const { guild } = interaction;
  const g = db.guild(guild.id);
  const [, action, arg] = interaction.customId.split(':');
  if (action === 'hem' && arg !== 'u') return open(interaction); // från en kanal – ett nytt privat svar
  if (!isManager(interaction.member, g)) return interaction.reply({ content: NOT_ALLOWED, flags: EPHEMERAL });

  // formulären måste öppnas direkt
  if (action === 'justera') return interaction.showModal(adjustModal(arg));
  if (action === 'nej') {
    const problem = inactivity.closedWhy(g.inactivity[arg]);
    if (problem) return interaction.update(requestsPayload(guild, `⚪ ${problem}`));
    return interaction.showModal(inactivity.denyModal(arg, `led:nej:${arg}`));
  }

  await interaction.deferUpdate(); // svara Discord direkt, sedan hämtas allt
  switch (action) {
    case 'hem': return interaction.editReply(await homePayload(guild));
    case 'tjanst': return interaction.editReply(onDutyPayload(guild));
    case 'anm': return interaction.editReply(requestsPayload(guild));
    case 'anmval': {
      const rec = g.inactivity[interaction.values[0]];
      const problem = inactivity.closedWhy(rec);
      return interaction.editReply(problem ? requestsPayload(guild, `⚪ ${problem}`) : requestPayload(guild, rec));
    }
    case 'ja': return answerRequest(interaction, g.inactivity[arg], true);
    case 'inaktiva': return interaction.editReply(await inactivePayload(guild));
    case 'rapport': return interaction.editReply(await reportPayload(guild, arg === 'forra' ? 'forra' : 'vecka'));
    case 'skicka': {
      const r = await report.sendReport(guild, arg === 'forra' ? 'forra' : 'vecka');
      return interaction.editReply(await reportPayload(guild, arg === 'forra' ? 'forra' : 'vecka', r.ok ? `✅ Rapporten skickades i <#${r.channelId}>.${r.error ? `\n⚠️ ${r.error}` : ''}` : `❌ ${r.error}`));
    }
    case 'val': return interaction.editReply(await personPayload(guild, interaction.values[0], '', interaction.users?.first()));
    case 'p': return interaction.editReply(await personPayload(guild, arg));
    case 'ut': {
      const r = await activity.clockOut(guild, arg, { by: interaction.user, fast: true });
      await interaction.editReply(await personPayload(guild, arg, r.ok ? `✅ <@${arg}> är utstämplad. Passet blev ${t.formatDuration(r.ms)}.` : `⚪ <@${arg}> är inte i tjänst.`));
      return r.after;
    }
    case 'borta': {
      const ended = await inactivity.endEarly(guild, arg, 'Avslutad av ledningen');
      return interaction.editReply(await personPayload(guild, arg, ended ? '✅ Inaktiviteten är avslutad.' : '⚪ Personen är inte inaktiv just nu.'));
    }
    default: return interaction.editReply(await homePayload(guild));
  }
}

// Godkänn eller neka härifrån: meddelandet i granskningskanalen uppdateras också
async function answerRequest(interaction, rec, yes, reason = null) {
  const { guild } = interaction;
  const problem = inactivity.closedWhy(rec) ?? (rec.to < t.todayStr() ? 'Perioden har redan passerat.' : null);
  if (problem) return interaction.editReply(requestsPayload(guild, `⚪ ${problem}`));
  const after = inactivity.decide(guild, rec, interaction.user, yes, reason);
  await interaction.editReply(requestsPayload(guild, `${yes ? '✅' : '❌'} #${rec.id} för <@${rec.userId}> är ${yes ? 'godkänd' : 'nekad'}. Personen får svar i DM.`));
  await inactivity.refreshReview(guild, db.guild(guild.id), rec);
  return after();
}

async function handleModal(interaction) {
  const { guild } = interaction;
  const g = db.guild(guild.id);
  if (!isManager(interaction.member, g)) return interaction.reply({ content: NOT_ALLOWED, flags: EPHEMERAL });
  const [, action, arg] = interaction.customId.split(':');
  await interaction.deferUpdate();
  const f = (id) => interaction.fields.getTextInputValue(id).trim();
  if (action === 'nej') return answerRequest(interaction, g.inactivity[arg], false, f('reason') || null);
  if (action === 'justera') {
    const minutes = parseMinutes(f('minutes'));
    if (!minutes) return interaction.editReply(await personPayload(guild, arg, `❌ Skriv hela minuter, t.ex. **30** eller **-30** (högst ${MAX_MINUTES}).`));
    const text = await activity.adjustMinutes(guild, interaction.user, arg, minutes, f('reason') || 'Ingen anledning angiven');
    return interaction.editReply(await personPayload(guild, arg, text));
  }
  return null;
}

module.exports = {
  open, handleComponent, handleModal, homePayload, personPayload, parseMinutes,
};
