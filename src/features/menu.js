// /inställningar – hela setupen med knappar och listor (perfekt på mobilen)
const {
  ChannelSelectMenuBuilder, RoleSelectMenuBuilder, UserSelectMenuBuilder,
  ChannelType, ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder, PermissionFlagsBits,
} = require('discord.js');
const {
  custom: btn, toggle, row, button, GREEN, BLUE, GRAY,
} = require('../buttons');
const db = require('../db');
const look = require('../look');
const {
  EPHEMERAL, embed, roleProblem, managerRoles, managerUsers, setPanelChannel, isManager, ensureBotAccess, leadSummary, roleClash, powerful, fetchMember,
} = require('../util');
const activity = require('./activity');
const inactivity = require('./inactivity');
const welcome = require('./welcome');
const structure = require('./structure');
const leaders = require('./leaders');

const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const ch = (id) => (id ? `<#${id}>` : '`–`');
const ro = (id) => (id ? `<@&${id}>` : '`–`');
const ok = (v) => (v ? '✅' : '⬜');

// ----- hjälp -----
// Förvalda värden får bara peka på kanaler/roller som finns kvar, annars vägrar Discord visa menyn
function chSelect(guild, id, placeholder, current) {
  const s = new ChannelSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).setChannelTypes(...TEXT).setMinValues(0).setMaxValues(1);
  if (current && guild.channels.cache.has(current)) s.setDefaultChannels(current);
  return row(s);
}
function roleSelect(guild, id, placeholder, current, max = 1) {
  const s = new RoleSelectMenuBuilder().setCustomId(id).setPlaceholder(placeholder).setMinValues(0).setMaxValues(max);
  const cur = [...new Set([].concat(current || []))].filter((r) => r && guild.roles.cache.has(r)).slice(0, max);
  if (cur.length) s.setDefaultRoles(...cur);
  return row(s);
}
const back = () => btn('menu:main', 'Tillbaka', '⬅️');
function channelProblem(guild, channelId) {
  const channel = guild.channels.cache.get(channelId);
  if (!channel) return null;
  const perms = channel.permissionsFor(guild.members.me);
  const need = [[PermissionFlagsBits.ViewChannel, 'Visa kanal'], [PermissionFlagsBits.SendMessages, 'Skicka meddelanden'], [PermissionFlagsBits.EmbedLinks, 'Bädda in länkar'], [PermissionFlagsBits.AttachFiles, 'Bifoga filer']];
  const missing = need.filter(([bit]) => !perms?.has(bit)).map(([, n]) => n);
  return missing.length ? `Boten saknar **${missing.join(', ')}** i ${channel}.` : null;
}

// Inställda kanaler som inte finns längre (t.ex. raderade av misstag)
function gone(guild, c) {
  const list = [['tjänstepanelen', c.duty?.panelChannel], ['aktivitetsloggen', c.duty?.logChannel], ['inaktivitetspanelen', c.inactivity?.panelChannel],
    ['ansökningar', c.inactivity?.reviewChannel], ['inaktivitetsloggen', c.inactivity?.logChannel], ['veckorapporten', c.req?.channel], ['påminnelser', c.req?.reminderChannel],
    ['påminnelsen att stämpla ut', c.duty?.remindChannel], ['välkomst', c.welcome?.channel]];
  return list.filter(([, id]) => id && !guild.channels.cache.has(id)).map(([n]) => n);
}

// Roller boten ska dela ut men inte kan (fel ordning, raderad) och behörigheter som saknas – visas överst i menyn
function roleIssues(guild, c) {
  const out = [];
  const me = guild.members.me;
  const need = [['Hantera roller', PermissionFlagsBits.ManageRoles], ['Bifoga filer', PermissionFlagsBits.AttachFiles],
    ['Bädda in länkar', PermissionFlagsBits.EmbedLinks], ['Skicka meddelanden', PermissionFlagsBits.SendMessages]];
  const missing = need.filter(([, bit]) => me && !me.permissions.has(bit)).map(([n]) => n);
  if (missing.length) out.push(`Boten saknar behörigheten ${missing.map((n) => `**${n}**`).join(', ')}.`);
  const lead = managerRoles({ config: c });
  const start = c.welcome?.disabled ? null : c.welcome?.role;
  for (const [name, id] of [['I Tjänst', c.duty?.role], ['Inaktiv', c.inactivity?.role], ['Startrollen', start]]) {
    if (!id || missing.includes('Hantera roller') || lead.includes(id)) continue; // ledningsroller: se nedan
    const problem = roleProblem(guild, id);
    if (problem) out.push(`${name}: ${problem}`);
  }
  if (c.req?.role && !guild.roles.cache.has(c.req.role)) out.push('Polisrollen finns inte längre – välj en ny under 🎯 Veckomål.');
  if (c.req?.role && !lead.includes(c.req.role) && powerful(guild.roles.cache.get(c.req.role))) out.push('Polisrollen har behörigheten **Hantera server** eller **Administratör** – då kan alla poliser ändra allt. Ta bort den från rollen i Serverinställningar › Roller.');
  if (start && lead.includes(start)) out.push('Startrollen är samma som ledningens roll, så boten ger den inte till nya medlemmar. Välj en annan under 👋 Välkomst.');
  if (c.req?.role && lead.includes(c.req.role)) out.push('Polisrollen är vald som ledning – då kan alla poliser ändra allt. Välj ledningens egen roll under 👑 Välj ledning.');
  for (const [name, id] of [['Tjänstrollen', c.duty?.role], ['Inaktiv-rollen', c.inactivity?.role]]) {
    if (id && lead.includes(id)) out.push(`${name} är vald som ledning – då kan alla som får den ändra allt. Välj ledningens egen roll under 👑 Välj ledning.`);
    if (id && id === c.req?.role) out.push(`${name} är samma som polisrollen – då tappar folk polisrollen. Välj en egen roll.`);
  }
  return out;
}

// ----- vyer -----
function mainView(guild, note = '') {
  const c = db.guild(guild.id).config;
  const has = (id) => Boolean(id && guild.channels.cache.has(id)); // kanalen finns kvar
  const hasLead = managerRoles(db.guild(guild.id)).length + managerUsers(db.guild(guild.id)).length > 0;
  // blå = inte inställt än, grå = klart
  const part = (id, label, emoji, done) => btn(`menu:${id}`, label, emoji, done ? GRAY : BLUE);
  const e = embed(guild)
    .setTitle(`⚙️ Inställningar · ${look.brandName(guild)}`)
    .setDescription([
      'Välj vad du vill ställa in. Allt sparas direkt. **Blå** knappar är inte klara än.',
      '',
      `${ok(has(c.duty?.panelChannel))} **🚓 Aktivitet:** tjänstepanel, logg, tjänstroll och tider`,
      `${ok(c.req?.role)} **🎯 Veckomål:** mål, rapport och påminnelser`,
      `${ok(has(c.inactivity?.reviewChannel))} **💤 Inaktivitet:** panel, ansökningar, logg och roll`,
      `${ok(hasLead)} **👑 Välj ledning:** vilka roller och personer som är ledning`,
      `✅ **🎨 Utseende:** namn, färg, banner och logga`,
      `${ok(has(c.welcome?.channel) && !c.welcome?.disabled)} **👋 Välkomst:** meddelande, bildkort och startroll`,
      '',
      '⚡ **Fixa allt** gör samma sak som `/setup all`: hittar det som finns, skapar det som saknas och kopplar ihop allt.',
      ...(gone(guild, c).length ? [`\n⚠️ Borttagna kanaler: ${gone(guild, c).join(', ')} – tryck **⚡ Fixa allt** eller välj nya.`] : []),
      ...roleIssues(guild, c).map((x) => `⚠️ ${x}`),
      note ? `\n${note}` : '',
    ].join('\n'));
  return {
    embeds: [e],
    components: [
      row(part('duty', 'Aktivitet', '🚓', has(c.duty?.panelChannel)), part('req', 'Veckomål', '🎯', c.req?.role), part('inact', 'Inaktivitet', '💤', has(c.inactivity?.reviewChannel))),
      row(part('lead', 'Välj ledning', '👑', hasLead), part('look', 'Utseende', '🎨', true), part('welcome', 'Välkomst', '👋', has(c.welcome?.channel) && !c.welcome?.disabled)),
      row(btn('menu:build', 'Fixa allt', '⚡', GREEN), button('leadBack', { label: 'Ledning' }), btn('menu:close', 'Stäng', '✖️')),
    ],
    files: [],
    attachments: [],
  };
}

function dutyView(guild, note = '') {
  const d = activity.cfg(db.guild(guild.id));
  const e = embed(guild)
    .setTitle('🚓 Aktivitet')
    .setDescription([
      `**Tjänstepanel:** ${ch(d.panelChannel)}${d.panelMessageId ? ' (upplagd)' : ''}`,
      `**Aktivitetslogg:** ${ch(d.logChannel)}`,
      `**Tjänstroll:** ${ro(d.role)}`,
      `**"Är du kvar?":** ${d.checkHours ? `efter ${d.checkHours} h` : 'av'} · **Längsta pass:** ${d.maxHours} h`,
      `**⏰ Påminnelse att stämpla ut:** ${d.remindEvery ? `${d.remindEvery === 1 ? 'varje timme' : `var ${d.remindEvery}:e timme`} i ${ch(d.remindChannel || d.panelChannel)}${d.remindChannel ? '' : ' (tjänstekanalen)'} – pingar ${ro(d.role)} när någon är i tjänst` : 'av'}`,
      '',
      'Välj kanaler och roll nedan. Tryck sedan på **Lägg upp panelen**.',
      note ? `\n${note}` : '',
    ].join('\n'));
  return {
    embeds: [e],
    components: [
      chSelect(guild, 'menu:set:duty.panelChannel', '📌 Kanal för tjänstepanelen', d.panelChannel),
      chSelect(guild, 'menu:set:duty.logChannel', '📊 Kanal för aktivitetsloggen', d.logChannel),
      roleSelect(guild, 'menu:set:duty.role', '🟢 Roll när man är i tjänst', d.role),
      chSelect(guild, 'menu:set:duty.remindChannel', '⏰ Kanal för påminnelsen att stämpla ut', d.remindChannel),
      row(
        btn('menu:act:dutyPanel', 'Lägg upp panelen', '📌', GREEN, !d.panelChannel),
        btn('menu:act:dutyTimes', 'Ändra tider', '⏱️'),
        btn('menu:act:dutyRemind', 'Påminnelse', '⏰'),
        btn('menu:act:dutyRemindNow', 'Testa påminnelse', '📣', GRAY, !(d.remindChannel || d.panelChannel)),
        back(),
      ),
    ],
  };
}

function reqView(guild, note = '') {
  const r = db.guild(guild.id).config.req || {};
  const e = embed(guild)
    .setTitle('🎯 Veckomål')
    .setDescription([
      `**Polisroll** (målet gäller den): ${ro(r.role)}`,
      `**Personligt mål:** ${r.hours ? `${r.hours} h per vecka` : '–'} · **Lagmål:** ${r.teamHours ? `${r.teamHours} h` : '–'}`,
      `**Veckorapport** (måndag 00:05): ${ch(r.channel)}`,
      `**Påminnelser** (fredag 18:00): ${r.reminders ? 'på' : 'av'} · kanal ${ch(r.reminderChannel)}`,
      `**Flagga inaktiva efter:** ${r.inactiveDays || 14} dagar`,
      '',
      require('./report').statusLine(guild),
      note ? `\n${note}` : '',
    ].join('\n'));
  return {
    embeds: [e],
    components: [
      roleSelect(guild, 'menu:set:req.role', '👮 Polisroll – vilka veckomålet gäller', r.role),
      chSelect(guild, 'menu:set:req.channel', '🏆 Kanal för veckorapporten', r.channel),
      chSelect(guild, 'menu:set:req.reminderChannel', '🔔 Kanal för påminnelser', r.reminderChannel),
      row(btn('menu:act:reqHours', 'Ändra mål', '🎯', BLUE), toggle('menu:act:reqRemind', 'Påminnelser', r.reminders, '🔔'), btn('menu:act:reqPanel', 'Panel', '📌', GREEN, !r.channel), btn('menu:act:reqSend', 'Skicka nu', '📤'), back()),
    ],
  };
}

function inactView(guild, note = '') {
  const i = db.guild(guild.id).config.inactivity || {};
  const e = embed(guild)
    .setTitle('💤 Inaktivitet')
    .setDescription([
      `**Panel** (knappen för anmälan): ${ch(i.panelChannel)}${i.panelMessageId ? ' (upplagd)' : ''}`,
      `**Ansökningar** (ledningen godkänner): ${ch(i.reviewChannel)}`,
      `**Inaktivitetslogg:** ${ch(i.logChannel)}`,
      `**Inaktivroll:** ${ro(i.role)}`,
      ...(i.reviewChannel && channelProblem(guild, i.reviewChannel) ? [`⚠️ ${channelProblem(guild, i.reviewChannel)} Anmälningar hamnar i loggen tills det är fixat – välj kanalen igen nedan så försöker boten fixa det.`] : []),
      `**Varna inaktiva:** ${i.warn === false ? 'av' : `på – poliser som inte varit i tjänst på ${db.guild(guild.id).config.req?.inactiveDays || 14} dagar får en påminnelse i DM och ledningen får veta (varje dag kl. 12)`}`,
      note ? `\n${note}` : '',
    ].join('\n'));
  return {
    embeds: [e],
    components: [
      chSelect(guild, 'menu:set:inactivity.panelChannel', '📝 Kanal för inaktivitetspanelen', i.panelChannel),
      chSelect(guild, 'menu:set:inactivity.reviewChannel', '📥 Kanal där ledningen godkänner', i.reviewChannel),
      chSelect(guild, 'menu:set:inactivity.logChannel', '💤 Kanal för inaktivitetsloggen', i.logChannel),
      roleSelect(guild, 'menu:set:inactivity.role', '💤 Roll under inaktivitet', i.role),
      row(
        btn('menu:act:inactPanel', 'Lägg upp panelen', '📌', GREEN, !i.panelChannel || !i.reviewChannel),
        toggle('menu:act:inactWarn', 'Varna inaktiva', i.warn !== false, '🚨'),
        btn('menu:act:inactList', 'Visa inaktiva', '📋'),
        back(),
      ),
    ],
  };
}

const MAX_LEAD_ROLES = 5;
const MAX_LEAD_USERS = 15;
function leadView(guild, note = '') {
  const g = db.guild(guild.id);
  const roles = managerRoles(g);
  const users = managerUsers(g).filter((id) => guild.members.cache.has(id));
  const above = g.config.leadAbove !== false;
  const e = embed(guild)
    .setTitle('👑 Välj ledning')
    .setDescription([
      `**Roller:** ${roles.length ? roles.map(ro).join(' ') : '`–`'}`,
      `**Personer:** ${users.length ? users.map((id) => `<@${id}>`).join(' ') : '`–`'}`,
      ...(roles.length ? [leadSummary(guild, g)] : []),
      '',
      'Välj i listorna nedan. Den som inte är markerad är inte ledning. Serverägaren och de med *Hantera server* är alltid ledning.',
      'Ledningen kan använda `/ledning` och `/inställningar`, och ser loggarna och granskningskanalen.',
      note ? `\n${note}` : '',
    ].join('\n'));
  const people = new UserSelectMenuBuilder().setCustomId('menu:set:managerUsers').setPlaceholder('👤 Välj personer som är ledning').setMinValues(0).setMaxValues(MAX_LEAD_USERS);
  if (users.length) people.setDefaultUsers(...users.slice(0, MAX_LEAD_USERS));
  return {
    embeds: [e],
    components: [
      roleSelect(guild, 'menu:set:managerRoles', '👑 Välj roller som är ledning', roles, MAX_LEAD_ROLES),
      row(people),
      row(toggle('menu:act:leadAbove', 'Roller ovanför räknas', above, '⬆️'), button('leadBack', { label: 'Ledning' }), btn('menu:main', 'Inställningar', '⚙️')),
    ],
    allowedMentions: { parse: [] },
  };
}

function lookView(guild, note = '') {
  const l = look.look(guild);
  const brand = look.branding(guild);
  const e = embed(guild)
    .setTitle('🎨 Utseende')
    .setDescription([
      `**Namn:** ${look.brandName(guild)} · **Färg:** #${(l.color ?? 0).toString(16).padStart(6, '0').toUpperCase()}`,
      `**Banner:** ${l.banner ? (l.bannerExt ? 'egen' : 'IceBear-standard') : 'av'} · **Logga:** ${l.logo ? (l.logoExt ? 'egen' : 'IceBear-standard') : 'av'}`,
      '',
      'Egen bild? Skriv `/setup utseende` och välj en bild under `banner` eller `logga`.',
      note ? `\n${note}` : '',
    ].join('\n'));
  if (brand.thumb) e.setThumbnail(brand.thumb);
  return {
    embeds: [...brand.topEmbeds, e],
    files: brand.files,
    attachments: [],
    components: [
      row(btn('menu:act:lookEdit', 'Namn & färg', '✏️', BLUE), toggle('menu:act:lookBanner', 'Banner', l.banner, '🖼️'), toggle('menu:act:lookLogo', 'Logga', l.logo, '🛡️')),
      row(btn('menu:act:lookReset', 'Återställ IceBear', '↩️'), btn('menu:act:lookApply', 'Uppdatera panelerna', '🔄', GREEN), back()),
    ],
  };
}

function welcomeView(guild, note = '') {
  const w = db.guild(guild.id).config.welcome || {};
  const e = embed(guild)
    .setTitle('👋 Välkomst')
    .setDescription([
      `**Status:** ${w.channel && !w.disabled ? 'på' : 'av'} · **Kanal:** ${ch(w.channel)} · **Startroll:** ${ro(w.role)}`,
      `**Text:** ${w.text ? `\`${w.text.slice(0, 200).replace(/`/g, "'")}\`` : 'standard'}`,
      `**Bildkort:** ${w.image === false ? 'av' : 'på'} (profilbild, namn och medlemsnummer)`,
      ...(w.role && roleProblem(guild, w.role) ? [`\n⚠️ **Startrollen ges inte:** ${roleProblem(guild, w.role)}`] : []),
      note ? `\n${note}` : '',
    ].join('\n'));
  return {
    embeds: [e],
    components: [
      chSelect(guild, 'menu:set:welcome.channel', '👋 Kanal för välkomstmeddelanden', w.channel),
      roleSelect(guild, 'menu:set:welcome.role', '🎟️ Startroll för nya medlemmar', w.role),
      row(btn('menu:act:welcomeText', 'Ändra text', '✏️'), toggle('menu:act:welcomeToggle', 'Välkomst', Boolean(w.channel && !w.disabled), '👋', !w.channel), toggle('menu:act:welcomeImage', 'Bild', w.image !== false, '🖼️'), btn('menu:act:welcomeTest', 'Testa', '🧪', GREEN, !w.channel), back()),
    ],
  };
}

const VIEWS = {
  main: mainView, duty: dutyView, req: reqView, inact: inactView, lead: leadView, look: lookView, welcome: welcomeView,
};
const SECTION_OF = {
  duty: 'duty', inactivity: 'inact', req: 'req', welcome: 'welcome',
};

// ----- modaler -----
function modal(id, title, fields) {
  const m = new ModalBuilder().setCustomId(id).setTitle(title);
  m.addLabelComponents(...fields.map((f) => {
    const input = new TextInputBuilder().setCustomId(f.id).setStyle(f.long ? TextInputStyle.Paragraph : TextInputStyle.Short)
      .setRequired(Boolean(f.required)).setMaxLength(f.max ?? 100);
    const value = String(f.value ?? '').slice(0, f.max ?? 100);
    if (value) input.setValue(value);
    const label = new LabelBuilder().setLabel(f.label).setTextInputComponent(input);
    if (f.desc) label.setDescription(f.desc);
    return label;
  }));
  return m;
}

const num = (v, min, max) => {
  const n = Number(String(v).replace(',', '.').trim());
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
};

// ----- händelser -----
// Ledningen (och alla ovanför den) får ändra inställningarna
function allowed(interaction) {
  return isManager(interaction.member, db.guild(interaction.guild.id));
}
const NOT_ALLOWED = '⛔ Bara ledningen (eller roller ovanför ledningen) kan ändra inställningarna.';

async function open(interaction) {
  if (!allowed(interaction)) return interaction.reply({ content: NOT_ALLOWED, flags: EPHEMERAL });
  const v = mainView(interaction.guild);
  delete v.attachments;
  return interaction.reply({ ...v, flags: EPHEMERAL });
}

async function handleComponent(interaction) {
  if (!allowed(interaction)) return interaction.reply({ content: NOT_ALLOWED, flags: EPHEMERAL });
  const { guild } = interaction;
  const g = db.guild(guild.id);
  const parts = interaction.customId.split(':');

  if (parts[1] === 'close') return interaction.update({ content: '✅ Stängt.', embeds: [], components: [], attachments: [] });
  if (parts[1] === 'build') {
    // Samma som /setup all, utan egna val
    const none = () => null;
    return require('./setupall').run(interaction, {
      getChannel: none, getRole: none, getNumber: none, getBoolean: none, getString: none, getInteger: none,
    });
  }
  if (parts[1] === 'lead' && managerUsers(g).some((id) => !guild.members.cache.has(id))) {
    // hämta de valda personerna, annars syns de inte i listan
    await interaction.deferUpdate();
    await Promise.all(managerUsers(g).map((id) => fetchMember(guild, id)));
    return interaction.editReply(withAttachments(leadView(guild)));
  }
  if (VIEWS[parts[1]]) return interaction.update(withAttachments(VIEWS[parts[1]](guild)));

  // menu:set:<sökväg>
  if (parts[1] === 'set') {
    const key = parts[2];
    const values = interaction.values ?? [];
    if (key === 'managerRoles' || key === 'managerUsers') {
      await interaction.deferUpdate(); // kanalernas behörigheter kan ta en stund
      const rows = await leaders.change(interaction, key === 'managerRoles' ? { roles: values } : { users: values });
      return interaction.editReply(withAttachments(leadView(guild, rows.join('\n'))));
    }
    const notes = [];
    const [section, field] = key.split('.');
    const clash = field === 'role' && values[0] ? roleClash(guild, g, section, values[0]) : null;
    if (clash) return interaction.update(withAttachments(VIEWS[SECTION_OF[section]](guild, `❌ Inte sparat: ${clash}`)));
    const oldRole = g.config[section]?.role ?? null;
    g.config[section] = { ...(g.config[section] || {}) };
    if (field === 'panelChannel') setPanelChannel(g.config[section], values[0] ?? null);
    else g.config[section][field] = values[0] ?? null;
    if (values[0] && interaction.isChannelSelectMenu() && channelProblem(guild, values[0])) {
      // Försök ge boten behörighet i kanalen direkt
      await interaction.deferUpdate();
      await ensureBotAccess(guild, guild.channels.cache.get(values[0]), { force: true });
      const p = channelProblem(guild, values[0]);
      notes.push(p ? `⚠️ ${p}` : '🔧 Boten saknade behörighet i kanalen – det är fixat nu.');
    }
    // polisrollen delar boten aldrig ut, så där spelar det ingen roll var den ligger i rollistan
    if (values[0] && field === 'role' && section !== 'req') { const p = roleProblem(guild, values[0]); if (p) notes.push(`⚠️ ${p}`); }
    // de som är i tjänst eller inaktiva just nu får den nya rollen (i bakgrunden, det kan vara många)
    if (field === 'role' && ['duty', 'inactivity'].includes(section)) activity.moveRole(guild, section, oldRole).catch((err) => console.warn('Rollbytet:', err.message));
    if (section === 'welcome') g.config.welcome.disabled = g.config.welcome.disabled ?? false;
    db.save();
    activity.schedulePanel(guild);
    // valda personer ska se ledningens kanaler även när kanalen byts
    if (['logChannel', 'reviewChannel'].includes(field)) leaders.syncAccess(guild).catch((err) => console.warn('Ledningens kanaler:', err.message));
    const view = SECTION_OF[section] ?? 'main';
    const out = withAttachments(VIEWS[view](guild, notes.join('\n') || '✅ Sparat.'));
    return interaction.deferred ? interaction.editReply(out) : interaction.update(out);
  }

  // menu:act:<åtgärd>
  const act = parts[2];
  if (act === 'dutyPanel') {
    const channel = guild.channels.cache.get(activity.cfg(g).panelChannel);
    if (!channel) return interaction.update(dutyView(guild, '❌ Välj en kanal först.'));
    await interaction.deferUpdate();
    const p = await fixChannel(guild, channel);
    if (p) return interaction.editReply(dutyView(guild, `❌ ${p}`));
    const err = await activity.postPanel(guild, channel).then(() => null, (e) => e);
    if (err) return interaction.editReply(dutyView(guild, `❌ Discord svarade inte när panelen skulle läggas upp (${err.message}). Försök igen om en stund.`));
    return interaction.editReply(dutyView(guild, `✅ Panelen ligger nu i ${channel}.`));
  }
  if (act === 'dutyTimes') {
    const d = activity.cfg(g);
    return interaction.showModal(modal('menu:modal:dutyTimes', 'Tider för tjänst', [
      { id: 'check', label: '"Är du kvar?" efter (timmar, 0 = av)', value: d.checkHours, required: true, max: 4 },
      { id: 'max', label: 'Längsta pass (timmar, 1–24)', value: d.maxHours, required: true, max: 4 },
    ]));
  }
  if (act === 'dutyRemind') {
    const d = activity.cfg(g);
    return interaction.showModal(modal('menu:modal:dutyRemind', 'Påminnelse att stämpla ut', [
      { id: 'every', label: 'Var hur många timmar? (0 = av)', desc: '2 = kl. 00, 02, 04 … · bara när någon är i tjänst', value: d.remindEvery ?? 2, required: true, max: 2 },
      { id: 'text', label: 'Text (tjänstrollen pingas efter texten)', value: d.remindText || activity.REMIND_TEXT, long: true, required: true, max: 1500 },
    ]));
  }
  if (act === 'dutyRemindNow') {
    await interaction.deferUpdate();
    const r = await activity.sendOutReminder(guild, g);
    return interaction.editReply(dutyView(guild, r.ok ? `✅ Påminnelsen skickades i <#${r.channelId}>.${r.warn ? `\n⚠️ ${r.warn}` : ''}` : `❌ ${r.error}`));
  }
  if (act === 'leadAbove') {
    await interaction.deferUpdate();
    const rows = await leaders.change(interaction, { above: g.config.leadAbove === false });
    return interaction.editReply(withAttachments(leadView(guild, rows.join('\n'))));
  }
  if (act === 'reqHours') {
    const r = g.config.req || {};
    return interaction.showModal(modal('menu:modal:reqHours', 'Veckomål', [
      { id: 'hours', label: 'Personligt mål per vecka (timmar)', desc: '0 = inget personligt mål', value: r.hours ?? 0, required: true, max: 6 },
      { id: 'team', label: 'Lagmål för hela polisen (timmar)', desc: '0 = inget lagmål', value: r.teamHours ?? 0, required: true, max: 6 },
      { id: 'days', label: 'Flagga som inaktiv efter (dagar)', value: r.inactiveDays ?? 14, required: true, max: 3 },
    ]));
  }
  if (act === 'reqRemind') {
    g.config.req = { ...(g.config.req || {}), reminders: !g.config.req?.reminders };
    db.save();
    return interaction.update(reqView(guild, g.config.req.reminders ? '🔔 Påminnelser på – de som ligger efter får DM varje fredag 18:00.' : '🔕 Påminnelser av.'));
  }
  if (act === 'reqPanel') {
    const channel = guild.channels.cache.get(g.config.req?.channel);
    if (!channel) return interaction.update(reqView(guild, '❌ Välj en kanal för veckorapporten först.'));
    await interaction.deferUpdate();
    const p = await fixChannel(guild, channel);
    if (p) return interaction.editReply(reqView(guild, `❌ ${p}`));
    const err = await require('./report').postPanel(guild, channel).then(() => null, (e) => e);
    if (err) return interaction.editReply(reqView(guild, `❌ Discord svarade inte när panelen skulle läggas upp (${err.message}). Försök igen om en stund.`));
    return interaction.editReply(reqView(guild, `✅ Veckorapport-panelen ligger nu i ${channel} och uppdateras var 15:e minut.`));
  }
  if (act === 'reqSend') {
    await interaction.deferUpdate();
    const r = await require('./report').sendReport(guild, 'vecka');
    return interaction.editReply(reqView(guild, r.ok ? `✅ Rapporten för veckan hittills skickades i <#${r.channelId}>.${r.error ? `\n⚠️ ${r.error}` : ''}` : `❌ ${r.error}`));
  }
  if (act === 'reqPreview') {
    await interaction.deferReply({ flags: EPHEMERAL });
    const report = require('./report');
    return interaction.editReply(await report.buildReport(guild, 'vecka'));
  }
  if (act === 'inactPanel') {
    const channel = guild.channels.cache.get(g.config.inactivity?.panelChannel);
    if (!channel) return interaction.update(inactView(guild, '❌ Välj en kanal först.'));
    await interaction.deferUpdate();
    const p = await fixChannel(guild, channel);
    if (p) return interaction.editReply(inactView(guild, `❌ ${p}`));
    const err = await inactivity.postPanel(guild, channel).then(() => null, (e) => e);
    if (err) return interaction.editReply(inactView(guild, `❌ Discord svarade inte när panelen skulle läggas upp (${err.message}). Försök igen om en stund.`));
    return interaction.editReply(inactView(guild, `✅ Panelen ligger nu i ${channel}.`));
  }
  if (act === 'inactWarn') {
    const on = g.config.inactivity?.warn === false;
    g.config.inactivity = { ...(g.config.inactivity || {}), warn: on };
    if (on) g.watchDay = null; // kolla igen vid nästa tillfälle (efter kl. 12)
    db.save();
    return interaction.update(inactView(guild, on
      ? `🚨 Varningar på. Varje dag kl. 12 får poliser som inte varit i tjänst på ${g.config.req?.inactiveDays || 14} dagar en påminnelse${g.config.req?.role ? '' : '\n⚠️ Välj polisroll under 🎯 Veckomål, annars vet boten inte vilka som är poliser.'}`
      : '🔕 Varningar av. Du kan fortfarande se listan med **Visa inaktiva** eller `/aktivitet inaktiva`.'));
  }
  if (act === 'inactList') {
    await interaction.deferReply({ flags: EPHEMERAL });
    return interaction.editReply(await require('./watch').listPayload(guild));
  }
  if (act === 'lookEdit') {
    const l = look.look(guild);
    return interaction.showModal(modal('menu:modal:look', 'Utseende', [
      { id: 'name', label: 'Namn som visas i panelerna', value: l.name || guild.name, required: true, max: 60 },
      { id: 'color', label: 'Färg (hex, t.ex. 5FB8F0)', value: (l.color ?? 0x5fb8f0).toString(16).padStart(6, '0').toUpperCase(), required: true, max: 7 },
    ]));
  }
  if (act === 'lookBanner' || act === 'lookLogo') {
    const k = act === 'lookBanner' ? 'banner' : 'logo';
    g.config.look = { ...(g.config.look || {}), [k]: !look.look(guild)[k] };
    db.save();
    refreshPanels(guild);
    return interaction.update(lookView(guild, '✅ Sparat – panelerna uppdateras.'));
  }
  if (act === 'lookReset') {
    look.reset(guild);
    refreshPanels(guild);
    return interaction.update(lookView(guild, '↩️ IceBear-standarden är tillbaka – panelerna uppdateras.'));
  }
  if (act === 'lookApply') {
    await interaction.deferUpdate();
    await refreshPanels(guild);
    return interaction.editReply(lookView(guild, '✅ Panelerna är uppdaterade med det nya utseendet.'));
  }
  if (act === 'welcomeText') {
    return interaction.showModal(modal('menu:modal:welcome', 'Välkomstmeddelande', [
      { id: 'text', label: 'Text', desc: '{user} = omnämnande, {namn}, {server}, {antal}', value: g.config.welcome?.text || welcome.DEFAULT_TEXT, long: true, required: true, max: 1500 },
    ]));
  }
  if (act === 'welcomeToggle') {
    g.config.welcome = { ...(g.config.welcome || {}), disabled: !g.config.welcome?.disabled };
    db.save();
    return interaction.update(welcomeView(guild));
  }
  if (act === 'welcomeImage') {
    g.config.welcome = { ...(g.config.welcome || {}), image: g.config.welcome?.image === false };
    db.save();
    return interaction.update(welcomeView(guild, g.config.welcome.image ? '🖼️ Bildkortet är på.' : 'Bildkortet är av.'));
  }
  if (act === 'welcomeTest') {
    // Visa bara för dig – inget skickas i kanalen
    await interaction.deferReply({ flags: EPHEMERAL });
    const w = await welcome.buildWelcome(interaction.member, g.config.welcome);
    const where = g.config.welcome?.channel ? ` i <#${g.config.welcome.channel}>` : '';
    await interaction.editReply({ ...w, content: `-# Förhandsvisning – så här ser det ut${where} när någon går med.\n${w.content ?? ''}`, allowedMentions: { parse: [] } });
    return null;
  }
  return null;
}

// Ge boten behörighet i kanalen om det går. Returnerar problemet som är kvar (eller null).
async function fixChannel(guild, channel) {
  if (channelProblem(guild, channel.id)) await ensureBotAccess(guild, channel, { force: true });
  return channelProblem(guild, channel.id);
}

// Alla paneler ritas om (efter nytt namn, färg, banner eller logga)
function refreshPanels(guild) {
  return Promise.all([
    activity.updatePanel(guild).catch(() => {}),
    inactivity.updatePanel(guild).catch(() => {}),
    require('./report').updatePanel(guild).catch(() => {}),
  ]);
}

function withAttachments(v) {
  return {
    content: null, files: [], attachments: [], ...v,
  };
}

async function handleModal(interaction) {
  if (!allowed(interaction)) return interaction.reply({ content: NOT_ALLOWED, flags: EPHEMERAL });
  const { guild } = interaction;
  const g = db.guild(guild.id);
  const kind = interaction.customId.split(':')[2];
  const f = (id) => interaction.fields.getTextInputValue(id);
  const reply = (view) => (interaction.isFromMessage() ? interaction.update(withAttachments(view)) : interaction.reply({ ...view, flags: EPHEMERAL }));

  if (kind === 'dutyTimes') {
    const check = num(f('check'), 0, 12); const max = num(f('max'), 1, 24);
    if (check === null || max === null) return reply(dutyView(guild, '❌ Skriv siffror: "Är du kvar?" 0–12 h och längsta pass 1–24 h.'));
    if (check > 0 && check < 0.5) return reply(dutyView(guild, '❌ "Är du kvar?" kan som tätast frågas var 30:e minut (0,5). Skriv 0 för att stänga av den.'));
    g.config.duty = { ...(g.config.duty || {}), checkHours: check, maxHours: max };
    db.save();
    return reply(dutyView(guild, check && check >= max
      ? `✅ Sparat. ⚠️ "Är du kvar?" (${check} h) kommer aldrig hinna frågas eftersom passet stämplas ut vid ${max} h.`
      : '✅ Tiderna är sparade.'));
  }
  if (kind === 'dutyRemind') {
    const raw = num(f('every'), 0, 12);
    const every = raw === null ? null : Math.round(raw); // hela timmar
    const text = f('text').trim();
    if (every === null || !text) return reply(dutyView(guild, '❌ Skriv antal timmar 0–12 och en text.'));
    g.config.duty = { ...(g.config.duty || {}), remindEvery: every, remindText: text === activity.REMIND_TEXT ? null : text };
    g.remindSlot = null; // börja räkna från nu
    db.save();
    return reply(dutyView(guild, every ? `✅ Påminnelsen kommer ${every === 1 ? 'varje timme' : `var ${every}:e timme`} när någon är i tjänst.` : '🔕 Påminnelsen är avstängd.'));
  }
  if (kind === 'reqHours') {
    const hours = num(f('hours'), 0, 168); const team = num(f('team'), 0, 5000); const days = num(f('days'), 3, 90);
    if (hours === null || team === null || days === null) return reply(reqView(guild, '❌ Kontrollera siffrorna: mål 0–168 h, lagmål 0–5000 h, dagar 3–90.'));
    g.config.req = { ...(g.config.req || {}), hours, teamHours: team, inactiveDays: Math.round(days) };
    db.save();
    activity.schedulePanel(guild);
    return reply(reqView(guild, '✅ Veckomålet är sparat.'));
  }
  if (kind === 'look') {
    const color = look.parseColor(f('color'));
    if (color === null) return reply(lookView(guild, '❌ Färgen ska vara 6 tecken hex, t.ex. `5FB8F0`.'));
    g.config.look = { ...(g.config.look || {}), name: f('name').trim().slice(0, 60), color };
    db.save();
    refreshPanels(guild);
    return reply(lookView(guild, '✅ Sparat – panelerna uppdateras.'));
  }
  if (kind === 'welcome') {
    const text = f('text').trim();
    // tom text = standardtexten (ett tomt meddelande går inte att skicka)
    g.config.welcome = { ...(g.config.welcome || {}), text: text && text !== welcome.DEFAULT_TEXT ? text : null };
    db.save();
    return reply(welcomeView(guild, text ? '✅ Texten är sparad.' : '✅ Standardtexten används.'));
  }
  return null;
}

async function handleBuild(interaction) {
  if (!allowed(interaction)) return interaction.reply({ content: NOT_ALLOWED, flags: EPHEMERAL });
  const missing = structure.missingPerms(interaction.guild);
  if (missing.length) return interaction.update({ content: `❌ Boten saknar **${missing.join(', ')}**.`, embeds: [], components: [] });
  await interaction.update({ content: '⏳ Skapar loggkanaler...', embeds: [], components: [] });
  try {
    const text = await structure.run(interaction.guild);
    return interaction.editReply({ content: text, allowedMentions: { parse: [] } });
  } catch (err) {
    console.error('Fel när loggkanaler skapades:', err);
    return interaction.editReply({ content: `❌ Något gick fel när loggkanalerna skapades: ${err.message}\nKontrollera att boten har **Hantera kanaler** och **Hantera roller**.` });
  }
}

module.exports = {
  open, handleComponent, handleModal, handleBuild, mainView, refreshPanels,
};
