// /setup <sak> – ställ in en kanal eller roll i taget, t.ex. /setup tjänstekanal kanal:#aktivitet
// Panelkanaler får sin panel direkt. Allt går också att ändra i /inställningar.
const db = require('../db');
const {
  EPHEMERAL, embed, roleProblem, ensureBotAccess, setPanelChannel, managerRoles, leadSummary,
  addRole, removeRole, fetchMember, COLORS,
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
  veckanspolis: { type: 'role', section: 'req', field: 'mvpRole', label: 'Veckans polis-rollen', give: true },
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
    await ensureBotAccess(guild, channel); // ger boten rätt i kanalen om den kan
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
    require('./activity').schedulePanel(guild);
    return done(lines.join('\n'));
  }

  // roller
  const role = options.getRole('roll');
  if (!role || role.id === guild.id) return done('❌ @everyone går inte att välja här. Välj en riktig roll.', COLORS.red);
  if (role.managed) return done(`❌ ${role} styrs av en annan bot eller integration och går inte att använda.`, COLORS.red);

  if (sub === 'ledningsroll') {
    if (role.id === g.config.req?.role) return done(`❌ ${role} är polisrollen – då skulle alla poliser bli ledning. Välj ledningens egen roll.`, COLORS.red);
    const roles = managerRoles(g).filter((id) => id !== role.id);
    if (roles.length >= 5) return done('❌ Det finns redan 5 ledningsroller. Ta bort någon under 👑 Ledning i `/inställningar` först.', COLORS.red);
    g.config.managerRoles = [...roles, role.id];
    db.save();
    return done(`✅ ${role} är ledning.\nLedningsroller nu: ${g.config.managerRoles.map((id) => `<@&${id}>`).join(' ')}\n${leadSummary(guild, g)}\n\nTa bort en ledningsroll under 👑 Ledning i \`/inställningar\`.`);
  }

  const old = g.config[item.section]?.[item.field];
  g.config[item.section] = { ...(g.config[item.section] || {}), [item.field]: role.id };
  db.save();
  const lines = [`✅ ${item.label} är nu ${role}.`];
  const problem = item.give ? roleProblem(guild, role.id) : null;
  if (problem) lines.push(`⚠️ ${problem}`);
  if (sub === 'polisroll') lines.push('Bara de med rollen (och ledningen) kan gå i tjänst.');
  await done(lines.join('\n'), problem ? COLORS.gold : COLORS.green);

  // Byttes tjänstrollen? De som är i tjänst just nu får den nya och blir av med den gamla.
  if (sub === 'tjänstroll' && old !== role.id && !problem) {
    for (const userId of Object.keys(g.duty)) {
      const member = await fetchMember(guild, userId);
      if (!member) continue;
      await addRole(member, role.id, 'Ny tjänstroll');
      if (old) await removeRole(member, old, 'Ny tjänstroll');
    }
  }
  return null;
}

module.exports = { ITEMS, isOne, handle };
