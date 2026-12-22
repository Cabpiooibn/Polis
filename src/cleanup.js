// Städar en gång om dagen så att boten är lika snabb efter flera år som den första dagen.
// Tiderna som syns i topplistor, rapporter och statistik rörs aldrig.
const fs = require('fs');
const path = require('path');
const db = require('./db');
const t = require('./time');

const LEFT_DAYS = 90; // den som lämnat servern så här länge tas bort (tiden finns kvar i hela polisens total)
const INACT_DAYS = 180; // avslutade inaktivitetsanmälningar
const HISTORY_DAYS = 61; // så långt bakåt kan ledningen ändra pass
const DAY_KEYS = 70; // räcker till månadsrapporten och jämförelsen med månaden innan
const WEEKS = 60;

function cleanGuild(g, today = t.todayStr()) {
  const out = { left: 0, inact: 0 };
  const now = t.dayStart(today);
  const firstDay = t.addDays(today, -DAY_KEYS);
  const firstWeek = t.weekKey(t.weekRef(-WEEKS, new Date(now + t.DAY / 2)));
  const keepFrom = now - HISTORY_DAYS * t.DAY;
  for (const [id, s] of Object.entries(g.stats)) {
    if (s.left && !g.duty[id] && now - s.left > LEFT_DAYS * t.DAY) {
      g.archive ??= { ms: 0, passes: 0 };
      g.archive.ms += s.total.ms;
      g.archive.passes += s.total.passes;
      delete g.stats[id];
      out.left++;
      continue;
    }
    for (const day of Object.keys(s.days || {})) if (day < firstDay || !s.days[day]) delete s.days[day];
    for (const wk of Object.keys(s.weeks)) if (wk < firstWeek) delete s.weeks[wk];
    s.history = s.history.filter((p, i) => i < 25 || p.end >= keepFrom).slice(0, 150);
  }
  const cut = t.addDays(today, -INACT_DAYS);
  for (const [id, r] of Object.entries(g.inactivity)) {
    if (!['pending', 'approved'].includes(r.status) && (r.endedEarly ?? r.to) < cut) { delete g.inactivity[id]; out.inact++; }
  }
  return out;
}

// Gamla filer: rester efter uppdateringar, trasiga kopior och bilder som bytts ut
function cleanFiles(now = Date.now()) {
  let n = 0;
  const remove = (p) => { try { fs.rmSync(p, { recursive: true, force: true }); n++; } catch { /* ligger kvar till nästa gång */ } };
  const list = (dir) => { try { return fs.readdirSync(dir); } catch { return []; } };
  const root = path.join(db.DIR, '..');
  if (fs.existsSync(path.join(root, '.uppdatering'))) remove(path.join(root, '.uppdatering'));
  for (const f of list(db.DIR)) {
    const p = path.join(db.DIR, f);
    try { if (/^db\.json\.(trasig-\d+|tmp)$/.test(f) && now - fs.statSync(p).mtimeMs > 30 * t.DAY) remove(p); } catch { /* ignorera */ }
  }
  const used = new Set();
  for (const id of db.allGuildIds()) {
    const l = db.guild(id).config.look || {};
    for (const kind of ['banner', 'logo']) if (l[`${kind}Ext`]) used.add(`${id}-${kind}.${l[`${kind}Ext`]}`);
  }
  for (const f of list(path.join(db.DIR, 'look'))) if (!used.has(f)) remove(path.join(db.DIR, 'look', f));
  return n;
}

let lastFiles = null;
// Körs varje minut, men städar bara en gång om dagen (efter kl. 04, när det är som lugnast)
async function tick(client) {
  const today = t.todayStr();
  if (t.parts().h < 4) return;
  for (const guildId of db.allGuildIds()) {
    const guild = client.guilds.cache.get(guildId);
    if (!guild || guild.available === false) continue;
    const g = db.guild(guildId);
    if (g.cleanDay === today) continue;
    g.cleanDay = today;
    delete g.inactPruneDay;
    await require('./features/activity').syncLeft(guild).catch(() => false); // vilka har lämnat?
    const r = cleanGuild(g, today);
    db.save();
    if (r.left || r.inact) console.log(`[${guild.name}] Städat: ${r.left} som lämnat för länge sedan, ${r.inact} gamla anmälningar.`);
  }
  if (lastFiles !== today) { lastFiles = today; cleanFiles(); }
}

module.exports = {
  tick, cleanGuild, cleanFiles, LEFT_DAYS,
};
