// Enkel lagring i data/db.json – inga databaser behövs.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'db.json');
const COPIES = path.join(DIR, 'kopior'); // en kopia per dag, de 7 senaste sparas

let data = { guilds: {} };
let timer = null;

function read(file) {
  const d = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!d || typeof d !== 'object' || !d.guilds || typeof d.guilds !== 'object') throw new Error('filen har fel innehåll');
  return d;
}

const copies = () => { // senaste först
  try { return fs.readdirSync(COPIES).filter((f) => /^db-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort().reverse(); } catch { return []; }
};

function load() {
  try {
    data = read(FILE);
  } catch (err) {
    data = { guilds: {} };
    if (err.code === 'ENOENT') return; // första starten
    console.error(`[db] Kunde inte läsa db.json (${err.message}).`);
    try { fs.copyFileSync(FILE, `${FILE}.trasig-${Date.now()}`); } catch { /* ignorera */ }
    for (const f of copies()) {
      try {
        data = read(path.join(COPIES, f));
        console.error(`[db] Tiderna och inställningarna är återställda från kopian ${f}.`);
        return;
      } catch { /* prova nästa */ }
    }
    console.error('[db] Det finns ingen kopia att återställa från – börjar om tomt.');
  }
}

// En gång om dagen: spara undan filen som den var, så att allt går att få tillbaka om den blir trasig
let copyDay = null;
function dailyCopy() {
  const day = new Date().toISOString().slice(0, 10);
  if (copyDay === day) return;
  copyDay = day;
  try {
    const dest = path.join(COPIES, `db-${day}.json`);
    if (fs.existsSync(dest) || !fs.existsSync(FILE)) return;
    read(FILE); // kopiera aldrig en trasig fil
    fs.mkdirSync(COPIES, { recursive: true });
    fs.copyFileSync(FILE, dest);
    for (const old of copies().slice(7)) fs.rmSync(path.join(COPIES, old), { force: true });
  } catch (err) { console.warn('[db] Kunde inte spara dagens kopia:', err.message); }
}

function guild(id) {
  if (!data.guilds[id]) data.guilds[id] = {};
  const g = data.guilds[id];
  g.config ??= {};
  g.duty ??= {};         // userId -> pågående pass
  g.stats ??= {};        // userId -> statistik
  if (g.totals) {        // flytta data från version 1
    for (const [uid, rec] of Object.entries(g.totals)) {
      const s = (g.stats[uid] ??= { total: { ms: 0, passes: 0, longest: 0 }, weeks: {}, history: [], lastOut: null });
      s.total.ms += rec.total || 0;
      for (const [wk, ms] of Object.entries(rec.weeks || {})) {
        const w = (s.weeks[wk] ??= { ms: 0, passes: 0, longest: 0 });
        w.ms += typeof ms === 'number' ? ms : (ms.ms || 0);
      }
    }
    delete g.totals;
  }
  for (const [uid, d] of Object.entries(g.duty)) {
    // ett trasigt pass (t.ex. efter handredigering av db.json) tas bort i stället för att stoppa allt
    if (!d || typeof d !== 'object' || !Number.isFinite(d.start)) { delete g.duty[uid]; continue; }
    d.pausedMs ??= 0;
    d.pauseStart ??= null;
    d.confirmedAt ??= d.start;
    d.check ??= null;
  }
  g.inactivity ??= {};   // id -> ansökan
  g.nextInactivityId ??= 1;
  g.lastReportWeek ??= null;
  g.lastReminderWeek ??= null;
  // Veckans polis är borttaget – glöm det som sparades
  if ('mvp' in g) delete g.mvp;
  if (g.config.req?.mvpRole !== undefined) delete g.config.req.mvpRole;
  return g;
}

function allGuildIds() {
  return Object.keys(data.guilds);
}

function flush() {
  clearTimeout(timer);
  timer = null;
  fs.mkdirSync(DIR, { recursive: true });
  dailyCopy();
  const tmp = `${FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, FILE);
}

// Sparar senast 400 ms efter första ändringen – skjuts inte upp hur mycket som än händer
function save() {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    try { flush(); } catch (err) { console.error('[db] Kunde inte spara:', err); }
  }, 400);
}

module.exports = { load, guild, allGuildIds, save, flush };
