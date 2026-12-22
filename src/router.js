// Skickar varje knapp, kommando och formulär till rätt del av boten
const db = require('./db');
const { EPHEMERAL, isManager } = require('./util');
const updater = require('./updater');
const activity = require('./features/activity');
const inactivity = require('./features/inactivity');
const report = require('./features/report');
const setup = require('./features/setup');
const menu = require('./features/menu');

async function route(interaction, ctx = {}) {
  // "Är du kvar?"-knappar fungerar även i DM
  if (interaction.isButton() && interaction.customId.startsWith('still:')) return activity.handleStill(interaction);
  if (!interaction.inGuild()) return null;

  if (interaction.isChatInputCommand()) {
    switch (interaction.commandName) {
      case 'inställningar': return menu.open(interaction);
      case 'setup': return setup.handleSetup(interaction);
      case 'tjänst': return activity.handleTjanst(interaction);
      case 'aktivitet': return activity.handleAktivitet(interaction, report);
      case 'inaktivitet': return inactivity.handleSlash(interaction);
      case 'uppdatera': return handleUpdate(interaction, ctx);
      default: return null;
    }
  }
  if ((interaction.isButton() || interaction.isAnySelectMenu()) && interaction.customId.startsWith('menu:')) return menu.handleComponent(interaction);
  if (interaction.isButton() && interaction.customId === 'struct:go') return menu.handleBuild(interaction);
  if (interaction.isStringSelectMenu?.() && interaction.customId === 'duty:goselect') return activity.handleButton(interaction);
  if ((interaction.isButton() || interaction.isStringSelectMenu?.()) && interaction.customId.startsWith('pass:')) return require('./features/passes').handleComponent(interaction);
  if (interaction.isButton()) {
    if (interaction.customId.startsWith('duty:')) return activity.handleButton(interaction);
    if (interaction.customId.startsWith('lb:')) return activity.handleLeaderboardButton(interaction);
    if (interaction.customId.startsWith('inact:')) return inactivity.handleButton(interaction);
    if (interaction.customId.startsWith('rep:')) return report.handleButton(interaction);
  }
  if (interaction.isModalSubmit()) {
    if (interaction.customId === 'inact:modal') return inactivity.handleSubmit(interaction);
    if (interaction.customId.startsWith('inact:denyreason:')) return inactivity.handleDenyReason(interaction);
    if (interaction.customId.startsWith('menu:modal:')) return menu.handleModal(interaction);
    if (interaction.customId.startsWith('pass:modal:')) return require('./features/passes').handleModal(interaction);
  }
  return null;
}

// Bara en uppdatering i taget (konsolen och /uppdatera samtidigt skulle skriva samma filer)
let updating = false;
async function runUpdate(force, say) {
  if (updating) { say('⏳ En uppdatering pågår redan – vänta en stund.'); return false; }
  updating = true;
  try { return await doUpdate(force, say); } finally { updating = false; }
}

async function doUpdate(force, say) {
  say('⏳ Hämtar senaste versionen från GitHub...');
  const r = await updater.update({
    force,
    beforeApply: async () => {
      const ms = updater.hostWait();
      if (!ms) return;
      say(`⏳ Uppdateringen är hämtad. Boten startade nyss, så den startar om först om ${Math.ceil(ms / 1000)} sekunder (annars låter hosten den vara avstängd). Du behöver inte göra något.`);
      await new Promise((res) => { setTimeout(res, ms); });
    },
  });
  if (!r.updated) {
    say(`✅ Du har redan den senaste (${r.label}).`);
    return false;
  }
  say(`✅ Uppdaterad${r.oldLabel === r.label ? ` (${r.label})` : ` ${r.oldLabel} → ${r.label}`}: ${r.files} filer${r.removed ? `, ${r.removed} gamla borttagna` : ''}.`);
  return true;
}

// Botens ägare i Developer Portal – hämtas en gång i timmen
async function isAppOwner(interaction) {
  try {
    if (!appOwner || Date.now() - appOwner.at > 3600000) appOwner = { at: Date.now(), owner: (await interaction.client.application.fetch()).owner };
    const { owner } = appOwner;
    if (owner?.members) return owner.members.has(interaction.user.id);
    return owner?.id === interaction.user.id;
  } catch { return false; }
}
let appOwner = null;

async function handleUpdate(interaction, ctx = {}) {
  const lead = interaction.user.id === interaction.guild.ownerId || isManager(interaction.member, db.guild(interaction.guild.id));
  if (!lead && !(await isAppOwner(interaction))) {
    return interaction.reply({ content: '⛔ Bara ledningen (eller roller ovanför ledningen) kan uppdatera boten.', flags: EPHEMERAL });
  }
  const force = interaction.options.getBoolean('tvinga') ?? false;
  // tvinga startar om boten för alla – är den med i flera servrar får bara botens ägare göra det
  if (force && interaction.client.guilds.cache.size > 1 && !(await isAppOwner(interaction))) {
    return interaction.reply({ content: '⛔ Boten är med i flera servrar, så bara botens ägare kan tvinga en ominstallation. Kör `/uppdatera` utan `tvinga`.', flags: EPHEMERAL });
  }
  await interaction.deferReply({ flags: EPHEMERAL });
  try {
    let last = '';
    const updated = await runUpdate(force, (t) => {
      last = t;
      console.log(t);
      if (t.startsWith('⏳')) interaction.editReply(t).catch(() => {}); // visa direkt vad som händer
    });
    if (!updated) return interaction.editReply(last);
    await interaction.editReply(`${last}\n🔄 Boten startar om nu och är tillbaka om ungefär en halv minut.`);
    updater.restart(ctx.saveAndClose);
  } catch (err) {
    console.error('Uppdateringen misslyckades:', err.message);
    return interaction.editReply(`❌ Uppdateringen misslyckades: ${err.message}\nBoten kör vidare som vanligt.`);
  }
  return null;
}

// Svar när en knapp eller ett kommando inte finns längre (t.ex. gamla Rakel- eller ansökningsknappar)
function staleText(interaction) {
  const id = interaction.customId || '';
  if (id.startsWith('rakel:')) return 'Rakel är borttagen från boten. Ledningen kan radera det här meddelandet.';
  if (id.startsWith('app:')) return 'Polisansökan är borttagen. Ledningen kan radera det här meddelandet.';
  if (id.startsWith('wipe:')) return 'Att tömma servern är borttaget från boten.';
  if (interaction.isChatInputCommand?.()) return 'Det här kommandot finns inte längre. Starta om Discord-appen så försvinner det ur listan.';
  return 'Den här knappen används inte längre. Ledningen kan lägga upp panelen igen.';
}

async function dispatch(interaction, ctx = {}) {
  try {
    await route(interaction, ctx);
    if (interaction.inGuild?.() && interaction.isRepliable?.() && !interaction.replied && !interaction.deferred) {
      await interaction.reply({ content: staleText(interaction), flags: EPHEMERAL });
    }
  } catch (err) {
    console.error('Fel vid interaktion:', err);
    if (!interaction.isRepliable?.()) return;
    const msg = { content: '❌ Något gick fel. Försök igen eller kontakta ledningen.', flags: EPHEMERAL };
    try {
      if (interaction.deferred || interaction.replied) await interaction.followUp(msg);
      else await interaction.reply(msg);
    } catch { /* ignorera */ }
  }
}

module.exports = {
  route, dispatch, runUpdate, handleUpdate,
};
