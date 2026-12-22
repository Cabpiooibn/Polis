// /setup <sak> – ställ in en kanal eller roll i taget, t.ex. /setup tjänstekanal kanal:#aktivitet
// Panelkanaler får sin panel direkt. Allt går också att ändra i /inställningar.
const db = require('../db');
const {
  EPHEMERAL, embed, roleProblem, ensureBotAccess, setPanelChannel, managerRoles, leadSummary,
  roleClash, COLORS,
} = require('../util');
const { channelProblem } = require('./setupall');

// sak → var den sparas och vad som händer
const ITEMS = {
  tjänstekanal: { type: 'channel', section: 'duty', field: 'panelChannel', label: 'Tjänstepanelen', panel: './activity' },
  inaktivitetskanal: { type: 'channel', section: 'inactivity', field: 'panelChannel', label: 'Inaktivitetspanelen', panel: './inactivity' },
  granskningskanal: { type: 'channel', section: 'inactivity', field: 'reviewChannel', label: 'Inaktivitetsanmälningarna (ledningen godkänner här)' },
  rapportkanal: { type: 'channel', section: 'req', field: 'channel', label: 'Veckorapporten', panel: './report' },
  aktivitetslogg: { type: 'channel', section: 'duty', field: 'logChannel', label: 'Aktivitetsloggen' },
  inaktivitetslogg: { type: 'channel', section: 'inactivity', field: 'logChannel', label: 'Inaktivitetsloggen' },
  påminnelsekanal: { type: 'channel', section: 'duty', field: 'remindChannel', label: 'Påminnelsen att stämpla ut' },
  välkomstkanal: { type: 'channel', section: 'welcome', field: 'channel', label: 'Välkomstmeddelandena' },
  polisroll: { type: 'role', section: 'req', field: 'role', label: 'Polisrollen' },
  ledningsroll: { type: 'role', label: 'Ledningsrollen' },
  tjänstroll: { type: 'role', section: 'duty', field: 'role', label: 'Tjänstrollen', give: true },
  inaktivroll: { type: 'role', section: 'inactivity', field: 'role', label: 'Inaktiv-rollen', give: true },
};

const isOne = (sub) => sub === 'veckomål' || Object.prototype.hasOwnProperty.call(ITEMS, sub);

async function handle(interaction, sub) {
  const { guild, options } = interaction;
  const g = db.guild(guild.id);
  await interaction.deferReply({ flags: EPHEMERAL });
  const done = (text, color = COLORS.green) => interaction.editReply({
    embeds: [embed(guild, color).setDescription(text)], allowedMentions: { parse: [] },
  });

  if (sub === 'veckomål') {
    const hours = options.getNumber('timmar');
    g.config.req = { ...(g.config.req || {}), hours };
    db.save();
    require('./activity').schedulePanel(guild);
    return done(hours ? `✅ Veckomålet är **${hours} h** per polis.` : '✅ Inget personligt veckomål.');
  }

  const item = ITEMS[sub];
  if (item.type === 'channel') {
    const channel = options.getChannel('kanal');
    if (!channel?.isTextBased?.()) return done('❌ Välj en textkanal.', COLORS.red);
    await ensureBotAccess(guild, channel, { force: true }); // ger boten rätt i kanalen om den kan
    const problem = channelProblem(guild, channel.id);
    if (problem) return done(`❌ ${problem}\n\nGe boten rätt i ${channel} och kör kommandot igen.`, COLORS.red);
    g.config[item.section] = { ...(g.config[item.section] || {}) };
    if (item.field === 'panelChannel') setPanelChannel(g.config[item.section], channel.id);
    else g.config[item.section][item.field] = channel.id;
    if (item.section === 'welcome') g.config.welcome.disabled = false; // vald med flit = på
    db.save();
    const lines = [`✅ ${item.label} ligger nu i ${channel}.`];
    if (item.panel) {
      const err = await require(item.panel).postPanel(guild, channel).then(() => null, (e) => e);
      lines[0] = err ? `⚠️ Kanalen är sparad, men panelen gick inte att lägga upp (${err.message}). Kör kommandot igen om en stund.` : `✅ ${item.label} ligger nu i ${channel}.`;
    }
    if (sub === 'inaktivitetskanal' && !g.config.inactivity?.reviewChannel) lines.push('Välj också var ledningen ska få anmälningarna: `/setup granskningskanal`.');
    if (sub === 'välkomstkanal') lines.push('Välkomsten är påslagen. Ändra texten eller stäng av den under 👋 Välkomst i `/inställningar`.');
    if (['logChannel', 'reviewChannel'].includes(item.field)) await require('./leaders').syncAccess(guild);
    require('./activity').schedulePanel(guild);
    return done(lines.join('\n'));
  }

  // roller
  const role = options.getRole('roll');
  if (!role) return done('❌ Välj en roll.', COLORS.red);
  // t.ex. @everyone, en botroll, eller polisrollen som ledning – då skulle alla kunna ändra allt
  const clash = roleClash(guild, g, sub === 'ledningsroll' ? 'lead' : item.section, role.id);
  if (clash) return done(`❌ ${clash}`, COLORS.red);

  if (sub === 'ledningsroll') {
    const roles = managerRoles(g).filter((id) => id !== role.id);
    if (roles.length >= 5) return done('❌ Det finns redan 5 ledningsroller. Ta bort någon under 👑 Välj ledning i `/ledning` först.', COLORS.red);
    g.config.managerRoles = [...roles, role.id];
    db.save();
    await require('./leaders').syncAccess(guild, [role.id]);
    return done(`✅ ${role} är ledning.\nLedningsroller nu: ${g.config.managerRoles.map((id) => `<@&${id}>`).join(' ')}\n${leadSummary(guild, g)}\n\nÄndra eller välj enskilda personer under 👑 Välj ledning i \`/ledning\`.`);
  }

  const old = g.config[item.section]?.[item.field];
  g.config[item.section] = { ...(g.config[item.section] || {}), [item.field]: role.id };
  db.save();
  const lines = [`✅ ${item.label} är nu ${role}.`];
  const problem = item.give ? roleProblem(guild, role.id) : null;
  if (problem) lines.push(`⚠️ ${problem}`);
  if (sub === 'polisroll') lines.push('Bara de med rollen (och ledningen) kan gå i tjänst.');
  await done(lines.join('\n'), problem ? COLORS.gold : COLORS.green);

  // Byttes tjänst- eller inaktiv-rollen? De som ska ha den just nu får den nya och blir av med den gamla.
  if (item.give) await require('./activity').moveRole(guild, item.section, old);
  return null;
}

module.exports = { ITEMS, isOne, handle };
