// Enkel lagring i data/db.json – inga databaser behövs.
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data');
const FILE = path.join(DIR, 'db.json');
const COPIES = path.join(DIR, 'kopior'); // en kopia per dag (de 7 senaste) och en från den senaste timmen
const LATEST = 'db-senaste.json';

let data = { guilds: {} };
let timer = null;
let savedAt = null; // när datan sparades senast innan boten startade
let whole = false; // filen på disken är hel: den gick att läsa in, eller så är den skriven av boten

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
    whole = true;
    savedAt = fs.statSync(FILE).mtimeMs;
  } catch (err) {
    whole = false;
    data = { guilds: {} };
    if (err.code === 'ENOENT') return; // första starten
    console.error(`[db] Kunde inte läsa db.json (${err.message}).`);
    try { fs.copyFileSync(FILE, `${FILE}.trasig-${Date.now()}`); } catch { /* ignorera */ }
    for (const f of [LATEST, ...copies()]) {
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
    if (!whole || fs.existsSync(dest) || !fs.existsSync(FILE)) return; // kopiera aldrig en trasig fil
    fs.mkdirSync(COPIES, { recursive: true });
    fs.copyFileSync(FILE, dest);
    for (const old of copies().slice(7)) fs.rmSync(path.join(COPIES, old), { force: true });
  } catch (err) { console.warn('[db] Kunde inte spara dagens kopia:', err.message); }
}

// En gång i timmen: en kopia som garanterat ligger på disken. Stängs hosten av hårt mitt i en skrivning tappas högst en timme.
let copyAt = 0;
function hourlyCopy(text, now = false) {
  if (!now && Date.now() - copyAt < 3600000) return;
  copyAt = Date.now();
  try {
    fs.mkdirSync(COPIES, { recursive: true });
    const dest = path.join(COPIES, LATEST);
    const fd = fs.openSync(`${dest}.tmp`, 'w');
    try { fs.writeFileSync(fd, text); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
    fs.renameSync(`${dest}.tmp`, dest);
  } catch (err) { console.warn('[db] Kunde inte spara timkopian:', err.message); }
}

// Saker från funktioner som inte finns längre (Rakel, ansökningar, varningar, enheter, Veckans polis)
const GONE = ['applications', 'nextAppId', 'nextWarnId', 'personnel', 'rakel', 'unitWeeks', 'warnings', 'mvp', 'created'];
const GONE_CONFIG = ['apps', 'rakel', 'staff'];

// Går igenom en servers data en gång när den läses in: fyller i det som saknas och tar bort skräp
function normalize(g) {
  g.config ??= {};
  g.duty ??= {};         // userId -> pågående pass
  g.stats ??= {};        // userId -> statistik
  for (const [uid, d] of Object.entries(g.duty)) {
    // ett trasigt pass (t.ex. efter handredigering av db.json) tas bort i stället för att stoppa allt
    if (!d || typeof d !== 'object' || !Number.isFinite(d.start)) { delete g.duty[uid]; continue; }
    d.confirmedAt ??= d.start;
    d.check ??= null;
  }
  for (const [uid, s] of Object.entries(g.stats)) {
    if (!s || typeof s !== 'object') { delete g.stats[uid]; continue; }
    s.total ??= { ms: 0, passes: 0, longest: 0 };
    s.weeks ??= {};
    s.history ??= [];
    s.lastOut ??= null;
  }
  g.inactivity ??= {};   // id -> ansökan
  g.nextInactivityId ??= 1;
  g.lastReportWeek ??= null;
  g.lastReminderWeek ??= null;
  if (!Array.isArray(g.config.managerRoles) && g.config.managerRole) g.config.managerRoles = [g.config.managerRole];
  delete g.config.managerRole;
  for (const key of GONE) delete g[key];
  for (const key of GONE_CONFIG) delete g.config[key];
  if (g.config.req) delete g.config.req.mvpRole;
  return g;
}

const ready = new WeakSet();
function guild(id) {
  const g = (data.guilds[id] ??= {});
  if (!ready.has(g)) { normalize(g); ready.add(g); }
  return g;
}

function allGuildIds() {
  return Object.keys(data.guilds);
}

// copy: ta timkopian på en gång (t.ex. efter en nollställning, så att de gamla tiderna inte kommer tillbaka därifrån)
function flush(copy = false) {
  clearTimeout(timer);
  timer = null;
  fs.mkdirSync(DIR, { recursive: true });
  dailyCopy();
  const tmp = `${FILE}.tmp`;
  const text = JSON.stringify(data); // utan radbrytningar: hälften så stor fil och dubbelt så snabbt
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, FILE);
  whole = true;
  hourlyCopy(text, copy === true);
}

// Sparar senast 400 ms efter första ändringen – skjuts inte upp hur mycket som än händer.
// Är filen stor (många poliser) sparas det lite glesare, så att boten aldrig lägger mer än några procent av tiden på det.
let took = 0;
let failed = false;
function save(wait = Math.min(5000, Math.max(400, took * 25))) {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    const t0 = Date.now();
    try {
      flush();
      if (failed) console.log('[db] Det går att spara igen. Inget är tappat.');
      failed = false;
    } catch (err) {
      // t.ex. full disk: allt finns kvar i minnet, försök igen varje halvminut
      if (!failed) console.error('[db] Kunde inte spara (försöker igen):', err.message);
      failed = true;
      save(30000);
    }
    took = Date.now() - t0;
  }, wait);
}

module.exports = {
  load, guild, allGuildIds, save, flush, normalize, DIR, savedAt: () => savedAt,
};
