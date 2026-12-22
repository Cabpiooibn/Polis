// /setup rensa – två lägen:
//  • Hela servern: tar bort ALLA kanaler och roller utom botens egen. Bara serverägaren, som måste skriva serverns namn.
//  • Bara det boten skapat: kanaler, roller och paneler som boten själv har gjort.
// Inget tas bort förrän någon bekräftar.
const {
  ActionRowBuilder, ButtonBuilder, ButtonStyle, ChannelType, AuditLogEvent, PermissionFlagsBits: P,
  ModalBuilder, TextInputBuilder, TextInputStyle, LabelBuilder,
} = require('discord.js');
const db = require('../db');
const {
  COLORS, EPHEMERAL, embed, isManager, fetchTextChannel, fit,
} = require('../util');

const n = (count, one, many) => `${count} ${count === 1 ? one : many}`;
const PLANS = new Map(); // token → { guildId, userId, channels, roles, panels, expires }
const TTL = 10 * 60000;

// Allt som boten skapat enligt granskningsloggen (Discord sparar den i 45 dagar)
async function fromAuditLog(guild, type) {
  const ids = new Set();
  let before;
  for (let page = 0; page < 10; page++) {
    const logs = await guild.fetchAuditLogs({
      type, user: guild.members.me.id, limit: 100, before,
    });
    for (const entry of logs.entries.values()) {
      if (entry.executorId === guild.members.me.id && entry.targetId) ids.add(entry.targetId);
    }
    if (logs.entries.size < 100) break;
    before = logs.entries.last()?.id;
  }
  return ids;
}

async function collect(guild) {
  const g = db.guild(guild.id);
  const me = guild.members.me;
  const notes = [];
  const channelIds = new Set(g.created?.channels || []);
  const roleIds = new Set(g.created?.roles || []);
  if (me.permissions.has(P.ViewAuditLog)) {
    try {
      for (const id of await fromAuditLog(guild, AuditLogEvent.ChannelCreate)) channelIds.add(id);
      for (const id of await fromAuditLog(guild, AuditLogEvent.RoleCreate)) roleIds.add(id);
    } catch (err) { notes.push(`Granskningsloggen kunde inte läsas (${err.message}), så bara det som boten själv har sparat visas.`); }
  } else {
    notes.push('Boten saknar **Visa granskningslogg** och hittar därför bara det som skapats sedan v4.10. Bjud in boten igen med länken i konsolen för att hitta allt.');
  }
  const channels = [...channelIds].map((id) => guild.channels.cache.get(id)).filter(Boolean);
  const roles = [...roleIds].map((id) => guild.roles.cache.get(id))
    .filter((r) => r && !r.managed && r.id !== guild.id && r.id !== me.roles.botRole?.id);
  // paneler som ligger i kanaler som får vara kvar
  const gone = new Set(channels.map((c) => c.id));
  const panels = [];
  for (const key of ['duty', 'inactivity', 'req']) {
    const c = g.config[key];
    if (c?.panelChannel && c.panelMessageId && !gone.has(c.panelChannel)) panels.push({ key, channelId: c.panelChannel, messageId: c.panelMessageId });
  }
  if (g.remindMsg?.messageId && !gone.has(g.remindMsg.channelId)) panels.push({ key: 'remind', channelId: g.remindMsg.channelId, messageId: g.remindMsg.messageId });
  // kategorier sist, så att kanalerna i dem försvinner först
  channels.sort((a, b) => (a.type === ChannelType.GuildCategory) - (b.type === ChannelType.GuildCategory));
  return {
    channels, roles, panels, notes,
  };
}

// Allt i servern som boten kan ta bort (utom @everyone och roller som styrs av integrationer, t.ex. botens egen)
function collectAll(guild) {
  const me = guild.members.me;
  const channels = [...guild.channels.cache.values()].filter((c) => !c.isThread?.());
  channels.sort((a, b) => (a.type === ChannelType.GuildCategory) - (b.type === ChannelType.GuildCategory));
  const all = [...guild.roles.cache.values()].filter((r) => r.id !== guild.id && !r.managed);
  const roles = all.filter((r) => r.position < me.roles.highest.position);
  const blocked = all.filter((r) => r.position >= me.roles.highest.position);
  const notes = [];
  if (blocked.length) notes.push(`${blocked.length} roller ligger ovanför botens roll och kan inte tas bort (${blocked.slice(0, 5).map((r) => `@${r.name}`).join(', ')}${blocked.length > 5 ? ' …' : ''}). Dra botens roll högst upp först om de också ska bort.`);
  if (!me.permissions.has(P.Administrator)) notes.push('Kanaler som boten inte kan se kan inte tas bort. Ge boten **Administratör** en stund om några blir kvar.');
  return {
    channels, roles, panels: [], notes,
  };
}

function previewAll(guild, plan, token, isOwner = true) {
  const chLines = plan.channels.map((c) => `${c.type === ChannelType.GuildCategory ? '📁' : '#'} ${c.name}`);
  const e = embed(null, COLORS.red)
    .setTitle(`🧨 Töm hela servern ${guild.name}?`)
    .setDescription([
      `Boten tar bort **${n(plan.channels.length, 'kanal', 'kanaler')}** och **${n(plan.roles.length, 'roll', 'roller')}** – allt utom botens egen roll.`,
      '',
      '⚠️ **ALLA meddelanden i servern försvinner för alltid. Det går inte att ångra.**',
      `Medlemmarna (${guild.memberCount}), emojis och bannlysningar rörs inte. Efteråt skapas en ny kanal **#allmänt** så att du kan fortsätta med \`/setup all\`.`,
      '',
      'Bara **serverägaren** kan göra det här, och du måste skriva serverns namn för att bekräfta.',
      ...plan.notes.map((x) => `\nℹ️ ${x}`),
    ].join('\n'))
    .addFields(
      { name: `Kanaler (${plan.channels.length})`, value: fit(chLines, 1024, 'Inga') },
      { name: `Roller (${plan.roles.length})`, value: fit(plan.roles.map((r) => `@${r.name}`), 1024, 'Inga') },
    );
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`wipe:all:${token}`).setLabel(isOwner ? 'Töm hela servern' : 'Töm hela servern (bara ägaren)').setEmoji('🧨')
      .setStyle(ButtonStyle.Danger).setDisabled(!isOwner),
    new ButtonBuilder().setCustomId(`wipe:botonly:${token}`).setLabel('Bara det boten skapat').setEmoji('🗑️').setStyle(ButtonStyle.Secondary),
    new ButtonBuilder().setCustomId(`wipe:cancel:${token}`).setLabel('Avbryt').setEmoji('✖️').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [e], components: [row], allowedMentions: { parse: [] } };
}

function previewPayload(plan, token, notes) {
  const chLines = plan.channels.map((c) => `${c.type === ChannelType.GuildCategory ? '📁' : '#'} ${c.name}`);
  const roleLines = plan.roles.map((r) => `@${r.name}`);
  const e = embed(null, COLORS.red)
    .setTitle('🗑️ Ta bort allt som boten har skapat?')
    .setDescription([
      `Boten hittade **${n(plan.channels.length, 'kanal', 'kanaler')}**, **${n(plan.roles.length, 'roll', 'roller')}** och **${n(plan.panels.length, 'panel', 'paneler')}** som den har skapat.`,
      '',
      '⚠️ **Allt i kanalerna försvinner för alltid och går inte att ångra.**',
      'Kanaler och roller som fanns innan boten rörs inte. Statistiken (tjänstetid) sparas.',
      ...notes.map((n) => `\nℹ️ ${n}`),
    ].join('\n'))
    .addFields(
      { name: `Kanaler (${plan.channels.length})`, value: fit(chLines, 1024, 'Inga') },
      { name: `Roller (${plan.roles.length})`, value: fit(roleLines, 1024, 'Inga') },
    );
  const nothing = !plan.channels.length && !plan.roles.length && !plan.panels.length;
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId(`wipe:go:${token}`).setLabel(`Ta bort allt (${plan.channels.length + plan.roles.length + plan.panels.length})`).setEmoji('🗑️')
      .setStyle(ButtonStyle.Danger)
      .setDisabled(nothing),
    new ButtonBuilder().setCustomId(`wipe:cancel:${token}`).setLabel('Avbryt').setEmoji('✖️').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [e], components: [row], allowedMentions: { parse: [] } };
}

function savePlan(guild, userId, plan, mode) {
  const token = Math.random().toString(36).slice(2, 10);
  PLANS.set(token, {
    guildId: guild.id,
    userId,
    mode,
    channels: plan.channels.map((c) => c.id),
    roles: plan.roles.map((r) => r.id),
    panels: plan.panels,
    expires: Date.now() + TTL,
  });
  return token;
}

async function handleSlash(interaction) {
  const { guild } = interaction;
  await interaction.deferReply({ flags: EPHEMERAL });
  const plan = collectAll(guild);
  const token = savePlan(guild, interaction.user.id, plan, 'all');
  return interaction.editReply(previewAll(guild, plan, token, interaction.user.id === guild.ownerId));
}

function confirmModal(guild, token) {
  return new ModalBuilder().setCustomId(`wipe:confirm:${token}`).setTitle('Töm hela servern').addLabelComponents(
    new LabelBuilder().setLabel('Skriv serverns namn för att bekräfta').setDescription(guild.name.slice(0, 100))
      .setTextInputComponent(new TextInputBuilder().setCustomId('name').setStyle(TextInputStyle.Short).setRequired(true).setMaxLength(100)),
  );
}

async function handleButton(interaction) {
  const [, action, token] = interaction.customId.split(':');
  const plan = PLANS.get(token);
  if (action === 'cancel') {
    PLANS.delete(token);
    return interaction.update({ content: '✅ Avbrutet – inget togs bort.', embeds: [], components: [] });
  }
  if (!plan || plan.expires < Date.now() || plan.guildId !== interaction.guild.id) {
    PLANS.delete(token);
    return interaction.update({ content: '⏱️ Den här förhandsvisningen har gått ut. Kör `/setup rensa` igen.', embeds: [], components: [] });
  }
  if (plan.userId !== interaction.user.id || !isManager(interaction.member, db.guild(interaction.guild.id))) {
    return interaction.reply({ content: '⛔ Bara den som körde `/setup rensa` kan bekräfta.', flags: EPHEMERAL });
  }
  if (action === 'botonly') {
    // Byt till läget "bara det boten skapat"
    PLANS.delete(token);
    await interaction.deferUpdate();
    const small = await collect(interaction.guild);
    const t2 = savePlan(interaction.guild, interaction.user.id, small, 'bot');
    return interaction.editReply(previewPayload(small, t2, small.notes));
  }
  if (action === 'all' || plan.mode === 'all') {
    if (interaction.user.id !== interaction.guild.ownerId) {
      return interaction.reply({ content: '⛔ Bara serverägaren kan tömma hela servern.', flags: EPHEMERAL });
    }
    return interaction.showModal(confirmModal(interaction.guild, token));
  }
  PLANS.delete(token);
  await interaction.update({ content: '⏳ Tar bort...', embeds: [], components: [] });
  const result = await execute(interaction.guild, plan);
  const text = [
    `✅ Klart! Tog bort **${n(result.channels, 'kanal', 'kanaler')}**, **${n(result.roles, 'roll', 'roller')}** och **${n(result.panels, 'panel', 'paneler')}**.`,
    ...(result.failed.length ? ['', `⚠️ Kunde inte ta bort:\n${result.failed.slice(0, 15).join('\n')}`] : []),
    '',
    'Kör `/setup all` om du vill bygga upp det igen.',
  ].join('\n');
  try { await interaction.editReply({ content: text }); } catch { await interaction.user.send(text).catch(() => {}); }
  return null;
}

async function handleModal(interaction) {
  const token = interaction.customId.split(':')[2];
  const plan = PLANS.get(token);
  const { guild } = interaction;
  if (!plan || plan.expires < Date.now() || plan.guildId !== guild.id || plan.mode !== 'all') {
    PLANS.delete(token);
    return interaction.reply({ content: '⏱️ Bekräftelsen har gått ut. Kör `/setup rensa` igen.', flags: EPHEMERAL });
  }
  if (interaction.user.id !== guild.ownerId || plan.userId !== interaction.user.id) {
    return interaction.reply({ content: '⛔ Bara serverägaren kan tömma hela servern.', flags: EPHEMERAL });
  }
  const typed = interaction.fields.getTextInputValue('name').trim().toLowerCase();
  if (typed !== guild.name.trim().toLowerCase()) {
    return interaction.reply({ content: '❌ Namnet stämmer inte, så inget togs bort. Tryck på knappen igen och skriv serverns namn exakt.', flags: EPHEMERAL });
  }
  PLANS.delete(token);
  if (interaction.isFromMessage?.()) await interaction.update({ content: '⏳ Tömmer servern...', embeds: [], components: [] });
  else await interaction.reply({ content: '⏳ Tömmer servern...', flags: EPHEMERAL });
  const result = await execute(guild, plan);
  // En ny kanal så att servern inte står tom
  let fresh = null;
  try {
    fresh = await guild.channels.create({ name: 'allmänt', reason: 'IBRP Polisbot: servern tömd' });
  } catch (err) { result.failed.push(`kunde inte skapa #allmänt: ${err.message}`); }
  const g = db.guild(guild.id);
  g.config = { look: g.config.look };
  g.remindMsg = null;
  db.save();
  const text = [
    `✅ Servern är tömd. Tog bort **${n(result.channels, 'kanal', 'kanaler')}** och **${n(result.roles, 'roll', 'roller')}**.`,
    ...(result.failed.length ? ['', `⚠️ Kunde inte ta bort:\n${result.failed.slice(0, 15).join('\n')}`] : []),
    '',
    fresh ? `Fortsätt i ${fresh} med \`/setup all\` om du vill bygga upp polisen igen.` : 'Skapa en kanal och kör `/setup all` om du vill bygga upp polisen igen.',
  ].join('\n');
  if (fresh) await fresh.send({ content: `<@${interaction.user.id}> ${text}`, allowedMentions: { users: [interaction.user.id] } }).catch(() => {});
  try { await interaction.editReply({ content: text }); } catch { await interaction.user.send(text).catch(() => {}); }
  return null;
}

async function execute(guild, plan) {
  const g = db.guild(guild.id);
  const result = {
    channels: 0, roles: 0, panels: 0, failed: [],
  };
  for (const p of plan.panels) {
    const ch = await fetchTextChannel(guild, p.channelId);
    const msg = await ch?.messages.fetch(p.messageId).catch(() => null);
    if (msg) { try { await msg.delete(); result.panels++; } catch (err) { result.failed.push(`panel i <#${p.channelId}>: ${err.message}`); } }
  }
  for (const id of plan.channels) {
    const ch = guild.channels.cache.get(id);
    if (!ch) continue;
    try { await ch.delete('IBRP Polisbot: /setup rensa'); result.channels++; } catch (err) { result.failed.push(`#${ch.name}: ${err.message}`); }
  }
  for (const id of plan.roles) {
    const role = guild.roles.cache.get(id);
    if (!role) continue;
    try { await role.delete('IBRP Polisbot: /setup rensa'); result.roles++; } catch (err) { result.failed.push(`@${role.name}: ${err.message}`); }
  }
  // Nollställ inställningar som pekade på det som togs bort
  const removed = new Set([...plan.channels, ...plan.roles]);
  const c = g.config;
  for (const section of ['duty', 'inactivity', 'req', 'welcome']) {
    if (!c[section]) continue;
    for (const [k, v] of Object.entries(c[section])) if (typeof v === 'string' && removed.has(v)) c[section][k] = null;
  }
  for (const key of ['duty', 'inactivity', 'req']) {
    if (c[key]) { c[key].panelMessageId = null; delete c[key].prevPanelChannel; delete c[key].prevPanelMessageId; }
  }
  g.remindMsg = null;
  if (Array.isArray(c.managerRoles)) c.managerRoles = c.managerRoles.filter((id) => !removed.has(id));
  if (g.created) {
    g.created.channels = g.created.channels.filter((id) => guild.channels.cache.has(id) && !removed.has(id));
    g.created.roles = g.created.roles.filter((id) => guild.roles.cache.has(id) && !removed.has(id));
  }
  db.save();
  return result;
}

module.exports = {
  handleSlash, handleButton, handleModal, collect, collectAll, execute,
};
