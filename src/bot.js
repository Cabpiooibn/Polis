const {
  Client, GatewayIntentBits, Events, Partials, Options,
} = require('discord.js');
const { getToken } = require('./env');
const db = require('./db');
const { registerCommands, clearGlobalCommands } = require('./commandsync');
const welcome = require('./features/welcome');
const activity = require('./features/activity');
const inactivity = require('./features/inactivity');
const leaders = require('./features/leaders');
const report = require('./features/report');
const stats = require('./features/stats');
const watch = require('./features/watch');
const cleanup = require('./cleanup');
const updater = require('./updater');
const router = require('./router');
const readline = require('readline');

const token = getToken();
if (!token) {
  console.error('\n❌ Ingen token hittades!');
  console.error('Skapa en fil som heter .env i samma mapp som index.js med raden:');
  console.error('TOKEN=din-bot-token-här\n');
  process.exit(1);
}

db.load();

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers],
  partials: [Partials.GuildMember],
  // Spara bara det boten använder i minnet (viktigt med flera tusen medlemmar)
  makeCache: Options.cacheWithLimits({
    ...Options.DefaultMakeCacheSettings, MessageManager: 5, ReactionManager: 0, PresenceManager: 0, VoiceStateManager: 0, GuildScheduledEventManager: 0, StageInstanceManager: 0, GuildInviteManager: 0,
  }),
  // Varje timme: glöm gamla meddelanden (t.ex. alla DM) och personer som inte är kvar på någon server
  sweepers: {
    messages: { interval: 3600, lifetime: 1800 },
    users: { interval: 3600, filter: () => (user) => user.id !== client.user?.id && !client.guilds.cache.some((guild) => guild.members.cache.has(user.id)) },
  },
});

client.once(Events.ClientReady, async (c) => {
  // Skydd: om botens application skickar kommandon till en annan tjänst (t.ex. VaultCord)
  // når de aldrig den här boten. Städa bort våra kommandon och förklara vad som behöver göras.
  try {
    const app = await c.application.fetch();
    if (app.interactionsEndpointURL) {
      console.error('\n❌ Den här Discord-botten används redan av en annan tjänst (t.ex. VaultCord).');
      console.error(`   Alla kommandon skickas till ${app.interactionsEndpointURL} och når aldrig den här boten.`);
      console.error('   Tar bort polisbotens kommandon från den botten så att de inte krockar...');
      for (const guild of c.guilds.cache.values()) {
        try { await guild.commands.set([]); console.error(`   ✔ Rensat på ${guild.name}`); } catch (err) { console.error(`   ✖ ${guild.name}: ${err.message}`); }
      }
      console.error('\n👉 Skapa en NY application på discord.com/developers/applications för polisboten,');
      console.error('   lägg dess token i .env och starta om. Rör inte VaultCord-botten.\n');
      process.exit(1);
    }
  } catch (err) {
    console.warn('Kunde inte kontrollera botens inställningar:', err.message);
  }

  await clearGlobalCommands(c);

  activity.setOnlineSince(Date.now());
  require('./start').clearMark(); // starten gick bra
  console.log(`\n🚓 Inloggad som ${c.user.tag} · ${updater.label()}`);
  console.log('Bjud in boten med den här länken:');
  console.log(`https://discord.com/oauth2/authorize?client_id=${c.user.id}&scope=bot%20applications.commands&permissions=269601936\n`);
  for (const guild of c.guilds.cache.values()) {
    db.guild(guild.id);
    await registerCommands(guild);
    // alla paneler ritas om vid start – så får de nya knapparna direkt efter en uppdatering
    activity.updatePanel(guild).catch(() => {});
    inactivity.updatePanel(guild).catch(() => {});
    report.updatePanel(guild).catch(() => {});
    syncLeft(guild);
  }
  db.save();
  checkForUpdate();
  setTimeout(runTicks, 10000);
  setInterval(runTicks, 60000);
});

// Vilka har lämnat medan boten var avstängd? Gick det inte att hämta listan: försök igen om 5 min
function syncLeft(guild) {
  activity.syncLeft(guild)
    .catch((err) => { console.warn(`[${guild.name}] Medlemslistan: ${err.message}`); return false; })
    .then((done) => { if (!done) setTimeout(() => syncLeft(guild), 300000); });
}

client.on(Events.GuildCreate, async (guild) => {
  db.guild(guild.id);
  db.save();
  await registerCommands(guild);
});

client.on(Events.Error, (err) => console.error('Discord-fel:', err.message));
client.on(Events.Warn, (msg) => console.warn('Discord:', msg));
client.on(Events.ShardDisconnect, () => console.warn('Tappade anslutningen till Discord – kopplar upp igen...'));
client.on(Events.ShardResume, () => console.log('Ansluten till Discord igen.'));

// Lämnar någon servern mitt i ett pass stämplas hen ut direkt (i stället för att räknas till maxlängden)
client.on(Events.GuildMemberRemove, (member) => {
  const g = db.guild(member.guild.id);
  // syns inte längre i topplistor och rapporter (tiden finns kvar om hen kommer tillbaka)
  if (g.stats[member.id]) { g.stats[member.id].left = Date.now(); db.save(); }
  leaders.onLeave(member.guild, [member.id]).catch((err) => console.warn('Ledningen när någon lämnade:', err.message));
  if (!g.duty[member.id]) return;
  activity.clockOut(member.guild, member.id, { reason: 'left' }).catch((err) => console.warn('Utstämpling när någon lämnade:', err.message));
});

client.on(Events.GuildMemberAdd, (member) => {
  const g = db.guild(member.guild.id);
  if (g.stats[member.id]?.left) { delete g.stats[member.id].left; db.save(); } // tillbaka – syns igen
  inactivity.onRejoin(member.guild, member.id);
  welcome.onMemberJoin(member).catch((err) => console.error('Välkomst-fel:', err));
});

let ticking = false;
const busy = new Set(); // delar som fortfarande håller på från en tidigare minut
async function runTicks() {
  if (ticking) return;
  ticking = true;
  // Var del för sig – ett fel i en del stoppar inte de andra
  for (const [name, mod] of [['aktivitet', activity], ['inaktivitet', inactivity], ['veckorapport', report], ['månadsrapport', stats], ['inaktiva', watch], ['städningen', cleanup]]) {
    // Håller en del fortfarande på (t.ex. många DM) körs den inte en gång till samtidigt – då kunde saker hända två gånger
    if (busy.has(name)) continue;
    busy.add(name);
    const job = Promise.resolve().then(() => mod.tick(client))
      .catch((err) => console.error(`Fel i schemaläggaren (${name}):`, err?.message ?? err))
      .finally(() => busy.delete(name));
    // en del som fastnar (t.ex. Discord svarar aldrig) får vänta högst 50 s innan nästa del körs – annars skulle allt schemalagt stanna
    let timer;
    await Promise.race([job, new Promise((res) => { timer = setTimeout(res, 50000); })]);
    clearTimeout(timer);
  }
  ticking = false;
}

client.on(Events.InteractionCreate, (interaction) => router.dispatch(interaction, { saveAndClose }));

// ---------- uppdatering ----------
async function saveAndClose() {
  try { db.flush(); } catch (err) { console.error(err); }
  try { await client.destroy(); } catch { /* ignorera */ }
}

async function checkForUpdate(tell = false) {
  try {
    if (updater.compare(await updater.latestVersion(), updater.currentVersion()) > 0) {
      console.log('\n⬆️  Det finns en uppdatering. Skriv  uppdatera  här i konsolen, eller /uppdatera i Discord.\n');
    } else if (tell) console.log('Du har den senaste.');
  } catch { /* ingen kontakt med GitHub – ingen fara */ }
}

// Kommandon i hostens konsol (skriv och tryck Enter)
function consoleCommands() {
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('error', () => {});
  rl.on('line', async (line) => {
    const cmd = line.trim().toLowerCase();
    if (!cmd) return;
    if (['uppdatera', 'update', 'uppdatera tvinga'].includes(cmd)) {
      try {
        if (await router.runUpdate(cmd.endsWith('tvinga'), (t) => console.log(t))) updater.restart(saveAndClose);
      } catch (err) {
        console.error(`❌ Uppdateringen misslyckades: ${err.message}\n   Boten kör vidare som vanligt.`);
      }
    } else if (['stop', 'stopp', 'avsluta', 'exit'].includes(cmd)) {
      shutdown(); // en del hostar skickar "stop" i konsolen när man trycker Stop
    } else if (cmd === 'version') {
      console.log(`Version ${updater.label()}`);
      checkForUpdate(true);
    } else if (['hjälp', 'help', '?'].includes(cmd)) {
      console.log('Kommandon i konsolen:\n  uppdatera          hämta senaste versionen och starta om\n  uppdatera tvinga   installera om även om du har senaste\n  version            visa versionen\n  stop               spara och stäng av');
    } else {
      console.log(`Okänt kommando "${cmd}". Skriv  hjälp  för att se vad som finns.`);
    }
  });
}
consoleCommands();

let shuttingDown = false;
function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('Stänger av – sparar data...');
  try { db.flush(); } catch (err) { console.error(err); }
  setTimeout(() => process.exit(0), 3000).unref(); // om Discord inte svarar på utloggningen
  Promise.resolve(client.destroy()).catch(() => {}).finally(() => process.exit(0));
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('unhandledRejection', (err) => console.error('Ohanterat fel:', err));
// Ett oväntat fel ska inte stänga av boten – logga, spara och kör vidare
process.on('uncaughtException', (err) => {
  console.error('Oväntat fel (boten kör vidare):', err);
  try { db.flush(); } catch { /* ignorera */ }
});

client.login(token).catch((err) => {
  console.error('\n❌ Kunde inte logga in:', err.message);
  if (/disallowed intents/i.test(err.message)) {
    console.error('Slå på "Server Members Intent" under Bot i Discord Developer Portal.');
  } else if (/token/i.test(err.message)) {
    console.error('Token är fel. Skapa en ny under Bot › Reset Token och klistra in den i .env.');
  }
  process.exit(1);
});
