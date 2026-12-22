// Skapar bara loggkanalerna och kopplar dem till boten. Inga roller och inga andra kanaler.
const {
  ChannelType, PermissionFlagsBits: P, ActionRowBuilder, ButtonBuilder, ButtonStyle, OverwriteType,
} = require('discord.js');
const db = require('../db');
const {
  embed, COLORS, managerRoles, trackCreated, inOrder,
} = require('../util');

const CATEGORY = 'Loggar';
// key = var kanalen kopplas in i inställningarna
const LOGS = [
  { key: 'duty', name: '📊︱aktivitet-logg', plain: 'aktivitet-logg', what: 'in- och utstämplingar' },
  { key: 'inactivity', name: '💤︱inaktivitet-logg', plain: 'inaktivitet-logg', what: 'inaktivitetsanmälningar' },
];
const BOT_ALLOW = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory];

function missingPerms(guild) {
  const me = guild.members.me;
  const need = [[P.ManageChannels, 'Hantera kanaler'], [P.ManageRoles, 'Hantera roller']];
  return need.filter(([bit]) => !me.permissions.has(bit)).map(([, n]) => n);
}

// Hitta en befintlig loggkanal oavsett emoji framför namnet
function findExisting(guild, log) {
  return guild.channels.cache.find((c) => c.type === ChannelType.GuildText
    && (c.name === log.name || c.name.replace(/^.*︱/, '') === log.plain || c.name === log.plain));
}

function current(guild, key) {
  const c = db.guild(guild.id).config;
  return c[key]?.logChannel ?? null;
}

function previewPayload(guild) {
  const lines = LOGS.map((l) => {
    const set = current(guild, l.key);
    const found = !set && findExisting(guild, l);
    const status = set ? `✅ redan kopplad till <#${set}>` : (found ? `🔗 kopplas till ${found}` : '➕ skapas');
    return `**#${l.plain}** · ${l.what}\n${status}`;
  });
  const leaders = managerRoles(db.guild(guild.id));
  const e = embed(guild, COLORS.gold)
    .setTitle('📁 Skapa loggkanaler')
    .setDescription([
      'Boten skapar **bara loggkanaler** och kopplar dem. Inga roller och inga andra kanaler skapas eller ändras.',
      '',
      ...lines,
      '',
      `Nya kanaler hamnar i kategorin **${CATEGORY}**, som bara ${leaders.length ? leaders.map((r) => `<@&${r}>`).join(' ') : 'admins'} och boten ser.`,
      leaders.length ? '' : 'ℹ️ Välj ledningsroller under 👑 Ledning först om ledningen ska se loggarna.',
    ].join('\n'));
  const row = new ActionRowBuilder().addComponents(
    new ButtonBuilder().setCustomId('struct:go').setLabel('Skapa loggkanaler').setEmoji('📁').setStyle(ButtonStyle.Success),
    new ButtonBuilder().setCustomId('menu:main').setLabel('Avbryt').setStyle(ButtonStyle.Secondary),
  );
  return { embeds: [e], components: [row], allowedMentions: { parse: [] } };
}

// Skapar de loggkanaler som saknas och kopplar dem. Returnerar en rad per logg.
const ensureLogs = (guild) => inOrder(`loggar:${guild.id}`, () => doEnsureLogs(guild)); // en åt gången – inga dubbletter
async function doEnsureLogs(guild) {
  const g = db.guild(guild.id);
  const me = guild.members.me;
  const leaders = managerRoles(g).filter((id) => guild.roles.cache.has(id));
  const result = [];
  let category = null;
  // Bara ledningen och boten ser loggarna, och bara boten skriver i dem
  const ow = [
    { id: guild.roles.everyone.id, deny: [P.ViewChannel], type: OverwriteType.Role },
    ...leaders.map((id) => ({ id, allow: [P.ViewChannel, P.ReadMessageHistory], deny: [P.SendMessages], type: OverwriteType.Role })),
    { id: me.id, allow: BOT_ALLOW, type: OverwriteType.Member },
  ];

  for (const log of LOGS) {
    let channelId = current(guild, log.key);
    if (channelId && guild.channels.cache.has(channelId)) { result.push(`✅ ${log.plain}: redan kopplad till <#${channelId}>`); continue; }
    const existing = findExisting(guild, log);
    if (existing) {
      channelId = existing.id;
      result.push(`🔗 ${log.plain}: kopplad till ${existing}`);
    } else {
      if (!category) {
        category = guild.channels.cache.find((c) => c.type === ChannelType.GuildCategory && c.name.toLowerCase() === CATEGORY.toLowerCase());
        if (!category) {
          category = await guild.channels.create({
            name: CATEGORY, type: ChannelType.GuildCategory, permissionOverwrites: ow, reason: 'IBRP Polisbot: loggkanaler',
          });
          trackCreated(guild, 'channels', category.id);
        }
      }
      const created = await guild.channels.create({
        name: log.name, type: ChannelType.GuildText, parent: category.id, reason: 'IBRP Polisbot: loggkanaler',
        permissionOverwrites: ow,
      });
      channelId = created.id;
      trackCreated(guild, 'channels', created.id);
      result.push(`➕ ${log.plain}: skapad ${created}`);
    }
    g.config[log.key] = { ...(g.config[log.key] || {}), logChannel: channelId };
  }
  db.save();
  return result;
}

async function run(guild) {
  const result = await ensureLogs(guild);
  return ['✅ **Klart!** Loggarna är kopplade:', '', ...result].join('\n');
}

module.exports = {
  previewPayload, missingPerms, run, ensureLogs, LOGS, CATEGORY,
};
