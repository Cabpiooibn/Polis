// Inaktivitetsanmälan: formulär -> ledningen godkänner/nekar -> roll under perioden
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder,
  TextInputStyle, LabelBuilder, AttachmentBuilder,
} = require('discord.js');
const db = require('../db');
const cards = require('../cards');
const look = require('../look');
const t = require('../time');
const {
  COLORS, EPHEMERAL, embed, send, addRole, removeRole, queueRole, fetchMember, isManager, dm, fetchTextChannel, removeOldPanels, sendFirst,
  ensureBotAccess, fit, inOrder,
} = require('../util');

const MAX_DAYS = 120;

function panelMessage(guild) {
  const brand = look.branding(guild);
  const e = embed(guild, COLORS.gold)
    .setTitle(`📝 Inaktivitetsanmälan · ${look.brandName(guild)}`)
    .setDescription([
      'Ska du vara borta en period? Tryck på knappen nedan och fyll i formuläret.',
      'Ledningen godkänner eller nekar, och du får svar i ett privat meddelande.',
      '',
      'Under godkänd inaktivitet räknas du inte med i veckomålet.',
      'Kommer du tillbaka tidigare? Gå bara i tjänst, så avslutas inaktiviteten automatiskt.',
    ].join('\n'));
  if (brand.thumb) e.setThumbnail(brand.thumb);
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('inact:open').setLabel('Anmäl inaktivitet').setEmoji('📝').setStyle(ButtonStyle.Primary),
    new ButtonBuilder().setCustomId('inact:end').setLabel('Jag är tillbaka').setEmoji('👋').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('inact:list').setLabel('Kalender').setEmoji('📅').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [...brand.topEmbeds, e], components: [row], files: brand.files };
}

// ---------- Inaktivitetskalender ----------
const CAL_DAYS = 28;

// Kalenderns rader: vem är borta vilka dagar (4 veckor från måndag den här veckan)
async function calendarRows(guild, g, from, to, withPending) {
  const statuses = withPending ? ['approved', 'ended', 'pending'] : ['approved', 'ended'];
  const byUser = new Map();
  for (const r of Object.values(g.inactivity)) {
    if (!statuses.includes(r.status)) continue;
    const end = r.status === 'ended' ? (r.endedEarly ?? r.to) : r.to;
    if (r.from > to || end < from) continue;
    if (!byUser.has(r.userId)) byUser.set(r.userId, []);
    byUser.get(r.userId).push({ from: r.from, to: end, status: r.status });
  }
  // först de som är borta nu/snart – profilbilder hämtas bara för de 14 som syns på bilden
  const list = [...byUser.entries()].map(([id, spans]) => ({ id, spans: spans.sort((a, b) => a.from.localeCompare(b.from)) }))
    .sort((a, b) => a.spans[0].from.localeCompare(b.spans[0].from));
  return Promise.all(list.map(async (r, i) => {
    const m = guild.members.cache.get(r.id) ?? (i < 14 ? await fetchMember(guild, r.id) : null);
    const avatar = m && i < 14 ? await cards.loadAvatar(cards.avatarUrl(m.user)).catch(() => null) : null;
    return { ...r, name: cards.memberName(m), avatar };
  }));
}

async function calendarImage(guild, { withPending = false } = {}) {
  const g = db.guild(guild.id);
  const today = t.todayStr();
  const { from } = t.weekRange();
  const to = t.addDays(from, CAL_DAYS - 1);
  const rows = await calendarRows(guild, g, from, to, withPending);
  const png = await cards.calendarCard({
    logo: await look.cardLogo(guild),
    title: 'Inaktivitetskalender',
    subtitle: `${look.brandName(guild)} · ${t.shortDate(from)} – ${t.shortDate(to)}`,
    from, days: CAL_DAYS, today, rows, showPending: withPending,
  });
  return { png, rows };
}

// Panelen med kalendern som bild (text om bilden inte går att rita)
async function panelPayload(guild) {
  try {
    const { png } = await calendarImage(guild);
    const base = panelMessage(guild);
    const e = base.embeds.at(-1).setImage('attachment://inaktivitet.png')
      .setThumbnail(null) // loggan finns redan i bilden (och filen skickas inte med här)
      .setFooter({ text: `${look.brandName(guild)} · kalendern uppdateras automatiskt`, iconURL: guild.iconURL() ?? undefined });
    return { embeds: [e], components: base.components, files: [new AttachmentBuilder(png, { name: 'inaktivitet.png' })], allowedMentions: { parse: [] } };
  } catch (err) {
    console.warn('Kunde inte rita inaktivitetskalendern:', err.message);
    return panelMessage(guild);
  }
}

const postPanel = (guild, channel) => inOrder(`panel:inact:${guild.id}`, () => doPostPanel(guild, channel));
async function doPostPanel(guild, channel) {
  const g = db.guild(guild.id);
  await removeOldPanels(guild, g.config.inactivity);
  await ensureBotAccess(guild, channel);
  const msg = await channel.send(await panelPayload(guild));
  g.config.inactivity = { ...(g.config.inactivity || {}), panelChannel: channel.id, panelMessageId: msg.id };
  g.inactPanelDay = t.todayStr();
  db.save();
  return msg;
}

async function updatePanel(guild) {
  const g = db.guild(guild.id);
  const { panelChannel, panelMessageId } = g.config.inactivity || {};
  if (!panelChannel || !panelMessageId) return;
  g.inactPanelDay = t.todayStr();
  const ch = await fetchTextChannel(guild, panelChannel);
  if (!ch) return;
  let gone = false;
  const msg = await ch.messages.fetch(panelMessageId).catch((err) => { gone = err.code === 10008; return null; });
  // en raderad panel kan ligga kvar i botens minne – då märks det först när den ska ändras
  if (msg) await msg.edit({ ...(await panelPayload(guild)), attachments: [] }).catch((err) => { gone = err.code === 10008; });
  if (gone && g.config.inactivity?.panelMessageId === panelMessageId) await postPanel(guild, ch).catch(() => {}); // panelen raderad – lägg upp en ny
}

// Inaktivitetsloggen
async function logInact(guild, color, text) {
  const ch = db.guild(guild.id).config.inactivity?.logChannel;
  if (ch) await send(guild, ch, { embeds: [embed(guild, color).setDescription(text)], allowedMentions: { parse: [] } });
}

function formModal() {
  return new ModalBuilder()
    .setCustomId('inact:modal')
    .setTitle('Inaktivitetsanmälan')
    .addLabelComponents(
      new LabelBuilder().setLabel('Från datum').setDescription('T.ex. 2026-12-24 eller 24/12')
        .setTextInputComponent(new TextInputBuilder().setCustomId('from').setStyle(TextInputStyle.Short).setPlaceholder('ÅÅÅÅ-MM-DD').setRequired(true).setMaxLength(10)),
      new LabelBuilder().setLabel('Till och med datum').setDescription('Sista dagen du är borta')
        .setTextInputComponent(new TextInputBuilder().setCustomId('to').setStyle(TextInputStyle.Short).setPlaceholder('ÅÅÅÅ-MM-DD').setRequired(true).setMaxLength(10)),
      new LabelBuilder().setLabel('Anledning')
        .setTextInputComponent(new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Paragraph).setPlaceholder('Varför är du borta?').setRequired(true).setMinLength(3).setMaxLength(500)),
    );
}

function denyModal(id) {
  return new ModalBuilder()
    .setCustomId(`inact:denyreason:${id}`)
    .setTitle('Neka inaktivitet')
    .addLabelComponents(
      new LabelBuilder().setLabel('Anledning (skickas till personen)')
        .setTextInputComponent(new TextInputBuilder().setCustomId('reason').setStyle(TextInputStyle.Paragraph).setRequired(false).setMaxLength(400)),
    );
}

const STATUS = {
  pending: { text: '⏳ Väntar på svar', color: COLORS.gold },
  expired: { text: '⌛ Gick ut – ingen hann svara innan perioden var slut', color: COLORS.gray },
  cancelled: { text: '🗑️ Togs tillbaka av medlemmen', color: COLORS.gray },
  approved: { text: '✅ Godkänd', color: COLORS.green },
  denied: { text: '❌ Nekad', color: COLORS.red },
  ended: { text: '🏁 Avslutad', color: COLORS.gray },
};

function reviewEmbed(guild, rec) {
  const st = STATUS[rec.status];
  const days = Math.round((Date.parse(rec.to) - Date.parse(rec.from)) / 86400000) + 1;
  const e = embed(guild, st.color)
    .setTitle(`Inaktivitetsanmälan #${rec.id}`)
    .addFields(
      { name: 'Medlem', value: `<@${rec.userId}>`, inline: true },
      { name: 'Period', value: `${t.prettyDate(rec.from)} – ${t.prettyDate(rec.to)} (${days} ${days === 1 ? 'dag' : 'dagar'})`, inline: true },
      { name: 'Anledning', value: String(rec.reason || '').trim().slice(0, 1000) || '–' },
      { name: 'Status', value: st.text + (rec.handledBy ? ` av <@${rec.handledBy}>` : '') },
    );
  if (rec.denyReason?.trim()) e.addFields({ name: 'Svar', value: rec.denyReason.trim().slice(0, 1000) });
  if (rec.endedEarly) e.addFields({ name: 'Avslutad tidigt', value: `${t.prettyDate(rec.endedEarly)}${rec.endedWhy ? ` – ${rec.endedWhy}` : ''}` });
  if (rec.status === 'pending') {
    const g = db.guild(guild.id);
    const s = g.stats?.[rec.userId];
    let four = 0;
    for (let i = 0; i < 4; i++) four += s?.weeks?.[t.weekKey(t.weekRef(-i))]?.ms || 0;
    e.addFields({
      name: '📊 Aktivitet',
      value: `Senaste 4 veckorna: **${t.formatDuration(four)}**
Senast i tjänst: ${s?.lastOut ? `<t:${t.unix(s.lastOut)}:R>` : (g.duty?.[rec.userId] ? 'i tjänst nu' : 'aldrig')}`,
    });
  }
  return e;
}

function reviewButtons(id) {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`inact:approve:${id}`).setLabel('Godkänn').setEmoji('✅').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId(`inact:deny:${id}`).setLabel('Neka').setEmoji('❌').setStyle(ButtonStyle.Danger),
  );
}

// Är någon godkänd inaktiv under en viss datumperiod? (onlyApproved = bara pågående godkända, inte avslutade)
function inactiveDuring(g, userId, from, to, onlyApproved = false) {
  const ok = onlyApproved ? ['approved'] : ['approved', 'ended'];
  return Object.values(g.inactivity).some((r) => r.userId === userId
    && ok.includes(r.status) && r.from <= to && (r.endedEarly ?? r.to) >= from);
}

async function applyRoles(guild, g, rec) {
  const today = t.todayStr();
  if (rec.status !== 'approved' || rec.from > today || rec.to < today) return;
  if (!rec.startLogged) {
    rec.startLogged = true;
    db.save();
    await logInact(guild, COLORS.gray, `💤 <@${rec.userId}> är inaktiv till och med ${t.prettyDate(rec.to)} (#${rec.id}).`);
  }
  const roleId = g.config.inactivity?.role;
  if (!roleId || rec.roleGiven) return;
  const member = await fetchMember(guild, rec.userId);
  if (member && await addRole(member, roleId, `Inaktivitet #${rec.id}`)) { rec.roleGiven = true; db.save(); }
}

const cancelRow = (id) => new ActionRowBuilder().addComponents(
  new ButtonBuilder().setCustomId(`inact:cancel:${id}`).setLabel('Ta tillbaka anmälan').setEmoji('🗑️').setStyle(ButtonStyle.Danger),
);

// Kom någon tillbaka till servern under sin inaktivitet? Rollerna försvinner när man lämnar – ge rollen igen (schemat gör det).
function onRejoin(guild, userId) {
  const g = db.guild(guild.id);
  let any = false;
  for (const r of Object.values(g.inactivity)) if (r.userId === userId && r.status === 'approved' && r.roleGiven) { r.roleGiven = false; any = true; }
  if (any) db.save();
}

async function handleSubmit(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });
  const g = db.guild(interaction.guild.id);
  const cfg = g.config.inactivity;
  if (!cfg?.reviewChannel) {
    return interaction.editReply('Inaktivitet är inte inställt än. Be ledningen köra `/setup all`.');
  }
  const from = t.parseDate(interaction.fields.getTextInputValue('from'));
  const to = t.parseDate(interaction.fields.getTextInputValue('to'));
  const reason = interaction.fields.getTextInputValue('reason').trim().replace(/\n{3,}/g, '\n\n');
  if (reason.length < 3) return interaction.editReply('❌ Skriv en anledning (minst 3 tecken).');
  if (!from || !to) {
    return interaction.editReply('❌ Jag förstod inte datumen. Skriv till exempel **2026-12-24** eller **24/12**.');
  }
  if (to < from) return interaction.editReply('❌ Slutdatumet kan inte vara före startdatumet.');
  if (to < t.todayStr()) return interaction.editReply('❌ Perioden har redan passerat.');
  if (from > t.addDays(t.todayStr(), 365)) return interaction.editReply('❌ Startdatumet ligger mer än ett år fram. Kolla att årtalet stämmer.');
  if (t.addDays(from, MAX_DAYS) < to) {
    return interaction.editReply(`❌ En anmälan kan vara högst ${MAX_DAYS} dagar.`);
  }

  // samma period två gånger ger bara dubbelt jobb för ledningen
  const dup = Object.values(g.inactivity).find((r) => r.userId === interaction.user.id && ['pending', 'approved'].includes(r.status)
    && r.from <= to && r.to >= from);
  if (dup) {
    // första svaret (med knappen) försvinner när man startar om Discord – ge knappen här också
    return interaction.editReply({
      content: `❌ Du har redan en anmälan som täcker en del av perioden: #${dup.id} ${t.prettyDate(dup.from)} – ${t.prettyDate(dup.to)} (${STATUS[dup.status].text.toLowerCase()}).${dup.status === 'pending' ? ' Ta tillbaka den först om du vill ändra datumen.' : ''}`,
      components: dup.status === 'pending' ? [cancelRow(dup.id)] : [],
    });
  }

  const id = g.nextInactivityId++;
  const rec = {
    id, userId: interaction.user.id, from, to, reason, status: 'pending', createdAt: Date.now(),
    handledBy: null, denyReason: null, roleGiven: false, messageId: null,
  };
  g.inactivity[id] = rec;

  // Granskningskanalen i första hand – går den inte hamnar anmälan i inaktivitets- eller aktivitetsloggen
  const sent = await sendFirst(interaction.guild, [cfg.reviewChannel, cfg.logChannel, g.config.duty?.logChannel], {
    embeds: [reviewEmbed(interaction.guild, rec)],
    components: [reviewButtons(id)],
    allowedMentions: { parse: [] },
  });
  const reviewProblem = sent.problems.find((x) => x.id === cfg.reviewChannel);
  if (!sent.msg) {
    delete g.inactivity[id];
    db.save();
    console.warn(`[${interaction.guild.name}] Inaktivitetsanmälan kunde inte skickas: ${sent.problems.map((x) => `#${interaction.guild.channels.cache.get(x.id)?.name ?? x.id}: ${x.why}`).join('; ')}`);
    return interaction.editReply(`❌ Anmälan kunde inte skickas till ledningen – boten kan inte skriva i granskningskanalen <#${cfg.reviewChannel}> (${reviewProblem?.why ?? 'okänt fel'}). Säg till ledningen: de fixar det med \`/setup all\` eller genom att ge boten **Visa kanal** och **Skicka meddelanden** i kanalen.`);
  }
  rec.messageId = sent.msg.id;
  rec.channelId = sent.channelId;
  db.save();
  if (sent.channelId !== cfg.reviewChannel) {
    await sent.msg.reply({
      content: `⚠️ Granskningskanalen <#${cfg.reviewChannel}> gick inte (${reviewProblem?.why ?? 'okänt fel'}), så anmälan hamnade här. Godkänn eller neka som vanligt – och fixa kanalen med \`/setup all\` eller under 💤 Inaktivitet i \`/inställningar\`.`,
      allowedMentions: { parse: [] },
    }).catch(() => {});
  }
  await logInact(interaction.guild, COLORS.gold, `📝 <@${rec.userId}> anmälde inaktivitet #${id} · ${t.prettyDate(from)} – ${t.prettyDate(to)} · väntar på svar`);
  return interaction.editReply({
    content: `✅ Din anmälan (#${id}) för **${t.prettyDate(from)} – ${t.prettyDate(to)}** är skickad till ledningen. Du får svar i DM.`,
    components: [cancelRow(id)],
  });
}

// Svaret när man är tillbaka – med en knapp för att gå i tjänst direkt
function backPayload(ended) {
  if (!ended) return { content: 'Du har ingen pågående inaktivitet.', components: [] };
  return {
    content: '👋 Din inaktivitet är avslutad. Välkommen tillbaka!',
    components: [new ActionRowBuilder().addComponents(
      new ButtonBuilder().setCustomId('duty:in:u').setLabel('Gå i tjänst').setEmoji('🟢').setStyle(ButtonStyle.Success),
    )],
  };
}

// Medlemmen tar tillbaka sin anmälan innan ledningen har svarat
async function handleCancel(interaction, idStr) {
  const g = db.guild(interaction.guild.id);
  const rec = g.inactivity[idStr];
  if (!rec || rec.userId !== interaction.user.id) return interaction.reply({ content: 'Anmälan hittades inte.', flags: EPHEMERAL });
  if (rec.status !== 'pending') {
    const tip = rec.status === 'approved' ? ' Är du tillbaka tidigare? Tryck **Jag är tillbaka** i panelen.' : '';
    return interaction.update({ content: `Anmälan #${rec.id} kan inte tas tillbaka – den är redan hanterad (${STATUS[rec.status].text}).${tip}`, components: [] });
  }
  rec.status = 'cancelled';
  rec.handledBy = interaction.user.id;
  db.save();
  await interaction.update({ content: `🗑️ Du tog tillbaka anmälan #${rec.id} (${t.prettyDate(rec.from)} – ${t.prettyDate(rec.to)}).`, components: [] });
  await refreshReview(interaction.guild, g, rec);
  await logInact(interaction.guild, COLORS.gray, `🗑️ <@${rec.userId}> tog tillbaka inaktivitet #${rec.id} · ${t.prettyDate(rec.from)} – ${t.prettyDate(rec.to)}`);
  return null;
}

async function handleButton(interaction) {
  const [, action, idStr] = interaction.customId.split(':');
  if (action === 'open') {
    if (!db.guild(interaction.guild.id).config.inactivity?.reviewChannel) {
      return interaction.reply({ content: 'Inaktivitet är inte inställt än. Be ledningen köra `/setup all`.', flags: EPHEMERAL });
    }
    return interaction.showModal(formModal());
  }
  if (action === 'end') {
    await interaction.deferReply({ flags: EPHEMERAL });
    const ended = await endEarly(interaction.guild, interaction.user.id, 'Avslutad av medlemmen');
    return interaction.editReply(backPayload(ended));
  }
  if (action === 'list') return handleList(interaction);
  if (action === 'cancel') return handleCancel(interaction, idStr);

  const g = db.guild(interaction.guild.id);
  const rec = g.inactivity[idStr];
  if (!isManager(interaction.member, g)) {
    return interaction.reply({ content: '⛔ Bara ledningen kan godkänna eller neka.', flags: EPHEMERAL });
  }
  if (!rec) return interaction.reply({ content: 'Anmälan hittades inte.', flags: EPHEMERAL });
  if (rec.status !== 'pending') {
    return interaction.reply({ content: `Anmälan är redan hanterad (${STATUS[rec.status].text}).`, flags: EPHEMERAL });
  }

  if (rec.to < t.todayStr()) {
    rec.status = 'expired';
    db.save();
    return interaction.update({ embeds: [reviewEmbed(interaction.guild, rec)], components: [], allowedMentions: { parse: [] } });
  }
  if (action === 'approve') {
    rec.status = 'approved';
    rec.handledBy = interaction.user.id;
    db.save();
    await interaction.update({ embeds: [reviewEmbed(interaction.guild, rec)], components: [], allowedMentions: { parse: [] } });
    await applyRoles(interaction.guild, g, rec);
    await updatePanel(interaction.guild).catch(() => {});
    await logInact(interaction.guild, COLORS.green, `✅ Inaktivitet #${rec.id} för <@${rec.userId}> **godkänd** av <@${rec.handledBy}> · ${t.prettyDate(rec.from)} – ${t.prettyDate(rec.to)}`);
    const user = await interaction.client.users.fetch(rec.userId).catch(() => null);
    if (user) {
      await dm(user, { embeds: [embed(interaction.guild, COLORS.green)
        .setTitle('✅ Din inaktivitet är godkänd')
        .setDescription(`Period: **${t.prettyDate(rec.from)} – ${t.prettyDate(rec.to)}**\nVi ses när du är tillbaka!`)] });
    }
    return null;
  }
  if (action === 'deny') return interaction.showModal(denyModal(rec.id));
  return null;
}

async function handleDenyReason(interaction) {
  const id = interaction.customId.split(':')[2];
  const g = db.guild(interaction.guild.id);
  if (!isManager(interaction.member, g)) return interaction.reply({ content: '⛔ Bara ledningen kan neka.', flags: EPHEMERAL });
  const rec = g.inactivity[id];
  if (!rec || rec.status !== 'pending') {
    return interaction.reply({ content: 'Anmälan är redan hanterad.', flags: EPHEMERAL });
  }
  rec.status = 'denied';
  rec.handledBy = interaction.user.id;
  rec.denyReason = interaction.fields.getTextInputValue('reason').trim() || null;
  db.save();
  const payload = { embeds: [reviewEmbed(interaction.guild, rec)], components: [], allowedMentions: { parse: [] } };
  if (interaction.isFromMessage()) await interaction.update(payload);
  else await interaction.reply({ content: 'Nekad.', flags: EPHEMERAL });
  await logInact(interaction.guild, COLORS.red, `❌ Inaktivitet #${rec.id} för <@${rec.userId}> **nekad** av <@${rec.handledBy}>${rec.denyReason ? ` · ${rec.denyReason.slice(0, 200)}` : ''}`);
  const user = await interaction.client.users.fetch(rec.userId).catch(() => null);
  if (user) {
    await dm(user, { embeds: [embed(interaction.guild, COLORS.red)
      .setTitle('❌ Din inaktivitet nekades')
      .setDescription(`Period: ${t.prettyDate(rec.from)} – ${t.prettyDate(rec.to)}${rec.denyReason ? `\n\n**Svar från ledningen:** ${rec.denyReason}` : ''}`)] });
  }
  return null;
}

// Körs varje minut: ge roll när perioden börjar, ta bort när den slutar
async function tick(client) {
  const today = t.todayStr();
  for (const guildId of db.allGuildIds()) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild || guild.available === false) continue; // inte med längre, eller Discord har problem med servern
    const g = db.guild(guildId);
    // en gång om dagen: glöm avslutade anmälningar som är mer än ett år gamla (så att datafilen inte växer för evigt)
    if (g.inactPruneDay !== today) {
      g.inactPruneDay = today;
      const cut = t.addDays(today, -365);
      for (const [id, r] of Object.entries(g.inactivity)) {
        if (!['pending', 'approved'].includes(r.status) && (r.endedEarly ?? r.to) < cut) delete g.inactivity[id];
      }
      db.save();
    }
    let changed = false;
    for (const rec of Object.values(g.inactivity)) {
      if (rec.status === 'approved' && rec.to < today) changed = true;
      if (rec.status === 'pending' && rec.to < today) {
        rec.status = 'expired';
        db.save();
        await refreshReview(guild, g, rec);
        await logInact(guild, COLORS.gray, `⌛ Inaktivitet #${rec.id} för <@${rec.userId}> gick ut – ingen hann svara innan perioden var slut.`);
        continue;
      }
      if (rec.status !== 'approved') continue;
      if (rec.to < today) {
        rec.status = 'ended';
        db.save();
        const stillInactive = Object.values(g.inactivity).some((r) => r !== rec && r.userId === rec.userId
          && r.status === 'approved' && r.from <= today && r.to >= today);
        const member = await fetchMember(guild, rec.userId);
        if (!stillInactive && (!member || !(await removeRole(member, g.config.inactivity?.role, `Inaktivitet #${rec.id} slut`)))) {
          queueRole(g, rec.userId, g.config.inactivity?.role, false, 'inact'); // försök igen om en minut (har hen lämnat glöms det)
        }
        if (member) {
          member.send(`👋 Din inaktivitet i **${guild.name}** är slut. Välkommen tillbaka!`).catch(() => {});
        }
        await refreshReview(guild, g, rec);
        await logInact(guild, COLORS.gray, `🏁 Inaktivitet #${rec.id} för <@${rec.userId}> är slut (${t.prettyDate(rec.from)} – ${t.prettyDate(rec.to)}).`);
      } else {
        await applyRoles(guild, g, rec);
      }
    }
    // Kalendern i panelen: ny dag eller någon inaktivitet tog slut
    if (g.config.inactivity?.panelMessageId && (changed || g.inactPanelDay !== today)) await updatePanel(guild).catch(() => {});
  }
}

// Avsluta pågående godkänd inaktivitet i förtid (t.ex. när man går i tjänst)
async function endEarly(guild, userId, why) {
  const g = db.guild(guild.id);
  const today = t.todayStr();
  const active = Object.values(g.inactivity).filter((r) => r.userId === userId && r.status === 'approved' && r.from <= today && r.to >= today);
  const upcoming = Object.values(g.inactivity).filter((r) => r.userId === userId && r.status === 'approved' && r.from > today);
  if (!active.length) return false;
  for (const rec of active) {
    rec.status = 'ended';
    rec.endedEarly = today;
    rec.endedWhy = why;
    await refreshReview(guild, g, rec);
    await logInact(guild, COLORS.green, `👋 <@${userId}> är tillbaka – inaktivitet #${rec.id} avslutades i förtid (${why.toLowerCase()}).`);
  }
  db.save();
  await updatePanel(guild).catch(() => {});
  if (!upcoming.some((r) => r.from <= today)) {
    const member = await fetchMember(guild, userId);
    if (!member || !(await removeRole(member, g.config.inactivity?.role, 'Inaktivitet avslutad i förtid'))) queueRole(g, userId, g.config.inactivity?.role, false, 'inact');
  }
  return true;
}

async function refreshReview(guild, g, rec) {
  const channelId = rec.channelId ?? g.config.inactivity?.reviewChannel;
  if (!channelId || !rec.messageId) return;
  const ch = await fetchTextChannel(guild, channelId);
  const msg = await ch?.messages.fetch(rec.messageId).catch(() => null);
  await msg?.edit({ embeds: [reviewEmbed(guild, rec)], components: rec.status === 'pending' ? [reviewButtons(rec.id)] : [], allowedMentions: { parse: [] } }).catch(() => {});
}

async function handleSlash(interaction) {
  const sub = interaction.options.getSubcommand();
  const g = db.guild(interaction.guild.id);
  if (sub === 'anmäl') {
    if (!g.config.inactivity?.reviewChannel) {
      return interaction.reply({ content: 'Inaktivitet är inte inställt än. Be ledningen köra `/setup all`.', flags: EPHEMERAL });
    }
    return interaction.showModal(formModal());
  }
  if (sub === 'avsluta') {
    await interaction.deferReply({ flags: EPHEMERAL });
    const ended = await endEarly(interaction.guild, interaction.user.id, 'Avslutad av medlemmen');
    return interaction.editReply(backPayload(ended));
  }
  if (sub === 'lista') return handleList(interaction);
  return null;
}

async function handleList(interaction) {
  await interaction.deferReply({ flags: EPHEMERAL });
  const g = db.guild(interaction.guild.id);
  const today = t.todayStr();
  const list = Object.values(g.inactivity)
    .filter((r) => r.status === 'approved' && r.to >= today)
    .sort((a, b) => a.from.localeCompare(b.from));
  const now = list.filter((r) => r.from <= today);
  const later = list.filter((r) => r.from > today);
  const line = (r) => `• <@${r.userId}> – ${t.prettyDate(r.from)} – ${t.prettyDate(r.to)}`;
  const pending = Object.values(g.inactivity).filter((r) => r.status === 'pending').length;
  const e = embed(interaction.guild, COLORS.gold)
    .setTitle('📝 Inaktivitet')
    .addFields(
      { name: `Inaktiva nu (${now.length})`, value: fit(now.map(line), 1024, 'Ingen') },
      { name: `Kommande (${later.length})`, value: fit(later.map(line), 1024, 'Ingen') },
    );
  if (pending) e.setDescription(`⏳ ${pending} ${pending === 1 ? 'anmälan väntar' : 'anmälningar väntar'} på svar.`);
  const files = [];
  try {
    // ledningen ser även anmälningar som väntar på svar
    const { png } = await calendarImage(interaction.guild, { withPending: isManager(interaction.member, g) });
    files.push(new AttachmentBuilder(png, { name: 'inaktivitet.png' }));
    e.setImage('attachment://inaktivitet.png');
  } catch (err) { console.warn('Kunde inte rita inaktivitetskalendern:', err.message); }
  return interaction.editReply({ embeds: [e], files, allowedMentions: { parse: [] } });
}

module.exports = {
  calendarImage, panelPayload, panelMessage, postPanel, updatePanel, handleButton, handleSubmit, handleDenyReason, handleList, handleSlash, tick, inactiveDuring, endEarly, onRejoin,
};
