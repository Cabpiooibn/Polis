// "nollställ" i hostens konsol: tar bort alla tider, pass och inaktivitetsanmälningar så att alla börjar om från noll.
// Inställningar, roller, kanaler och paneler rörs inte, och den som är i tjänst just nu fortsätter sitt pass.
// Finns bara i konsolen, så att ingen i Discord kan råka trycka på det.
const db = require('./db');
const t = require('./time');
const { COLORS, embed, inParallel, sendLog, setRole } = require('./util');

const nameOf = (client, id) => client.guilds.cache.get(id)?.name ?? `en server boten inte är med i längre (${id})`;
const total = (g) => Object.values(g.stats).reduce((a, s) => a + (s.total?.ms || 0), g.archive?.ms || 0);
const passes = (g) => Object.values(g.stats).reduce((a, s) => a + (s.total?.passes || 0), g.archive?.passes || 0);

// Vad skulle försvinna? Tom text = det finns inget sparat.
function preview(client) {
  const today = t.todayStr();
  const lines = [];
  for (const id of db.allGuildIds()) {
    const g = db.guild(id);
    const people = Object.keys(g.stats).length;
    const recs = Object.values(g.inactivity);
    if (!people && !recs.length && !g.archive) continue;
    const open = recs.filter((r) => ['pending', 'approved'].includes(r.status) && r.to >= today).length;
    const onDuty = Object.keys(g.duty).length;
    lines.push(
      `  ${nameOf(client, id)}`,
      `    ${people} poliser, ${passes(g)} pass, ${t.formatDuration(total(g))}`,
      `    ${recs.length} inaktivitetsanmälningar${open ? ` (${open} gäller nu eller framöver)` : ''}`,
      ...(onDuty ? [`    ${onDuty} i tjänst just nu – deras pass fortsätter`] : []),
    );
  }
  return lines.join('\n');
}

async function resetGuild(client, id) {
  const g = db.guild(id);
  const recs = Object.values(g.inactivity);
  g.stats = {};
  delete g.archive;
  g.inactivity = {}; // numreringen fortsätter, så att en gammal knapp aldrig kan svara på en ny anmälan
  g.inactWarned = {};
  g.watchSince = Date.now(); // ingen ska räknas som inaktiv för tid före nollställningen
  delete g.lastReport;
  g.reportRetry = null;
  g.monthRetry = null;
  db.save();

  const guild = client.guilds.cache.get(id);
  if (!guild || guild.available === false) return;
  const inactivity = require('./features/inactivity');
  const away = new Set(recs.filter((r) => r.status === 'approved' && r.roleGiven).map((r) => r.userId));
  await inParallel([...away], 3, (userId) => setRole(guild, g, userId, g.config.inactivity?.role, false, 'inact', 'Nollställt'));
  // knapparna på anmälningar som väntade på svar försvinner
  for (const r of recs.filter((x) => x.status === 'pending')) {
    await inactivity.refreshReview(guild, g, Object.assign(r, { status: 'ended', endedEarly: t.todayStr(), endedWhy: 'Nollställt' }));
  }
  for (const part of ['activity', 'inactivity', 'report']) {
    await require(`./features/${part}`).updatePanel(guild).catch((err) => console.warn(`[${guild.name}] Panelen: ${err.message}`));
  }
  sendLog(guild, g.config.duty?.logChannel, embed(guild, COLORS.gold).setDescription('🧹 Alla tider, pass och inaktivitetsanmälningar är nollställda. Alla börjar om från noll.'));
}

async function reset(client) {
  const ids = db.allGuildIds();
  const jobs = ids.map((id) => resetGuild(client, id)); // datan töms direkt för alla, sedan rättas Discord till
  try { db.flush(true); } catch { db.save(); } // går det inte att spara just nu provar boten igen av sig själv
  await Promise.all(jobs);
}

// Två steg: "nollställ" visar vad som försvinner, "nollställ ja" gör det (inom tio minuter).
// ä kan komma fram på olika sätt från olika mobiler och paneler, så det räcker att ordet liknar.
const COMMAND = /^nollst.{1,3}ll(\s+ja)?$/u;
const WAIT = 10 * 60000;
let askedAt = 0;
async function command(client, cmd, say = console.log) {
  const what = preview(client);
  if (!what) { askedAt = 0; say('Det finns inga tider eller anmälningar sparade. Allt är redan nollställt.'); return false; }
  if (!COMMAND.exec(cmd)[1] || Date.now() - askedAt > WAIT) {
    askedAt = Date.now();
    say(`\n🧹 Det här tas bort:\n${what}\n\nInställningar, roller och kanaler rörs inte. Det går inte att ångra i boten.\nÄr du säker? Skriv  nollställ ja\n`);
    return false;
  }
  askedAt = 0;
  await reset(client);
  say('✅ Allt är nollställt. Alla börjar om från noll.');
  return true;
}

module.exports = { COMMAND, command, preview };
