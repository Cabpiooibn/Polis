// Uppdaterar boten från GitHub utan länkar: skriv "uppdatera" i konsolen eller /uppdatera i Discord.
// Hämtar källkoden från github.com/Cabpiooibn/Polis (main) och skriver bara över botens egna filer.
// .env (token) och data/ (statistik) rörs aldrig.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { spawn } = require('child_process');

const REPO = 'Cabpiooibn/Polis';
const BRANCH = 'main';
const TARBALL = `https://codeload.github.com/${REPO}/tar.gz/refs/heads/${BRANCH}`;
const RAW_PKG = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/package.json`;
const ROOT = path.join(__dirname, '..');
const ROOT_FILES = ['index.js', 'package.json', 'package-lock.json', 'README.md', 'START-HAR.txt', '.env.example', '.js', '*.js'];

const allowed = (p) => p.startsWith('src/') || p.startsWith('assets/') || ROOT_FILES.includes(p);

const ownPackage = () => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')); } catch { return {}; } };

// Två nummer: "version" räknas upp vid varje ändring, så att boten märker att det finns något nytt.
// "visas" är det som syns (v1) och ändras bara när det är dags för en ny stor version.
const currentVersion = () => ownPackage().version || '0.0.0';
const label = () => ownPackage().visas || 'v1';

function compare(a, b) {
  const pa = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  return 0;
}

async function download(url, ms = 90000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'IBRP-Polisbot' } });
    if (!res.ok) throw new Error(`GitHub svarade ${res.status}`);
    return Buffer.from(await res.arrayBuffer());
  } finally {
    clearTimeout(timer);
  }
}

// ---- enkel tar-läsare (GitHub-tarbollar) ----
const cstr = (buf, start, len) => {
  const s = buf.subarray(start, start + len);
  const end = s.indexOf(0);
  return s.subarray(0, end === -1 ? s.length : end).toString('utf8');
};

function parsePax(data) {
  const out = {};
  let i = 0;
  const s = data.toString('utf8');
  while (i < s.length) {
    const sp = s.indexOf(' ', i);
    if (sp === -1) break;
    const len = parseInt(s.slice(i, sp), 10);
    if (!len) break;
    const rec = s.slice(sp + 1, i + len - 1);
    const eq = rec.indexOf('=');
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1);
    i += len;
  }
  return out;
}

function parseTar(buf) {
  const files = [];
  let off = 0;
  let longName = null;
  let pax = null;
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512);
    if (h.every((b) => b === 0)) break;
    const name = cstr(h, 0, 100);
    const prefix = cstr(h, 345, 155);
    const size = parseInt(cstr(h, 124, 12).trim() || '0', 8);
    const type = h[156] ? String.fromCharCode(h[156]) : '0';
    const data = buf.subarray(off + 512, off + 512 + size);
    off += 512 + Math.ceil(size / 512) * 512;
    if (type === 'L') { longName = cstr(data, 0, size); continue; }
    if (type === 'x') { pax = parsePax(data); continue; }
    if (type === 'g') continue;
    const full = pax?.path || longName || (prefix ? `${prefix}/${name}` : name);
    longName = null;
    pax = null;
    if (type === '0' || type === '7') files.push({ name: full, data: Buffer.from(data) });
  }
  return files;
}

// Ta bort översta mappen (t.ex. "Polis-main/") och stoppa konstiga sökvägar
function clean(name) {
  const parts = name.split('/').slice(1);
  if (!parts.length || parts.some((p) => p === '..' || p === '')) return null;
  return parts.join('/');
}

async function fetchRelease() {
  const tar = parseTar(zlib.gunzipSync(await download(TARBALL)));
  const files = new Map();
  for (const f of tar) {
    const p = clean(f.name);
    if (p && allowed(p)) files.set(p, f.data);
  }
  if (!files.has('package.json') || !files.has('src/bot.js') || !files.has('index.js')) {
    throw new Error('Nedladdningen var ofullständig. Försök igen om en stund.');
  }
  const pkg = JSON.parse(files.get('package.json').toString('utf8'));
  return { files, version: pkg.version, label: pkg.visas || 'v1' };
}

function walk(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : [p];
  });
}

const TMP = path.join(ROOT, '.uppdatering');
const put = (dir, p, data) => {
  const dest = path.join(dir, p);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, data);
};
const clearTmp = () => { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch { /* ignorera */ } };

// Går den nya versionen att starta? Alla filer läses in i en egen process, utan att logga in.
// Returnerar felet, eller null om allt är bra (eller om det inte går att prova här).
function tryNew(files) {
  const deps = (text) => { try { return JSON.stringify(JSON.parse(text).dependencies); } catch { return null; } };
  // nya paket installeras först vid omstarten, så då går det inte att prova i förväg
  if (!files.has('src/check.js') || deps(files.get('package.json')) !== JSON.stringify(ownPackage().dependencies)) return Promise.resolve(null);
  return new Promise((done) => {
    let out = '';
    const env = { ...process.env, NODE_OPTIONS: '', TOKEN: '' };
    const child = spawn(process.execPath, [path.join(TMP, 'src', 'check.js')], { cwd: TMP, env, stdio: ['ignore', 'ignore', 'pipe'] });
    const timer = setTimeout(() => { child.kill('SIGKILL'); done(null); }, 60000);
    child.stderr.on('data', (d) => { out = (out + d).slice(-4000); });
    child.on('error', () => { clearTimeout(timer); done(null); });
    child.on('close', (code) => { clearTimeout(timer); done(code === 1 ? (out.match(/^\w*Error: .*$/m)?.[0] ?? 'okänt fel') : null); });
  });
}

// Byter filerna. Går något fel på vägen (t.ex. full disk) läggs de gamla tillbaka, så att boten alltid går att starta.
function apply(files) {
  const old = new Map();
  for (const p of files.keys()) { try { old.set(p, fs.readFileSync(path.join(ROOT, p))); } catch { old.set(p, null); } }
  try {
    for (const [p, data] of files) put(ROOT, p, data);
  } catch (err) {
    for (const [p, data] of old) {
      try { if (data) put(ROOT, p, data); else fs.rmSync(path.join(ROOT, p), { force: true }); } catch { /* ta så många det går */ }
    }
    throw new Error(`filerna kunde inte bytas (${err.message}). Den gamla versionen ligger kvar.`);
  }
  // ta bort gammal kod och gamla bilder som inte finns längre (egna bilder ligger i data/ och rörs inte)
  const keep = new Set([...files.keys()].map((p) => path.join(ROOT, p)));
  let removed = 0;
  for (const f of [...walk(path.join(ROOT, 'src')), ...walk(path.join(ROOT, 'assets'))]) {
    if (!keep.has(f)) { fs.rmSync(f, { force: true }); removed++; }
  }
  return removed;
}

let running = false;
/** Returnerar { updated, from, to, oldLabel, label, files, removed } */
async function update({ force = false, beforeApply = null } = {}) {
  if (running) throw new Error('En uppdatering pågår redan.');
  running = true;
  try {
    const from = currentVersion();
    const oldLabel = label();
    const { files, version, label: newLabel } = await fetchRelease();
    if (!force && compare(version, from) <= 0) return { updated: false, from, to: version, oldLabel, label: oldLabel };
    clearTmp();
    for (const [p, data] of files) put(TMP, p, data);
    const broken = await tryNew(files);
    if (broken) throw new Error(`den nya versionen går inte att starta (${broken}), så den installeras inte.`);
    clearTmp();
    await beforeApply?.(); // filerna byts först precis innan omstarten
    const removed = apply(files);
    return {
      updated: true, from, to: version, oldLabel, label: newLabel, files: files.size, removed,
    };
  } finally {
    clearTmp();
    running = false;
  }
}

async function latestVersion() {
  const pkg = JSON.parse((await download(RAW_PKG, 15000)).toString('utf8'));
  return pkg.version;
}

// Panelen (Pterodactyl) startar inte en bot som gått ner två gånger inom 60 sekunder – då förblir den avstängd.
// Hur länge måste boten vänta innan den får starta om? (ms, 0 om den varit igång länge nog)
const hostWait = () => Math.max(0, Math.ceil(70000 - process.uptime() * 1000));

// Starta om så att den nya koden laddas. Panelen startar boten igen av sig själv.
let restarting = false;
function restart(beforeExit) {
  if (restarting) return;
  restarting = true;
  console.log('\n🔄 Startar om för att använda den nya versionen (det här är inget fel).');
  console.log('   Kommer boten inte tillbaka inom en minut: tryck Start i panelen.\n');
  setTimeout(async () => {
    setTimeout(() => process.exit(1), 5000).unref(); // startar om även om utloggningen från Discord hänger sig
    try { await beforeExit?.(); } catch { /* ignorera */ }
    process.exit(1);
  }, 1500);
}

module.exports = {
  update, apply, latestVersion, currentVersion, label, compare, restart, hostWait, parseTar, clean, allowed, REPO,
};
