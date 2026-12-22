// /setup – all, utseende, visa, rensa och en sak i taget (setupone.js). Allt finns också i /inställningar.
const db = require('../db');
const {
  COLORS, EPHEMERAL, embed, managerRoles, isManager,
} = require('../util');
const activity = require('./activity');
const setupAll = require('./setupall');
const look = require('../look');

const mention = (type, id) => (id ? (type === 'role' ? `<@&${id}>` : `<#${id}>`) : '–');

async function handleSetup(interaction) {
  const { guild, options } = interaction;
  const g = db.guild(guild.id);
  const sub = options.getSubcommand();
  if (!isManager(interaction.member, g)) {
    return interaction.reply({ content: '⛔ Bara ledningen (eller roller ovanför ledningen) kan använda `/setup`.', flags: EPHEMERAL });
  }

  if (sub === 'all') return setupAll.run(interaction);
  if (require('./setupone').isOne(sub)) return require('./setupone').handle(interaction, sub);
  if (sub === 'rensa') return require('./wipe').handleSlash(interaction);

  if (sub === 'utseende') {
    await interaction.deferReply({ flags: EPHEMERAL });
    const done = [];
    try {
      if (options.getBoolean('återställ')) { look.reset(guild); done.push('↩️ IceBear-standarden är tillbaka'); }
      const banner = options.getAttachment('banner');
      const logo = options.getAttachment('logga');
      if (banner) { await look.saveCustom(guild, 'banner', banner); done.push('🖼️ Ny banner'); }
      if (logo) { await look.saveCustom(guild, 'logo', logo); done.push('🛡️ Ny logga'); }
      const name = options.getString('namn')?.trim() || null;
      const colorIn = options.getString('färg');
      if (name || colorIn) {
        const color = colorIn ? look.parseColor(colorIn) : undefined;
        if (colorIn && color === null) return interaction.editReply('❌ Färgen ska vara 6 tecken hex, t.ex. `5FB8F0`.');
        g.config.look = { ...(g.config.look || {}), ...(name ? { name } : {}), ...(color !== undefined ? { color } : {}) };
        db.save();
        done.push('✏️ Namn/färg sparat');
      }
    } catch (err) {
      return interaction.editReply(`❌ ${err.message}`);
    }
    await require('./menu').refreshPanels(guild);
    return interaction.editReply(done.length ? `✅ ${done.join(' · ')}. Panelerna är uppdaterade.` : 'Inget ändrat. Välj en bild, ett namn eller en färg – eller använd 🎨 Utseende i `/inställningar`.');
  }

  if (sub === 'visa') {
    const c = g.config;
    const d = activity.cfg(g);
    const e = embed(guild, COLORS.blue)
      .setTitle('⚙️ Inställningar')
      .addFields(
        { name: 'Välkomst', value: c.welcome && !c.welcome.disabled ? `Kanal: ${mention('ch', c.welcome.channel)}\nRoll: ${mention('role', c.welcome.role)}\nText: ${c.welcome.text ? 'egen' : 'standard'}` : 'Av' },
        { name: 'Tjänst', value: c.duty ? `Panel: ${mention('ch', d.panelChannel)}\nTjänstroll: ${mention('role', d.role)}\nLogg: ${mention('ch', d.logChannel)}\n"Är du kvar?": ${d.checkHours ? `efter ${d.checkHours} h` : 'av'} · Max pass: ${d.maxHours} h\nPåminnelse att stämpla ut: ${d.remindEvery ? `${d.remindEvery === 1 ? 'varje timme' : `var ${d.remindEvery}:e timme`} i ${mention('ch', d.remindChannel || d.panelChannel)}` : 'av'}` : 'Inte inställt' },
        { name: 'Inaktivitet', value: c.inactivity ? `Panel: ${mention('ch', c.inactivity.panelChannel)}\nAnsökningar: ${mention('ch', c.inactivity.reviewChannel)}\nLogg: ${mention('ch', c.inactivity.logChannel)}\nRoll: ${mention('role', c.inactivity.role)}\nVarna inaktiva: ${c.inactivity.warn === false ? 'av' : `på (efter ${c.req?.inactiveDays || 14} dagar)`}` : 'Inte inställt' },
        { name: 'Ledning', value: managerRoles(g).length ? managerRoles(g).map((r) => mention('role', r)).join(' ') : 'Bara de med Hantera server' },
        { name: 'Veckomål', value: c.req ? `${c.req.hours ? `${c.req.hours} h per person` : 'Inget personligt mål'} för ${mention('role', c.req.role)}${c.req.teamHours ? ` · lagmål ${c.req.teamHours} h` : ''}\nRapport: ${mention('ch', c.req.channel || c.duty?.logChannel)}\nVeckans polis: ${mention('role', c.req.mvpRole)} · Påminnelser: ${c.req.reminders ? 'på' : 'av'}` : 'Inget' },
      );
    return interaction.reply({ embeds: [e], flags: EPHEMERAL });
  }
  return null;
}

module.exports = { handleSetup };
