// Bildkort: tjänstekort, topplista och välkomstbild (ren JavaScript via pureimage)
const path = require('path');
const fs = require('fs');
const { PassThrough, Readable } = require('stream');
const PImage = require('pureimage');

const ASSETS = path.join(__dirname, '..', 'assets');
let fontsLoaded = false;
function loadFonts() {
  if (fontsLoaded) return;
  PImage.registerFont(path.join(ASSETS, 'fonts', 'Poppins-Bold.ttf'), 'PoppinsBold').loadSync();
  PImage.registerFont(path.join(ASSETS, 'fonts', 'Poppins-Medium.ttf'), 'PoppinsMedium').loadSync();
  fontsLoaded = true;
}

const C = {
  bg: '#0F1E2B', panel: '#152A3C', panel2: '#1B3550', line: '#22405A', text: '#F2F7FB', muted: '#8FA9BF',
  ice: '#5FB8F0', gold: '#F2C14E', green: '#2ECC71', red: '#D9443B', blue: '#3B86E0', silver: '#C9D3DC', bronze: '#D08A4E',
};

// ---------- hjälp ----------
function toBuffer(img) {
  return new Promise((resolve, reject) => {
    const s = new PassThrough();
    const chunks = [];
    s.on('data', (c) => chunks.push(c));
    s.on('end', () => resolve(Buffer.concat(chunks)));
    s.on('error', reject);
    PImage.encodePNGToStream(img, s).catch(reject);
  });
}

// Bara tecken som typsnittet kan rita (latin + svenska tecken)
function clean(s, fallback = 'Okänd') {
  const out = String(s || '').replace(/[^\u0020-\u017F\u2010-\u2027]/g, '').replace(/\s+/g, ' ').trim();
  return out || fallback;
}

// Namnet att visa på bilderna: smeknamnet om det går att rita, annars användarnamnet (emoji/kinesiska saknas i typsnittet)
function memberName(m, fallback = 'Okänd') {
  if (!m) return fallback;
  const tries = [m.displayName, m.user?.globalName, m.user?.username, m.username];
  for (const n of tries) {
    const c = clean(n, '');
    if (/[\p{L}\p{N}]/u.test(c) && c.replace(/[^\p{L}]/gu, '').length >= Math.min(2, String(n).replace(/[^\p{L}]/gu, '').length)) return c;
  }
  return fallback;
}

function textW(ctx, s) {
  try { return ctx.measureText(s).width; } catch { return s.length * 10; }
}

function fitText(ctx, s, maxW) {
  let t = s;
  while (t.length > 1 && textW(ctx, t) > maxW) t = t.slice(0, -1);
  return t === s ? s : `${t.trimEnd()}…`;
}

function rrect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
  ctx.fill();
}

function circle(ctx, cx, cy, r) {
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.closePath();
  ctx.fill();
}

const fmtH = (ms) => {
  const min = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(min / 60);
  if (!h) return `${min} min`;
  return min % 60 ? `${h} h ${min % 60} min` : `${h} h`;
};

// Rund profilbild (bitmap) med mjuk kant
function roundAvatar(src, size) {
  const b = PImage.make(size, size);
  const c = b.getContext('2d');
  c.drawImage(src, 0, 0, src.width, src.height, 0, 0, size, size);
  const r = size / 2;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x + 0.5 - r, y + 0.5 - r);
      if (d > r - 1) {
        const rgba = b.getPixelRGBA(x, y);
        const a = rgba & 255;
        const k = Math.max(0, Math.min(1, r - d));
        b.setPixelRGBA(x, y, ((rgba & 0xffffff00) | Math.round(a * k)) >>> 0);
      }
    }
  }
  return b;
}

// Initialer när profilbilden inte kan hämtas
function drawAvatar(ctx, avatar, name, cx, cy, size, ring) {
  if (ring) { ctx.fillStyle = ring; circle(ctx, cx, cy, size / 2 + 5); }
  ctx.fillStyle = C.panel2; circle(ctx, cx, cy, size / 2);
  if (avatar) {
    const a = roundAvatar(avatar, Math.round(size));
    ctx.drawImage(a, Math.round(cx - size / 2), Math.round(cy - size / 2));
  } else {
    const ini = clean(name, '?').split(' ').map((p) => p[0]).join('').slice(0, 2).toUpperCase();
    ctx.fillStyle = C.ice;
    ctx.font = `${Math.round(size * 0.38)}pt PoppinsBold`;
    ctx.fillText(ini, cx - textW(ctx, ini) / 2, cy + size * 0.14);
  }
}

let logoCache = null;
async function logo() {
  if (!logoCache) logoCache = await PImage.decodePNGFromStream(fs.createReadStream(path.join(ASSETS, 'logo.png')));
  return logoCache;
}

// Rita loggan inom en ruta (behåller formen). override: bitmap = egen logga, null = ingen logga, undefined = standard
async function drawLogo(ctx, override, x, y, w, h) {
  const lg = override === undefined ? await logo() : override;
  if (!lg) return;
  const sc = Math.min(w / lg.width, h / lg.height);
  const dw = lg.width * sc; const dh = lg.height * sc;
  ctx.drawImage(lg, 0, 0, lg.width, lg.height, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
}

const avatarCache = new Map();
function remember(url, img) {
  if (avatarCache.size > 300) avatarCache.delete(avatarCache.keys().next().value);
  avatarCache.set(url, { img, at: Date.now() });
}
async function decodePng(buf) {
  return PImage.decodePNGFromStream(Readable.from(buf));
}

// Hämta en profilbild som bitmap (cache 1 h), null om det misslyckas
async function loadAvatar(url) {
  if (!url) return null;
  const hit = avatarCache.get(url);
  // lyckade bilder sparas 1 h, misslyckade 10 min (så att en trasig bild inte hämtas vid varje omritning)
  if (hit && Date.now() - hit.at < (hit.img ? 3600000 : 600000)) return hit.img;
  try {
    // högst 4 s för hela nedladdningen, så att en seg bildserver aldrig fastnar i panelen
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    let buf;
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      buf = Buffer.from(await res.arrayBuffer());
    } finally { clearTimeout(timer); }
    const img = await decodePng(buf);
    remember(url, img);
    return img;
  } catch {
    remember(url, null);
    return null;
  }
}

function avatarUrl(user) {
  try { return user.displayAvatarURL({ extension: 'png', size: 128, forceStatic: true }); } catch { return null; }
}

function topBar(ctx, w) {
  ctx.fillStyle = C.red; ctx.fillRect(0, 0, w / 2 - 3, 6);
  ctx.fillStyle = C.blue; ctx.fillRect(w / 2 + 3, 0, w / 2, 6);
}

function stripes(ctx, w, h) {
  const shapes = [[w - 260, h, w - 150, 0, w - 90, 0, w - 200, h, C.panel], [w - 150, h, w - 40, 0, w, 0, w, 60, w - 90, h, '#13283A']];
  for (const s of shapes) {
    ctx.fillStyle = s[s.length - 1];
    ctx.beginPath();
    ctx.moveTo(s[0], s[1]);
    for (let i = 2; i < s.length - 1; i += 2) ctx.lineTo(s[i], s[i + 1]);
    ctx.closePath();
    ctx.fill();
  }
}

// ---------- Tjänstekort ----------
/**
 * d: { name, rank, org, avatar(bitmap|null), onDuty, unit, shiftMs, weekMs, goalMs, lastWeekMs, totalMs,
 *      passes, place, placeOf, streak, warnings, warnLimit, weeks: [{label, ms, current}] }
 */
async function dutyCard(d) {
  loadFonts();
  const W = 1000; const H = 580;
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  stripes(ctx, W, H);
  topBar(ctx, W);
  await drawLogo(ctx, d.logo, W - 118, 26, 84, 92);

  const ring = d.onDuty ? C.green : C.line;
  drawAvatar(ctx, d.avatar, d.name, 120, 120, 150, ring);

  ctx.fillStyle = C.text; ctx.font = '30pt PoppinsBold';
  ctx.fillText(fitText(ctx, clean(d.name), 560), 222, 98);
  ctx.fillStyle = C.gold; ctx.font = '15pt PoppinsBold';
  const org = clean(d.org, '');
  ctx.fillText(fitText(ctx, clean(`${(d.rank || 'Polis').toUpperCase()}${org ? `  ·  ${org}` : ''}`, ''), 600), 224, 132);

  // status
  const status = d.onDuty ? `I TJÄNST${d.unit ? `  ·  ${clean(d.unit, '').toUpperCase()}` : ''}  ·  ${fmtH(d.shiftMs)}` : 'INTE I TJÄNST';
  ctx.font = '13pt PoppinsBold';
  const sw = textW(ctx, status) + 44;
  ctx.fillStyle = d.onDuty ? '#173A27' : C.panel;
  rrect(ctx, 222, 150, sw, 38, 19);
  ctx.fillStyle = d.onDuty ? C.green : C.muted;
  circle(ctx, 242, 169, 6);
  ctx.fillText(status, 256, 175);
  if (d.warnings) {
    const wt = `VARNINGAR ${d.warnings}/${d.warnLimit || 3}`;
    const ww = textW(ctx, wt) + 28;
    ctx.fillStyle = '#3A1A1A'; rrect(ctx, 222 + sw + 12, 150, ww, 38, 19);
    ctx.fillStyle = C.red; ctx.fillText(wt, 222 + sw + 26, 175);
  }

  // veckomål
  const y0 = 232;
  ctx.fillStyle = C.muted; ctx.font = '13pt PoppinsBold';
  ctx.fillText(d.weekLabel || 'DENNA VECKA', 60, y0);
  ctx.fillStyle = C.text; ctx.font = '17pt PoppinsBold';
  const goalTxt = d.goalMs ? `${fmtH(d.weekMs)}  /  ${fmtH(d.goalMs)}` : fmtH(d.weekMs);
  ctx.fillText(goalTxt, W - 60 - textW(ctx, goalTxt), y0 + 2);
  ctx.fillStyle = C.panel; rrect(ctx, 60, y0 + 16, W - 120, 30, 15);
  const frac = d.goalMs ? Math.min(1, d.weekMs / d.goalMs) : Math.min(1, d.weekMs / (Math.max(...(d.weeks || []).map((x) => x.ms), d.weekMs, 1)));
  if (frac > 0) {
    ctx.fillStyle = d.goalMs && d.weekMs >= d.goalMs ? C.green : C.ice;
    rrect(ctx, 60, y0 + 16, Math.max(30, (W - 120) * frac), 30, 15);
  }
  if (d.goalMs) {
    const pct = `${Math.floor(Math.min(1, d.weekMs / d.goalMs) * 100)} %`;
    ctx.fillStyle = C.text; ctx.font = '12pt PoppinsBold';
    ctx.fillText(pct, 74, y0 + 38);
  }

  // rutor
  const tiles = [
    ['FÖRRA VECKAN', fmtH(d.lastWeekMs)],
    ...(d.monthMs == null ? [] : [['DENNA MÅNAD', fmtH(d.monthMs)]]),
    ['TOTALT', fmtH(d.totalMs)],
    ['PASS', String(d.passes ?? 0)],
    ['PLACERING', d.place ? `#${d.place} av ${d.placeOf}` : '–'],
    ['SVIT', d.streak ? `${d.streak} ${d.streak === 1 ? 'vecka' : 'veckor'}` : '–'],
  ];
  const tw = (W - 120 - (tiles.length - 1) * 14) / tiles.length;
  tiles.forEach(([label, value], i) => {
    const x = 60 + i * (tw + 14);
    ctx.fillStyle = C.panel; rrect(ctx, x, 300, tw, 88, 14);
    ctx.fillStyle = C.muted; ctx.font = '11pt PoppinsBold'; ctx.fillText(label, x + 16, 330);
    ctx.fillStyle = C.text; ctx.font = '17pt PoppinsBold'; ctx.fillText(fitText(ctx, value, tw - 28), x + 16, 368);
  });

  // senaste 8 veckorna
  const weeks = d.weeks || [];
  ctx.fillStyle = C.muted; ctx.font = '11pt PoppinsBold';
  ctx.fillText('SENASTE 8 VECKORNA', 60, 424);
  const top = 440; const bottom = 540; const left = 60; const right = W - 60;
  const max = Math.max(d.goalMs || 0, ...weeks.map((x) => x.ms), 1);
  const slot = (right - left) / Math.max(1, weeks.length);
  weeks.forEach((wk, i) => {
    const h = Math.round(((bottom - top) * wk.ms) / max);
    const x = left + i * slot + slot * 0.18;
    const bw = slot * 0.64;
    ctx.fillStyle = C.panel; rrect(ctx, x, top, bw, bottom - top, 8);
    if (h > 0) { ctx.fillStyle = wk.current ? C.gold : C.ice; rrect(ctx, x, bottom - h, bw, h, 8); }
    ctx.fillStyle = wk.current ? C.gold : C.muted; ctx.font = '11pt PoppinsMedium';
    ctx.fillText(wk.label, x + bw / 2 - textW(ctx, wk.label) / 2, bottom + 24);
  });
  if (d.goalMs) {
    const gy = Math.round(bottom - ((bottom - top) * d.goalMs) / max);
    ctx.fillStyle = C.gold;
    for (let x = left; x < right; x += 14) ctx.fillRect(x, gy - 1, 8, 3);
  }
  return toBuffer(img);
}

// ---------- Topplista ----------
/** rows: [{ name, avatar, ms, passes, live }], title, subtitle */
async function leaderboardCard(rows, {
  title, subtitle, you, logo: logoOverride,
} = {}) {
  loadFonts();
  const W = 1000;
  const rowH = 74;
  const H = 150 + Math.max(1, rows.length) * rowH + (you ? 70 : 0) + 30;
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  stripes(ctx, W, H);
  topBar(ctx, W);
  await drawLogo(ctx, logoOverride, W - 104, 24, 70, 77);
  ctx.fillStyle = C.text; ctx.font = '30pt PoppinsBold'; ctx.fillText(clean(title, 'Topplista'), 50, 74);
  if (subtitle) { ctx.fillStyle = C.muted; ctx.font = '14pt PoppinsMedium'; ctx.fillText(clean(subtitle, ''), 52, 108); }

  if (!rows.length) {
    ctx.fillStyle = C.muted; ctx.font = '18pt PoppinsMedium';
    ctx.fillText('Ingen har stämplat in under perioden ännu.', 50, 190);
    return toBuffer(img);
  }
  const max = Math.max(...rows.map((r) => r.ms), 1);
  const medal = [C.gold, C.silver, C.bronze];
  rows.forEach((r, i) => {
    const y = 140 + i * rowH;
    if (i % 2 === 0) { ctx.fillStyle = C.panel; rrect(ctx, 36, y, W - 72, rowH - 8, 14); }
    const cy = y + (rowH - 8) / 2;
    ctx.fillStyle = medal[i] || C.panel2; circle(ctx, 78, cy, 20);
    ctx.fillStyle = i < 3 ? C.bg : C.text; ctx.font = '14pt PoppinsBold';
    const n = String(i + 1); ctx.fillText(n, 78 - textW(ctx, n) / 2, cy + 7);
    drawAvatar(ctx, r.avatar, r.name, 140, cy, 48, r.live ? C.green : null);
    ctx.fillStyle = C.text; ctx.font = '17pt PoppinsBold';
    ctx.fillText(fitText(ctx, clean(r.name), 420), 180, cy - 2);
    ctx.fillStyle = C.panel2; rrect(ctx, 180, cy + 10, 420, 8, 4);
    ctx.fillStyle = i === 0 ? C.gold : C.ice; rrect(ctx, 180, cy + 10, Math.max(8, (420 * r.ms) / max), 8, 4);
    const t = fmtH(r.ms);
    ctx.fillStyle = C.text; ctx.font = '19pt PoppinsBold'; ctx.fillText(t, W - 70 - textW(ctx, t), cy + 4);
    const p = `${r.passes} pass${r.live ? '  ·  i tjänst' : ''}`;
    ctx.fillStyle = r.live ? C.green : C.muted; ctx.font = '11pt PoppinsMedium'; ctx.fillText(p, W - 70 - textW(ctx, p), cy + 26);
  });
  if (you) {
    const y = 150 + rows.length * rowH;
    ctx.fillStyle = C.panel2; rrect(ctx, 36, y, W - 72, 56, 14);
    ctx.fillStyle = C.ice; ctx.font = '15pt PoppinsBold';
    ctx.fillText(clean(`Du: #${you.place} · ${fmtH(you.ms)}`, ''), 60, y + 36);
  }
  return toBuffer(img);
}

// ---------- Välkomstbild ----------
async function welcomeCard({
  name, avatar, server, count, logo: logoOverride,
}) {
  loadFonts();
  const W = 1100; const H = 380;
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  stripes(ctx, W, H);
  ctx.fillStyle = '#132638';
  ctx.beginPath(); ctx.moveTo(0, 0); ctx.lineTo(170, 0); ctx.lineTo(0, 240); ctx.closePath(); ctx.fill();
  topBar(ctx, W);
  await drawLogo(ctx, logoOverride, W - 210, 96, 170, 187);
  drawAvatar(ctx, avatar, name, 200, 192, 210, C.ice);
  ctx.fillStyle = C.ice; ctx.font = '18pt PoppinsBold'; ctx.fillText('V Ä L K O M M E N', 350, 132);
  ctx.fillStyle = C.text; ctx.font = '42pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(name), 520), 348, 202);
  ctx.fillStyle = C.gold; ctx.font = '18pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(`till ${server}`, ''), 520), 350, 244);
  ctx.fillStyle = C.muted; ctx.font = '15pt PoppinsMedium'; ctx.fillText(`Medlem #${count}`, 350, 282);
  return toBuffer(img);
}

// ---------- Tjänstepanel (live) ----------
/**
 * d: { title, subtitle, onDuty: [{ name, avatar, ms, since, unit }], teamMs, goalMs, passes,
 *      top: [{ name, avatar, ms, live }] }
 */
async function dutyPanelCard(d) {
  loadFonts();
  const W = 1000;
  const list = d.onDuty || [];
  const shown = list.slice(0, 12);
  const rows = Math.max(1, Math.ceil(shown.length / 2));
  const tileH = 84; const gap = 14;
  const gridTop = 150;
  const gridBottom = gridTop + rows * (tileH + gap) + (list.length > shown.length ? 30 : 0);
  const H = gridBottom + 200;
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  stripes(ctx, W, H);
  topBar(ctx, W);
  await drawLogo(ctx, d.logo, W - 108, 22, 72, 80);
  ctx.fillStyle = C.text; ctx.font = '28pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(d.title, 'Tjänstepanel'), 800), 44, 68);
  ctx.fillStyle = C.muted; ctx.font = '13pt PoppinsMedium'; ctx.fillText(fitText(ctx, clean(d.subtitle, ''), 800), 46, 100);

  // I tjänst nu
  ctx.fillStyle = list.length ? C.green : C.muted; circle(ctx, 52, 132, 7);
  ctx.fillStyle = C.text; ctx.font = '13pt PoppinsBold';
  ctx.fillText(`I TJÄNST NU  ·  ${list.length}`, 68, 138);
  if (!list.length) {
    ctx.fillStyle = C.panel; rrect(ctx, 44, gridTop, W - 88, tileH, 16);
    ctx.fillStyle = C.muted; ctx.font = '15pt PoppinsMedium';
    const tx = 'Ingen är i tjänst just nu – tryck Gå i tjänst när passet börjar.';
    ctx.fillText(fitText(ctx, tx, W - 140), 70, gridTop + 52);
  }
  const tw = (W - 88 - gap) / 2;
  shown.forEach((p, i) => {
    const x = 44 + (i % 2) * (tw + gap);
    const y = gridTop + Math.floor(i / 2) * (tileH + gap);
    ctx.fillStyle = C.panel; rrect(ctx, x, y, tw, tileH, 16);
    drawAvatar(ctx, p.avatar, p.name, x + 46, y + tileH / 2, 56, C.green);
    ctx.fillStyle = C.text; ctx.font = '15pt PoppinsBold';
    ctx.fillText(fitText(ctx, clean(p.name), tw - 210), x + 88, y + 36);
    ctx.font = '12pt PoppinsMedium';
    let sx = x + 88;
    if (p.unit) {
      const u = fitText(ctx, clean(p.unit, '').toUpperCase(), 130);
      ctx.fillStyle = C.ice; ctx.font = '11pt PoppinsBold'; ctx.fillText(u, sx, y + 62);
      sx += textW(ctx, u) + 10;
      ctx.font = '12pt PoppinsMedium';
    }
    ctx.fillStyle = C.muted;
    ctx.fillText(`sedan ${p.since}`, sx, y + 62);
    const tt = fmtH(p.ms);
    ctx.fillStyle = C.green; ctx.font = '16pt PoppinsBold';
    ctx.fillText(tt, x + tw - 20 - textW(ctx, tt), y + 50);
  });
  if (list.length > shown.length) {
    ctx.fillStyle = C.muted; ctx.font = '13pt PoppinsBold';
    ctx.fillText(`+ ${list.length - shown.length} till i tjänst`, 48, gridBottom - 8);
  }

  // Veckan
  let y = gridBottom + 14;
  ctx.fillStyle = C.muted; ctx.font = '12pt PoppinsBold'; ctx.fillText(clean(d.weekLabel || 'DENNA VECKA', ''), 44, y + 4);
  // Utan lagmål jämförs veckan med förra veckan
  const vs = !d.goalMs && d.prevMs > 0;
  const wt = d.goalMs ? `${fmtH(d.teamMs)}  /  ${fmtH(d.goalMs)}`
    : `${fmtH(d.teamMs)}  ·  ${d.passes || 0} pass${vs ? `  ·  förra veckan ${fmtH(d.prevMs)}` : ''}`;
  ctx.fillStyle = C.text; ctx.font = '14pt PoppinsBold'; ctx.fillText(wt, W - 44 - textW(ctx, wt), y + 4);
  ctx.fillStyle = C.panel; rrect(ctx, 44, y + 16, W - 88, 22, 11);
  let frac = d.teamMs > 0 ? 1 : 0;
  if (d.goalMs) frac = Math.min(1, d.teamMs / d.goalMs);
  else if (vs) frac = Math.min(1, d.teamMs / d.prevMs);
  if (frac > 0) { ctx.fillStyle = (d.goalMs || vs) && frac >= 1 ? C.green : C.ice; rrect(ctx, 44, y + 16, Math.max(22, (W - 88) * frac), 22, 11); }

  // Veckans topp 3
  y += 62;
  ctx.fillStyle = C.muted; ctx.font = '12pt PoppinsBold'; ctx.fillText('VECKANS TOPP 3', 44, y + 4);
  const top = (d.top || []).slice(0, 3);
  const cw = (W - 88 - 2 * gap) / 3;
  const medal = [C.gold, C.silver, C.bronze];
  if (!top.length) {
    ctx.fillStyle = C.panel; rrect(ctx, 44, y + 18, W - 88, 84, 16);
    ctx.fillStyle = C.muted; ctx.font = '14pt PoppinsMedium'; ctx.fillText('Ingen tid ännu den här veckan.', 70, y + 68);
  }
  top.forEach((r, i) => {
    const x = 44 + i * (cw + gap);
    ctx.fillStyle = C.panel; rrect(ctx, x, y + 18, cw, 84, 16);
    ctx.fillStyle = medal[i]; circle(ctx, x + 24, y + 60, 12);
    ctx.fillStyle = C.bg; ctx.font = '10pt PoppinsBold'; const n = String(i + 1); ctx.fillText(n, x + 24 - textW(ctx, n) / 2, y + 65);
    drawAvatar(ctx, r.avatar, r.name, x + 70, y + 60, 46, r.live ? C.green : null);
    ctx.fillStyle = C.text; ctx.font = '13pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(r.name), cw - 112), x + 102, y + 54);
    ctx.fillStyle = i === 0 ? C.gold : C.ice; ctx.font = '13pt PoppinsBold'; ctx.fillText(fmtH(r.ms), x + 102, y + 80);
  });
  return toBuffer(img);
}

// ---------- Statistik (hela polisen) ----------
/**
 * d: { title, subtitle, weeks: [{ label, ms, current }], tiles: [[label, value]], records: [{ label, name, value }],
 *      weekdays: [{ label, ms }] }
 */
async function statsCard(d) {
  loadFonts();
  const W = 1000; const H = 820;
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  stripes(ctx, W, H);
  topBar(ctx, W);
  await drawLogo(ctx, d.logo, W - 108, 22, 72, 80);
  ctx.fillStyle = C.text; ctx.font = '28pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(d.title, 'Statistik'), 800), 44, 68);
  ctx.fillStyle = C.muted; ctx.font = '13pt PoppinsMedium'; ctx.fillText(fitText(ctx, clean(d.subtitle, ''), 800), 46, 100);

  // rutor
  const tiles = (d.tiles || []).slice(0, 4);
  const tw = (W - 88 - 3 * 14) / 4;
  tiles.forEach(([label, value], i) => {
    const x = 44 + i * (tw + 14);
    ctx.fillStyle = C.panel; rrect(ctx, x, 126, tw, 88, 14);
    ctx.fillStyle = C.muted; ctx.font = '11pt PoppinsBold'; ctx.fillText(clean(label, ''), x + 16, 156);
    ctx.fillStyle = C.text; ctx.font = '19pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(value, '–'), tw - 28), x + 16, 196);
  });

  // 8 veckor
  ctx.fillStyle = C.muted; ctx.font = '12pt PoppinsBold'; ctx.fillText('HELA POLISEN · SENASTE 8 VECKORNA', 44, 250);
  const weeks = d.weeks || [];
  const top = 266; const bottom = 470; const left = 44; const right = W - 44;
  const max = Math.max(...weeks.map((x) => x.ms), 1);
  const slot = (right - left) / Math.max(1, weeks.length);
  weeks.forEach((wk, i) => {
    const h = Math.round(((bottom - top) * wk.ms) / max);
    const x = left + i * slot + slot * 0.18; const bw = slot * 0.64;
    ctx.fillStyle = C.panel; rrect(ctx, x, top, bw, bottom - top, 8);
    if (h > 0) { ctx.fillStyle = wk.current ? C.gold : C.ice; rrect(ctx, x, bottom - h, bw, h, 8); }
    if (wk.ms > 0) {
      const v = `${Math.round(wk.ms / 3600000)} h`;
      ctx.font = '11pt PoppinsBold'; ctx.fillStyle = h > 26 ? C.bg : C.text;
      ctx.fillText(v, x + bw / 2 - textW(ctx, v) / 2, h > 26 ? bottom - h + 18 : bottom - h - 6);
    }
    ctx.fillStyle = wk.current ? C.gold : C.muted; ctx.font = '11pt PoppinsMedium';
    ctx.fillText(wk.label, x + bw / 2 - textW(ctx, wk.label) / 2, bottom + 22);
  });

  // Rekord
  const ry = 524;
  const rw = (W - 88 - 14) / 2;
  ctx.fillStyle = C.panel; rrect(ctx, 44, ry, rw, 270, 16);
  ctx.fillStyle = C.gold; ctx.font = '12pt PoppinsBold'; ctx.fillText('REKORD', 64, ry + 32);
  if (!(d.records || []).length) {
    ctx.fillStyle = C.muted; ctx.font = '14pt PoppinsMedium'; ctx.fillText('Inga rekord ännu – de kommer efter första passet.', 64, ry + 90);
  }
  (d.records || []).slice(0, 4).forEach((r, i) => {
    const y = ry + 70 + i * 52;
    ctx.fillStyle = C.muted; ctx.font = '11pt PoppinsBold'; ctx.fillText(clean(r.label, ''), 64, y);
    ctx.fillStyle = C.text; ctx.font = '14pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(r.name, '–'), rw - 190), 64, y + 24);
    ctx.fillStyle = C.gold; ctx.font = '14pt PoppinsBold'; const v = clean(r.value, ''); ctx.fillText(v, 44 + rw - 20 - textW(ctx, v), y + 24);
  });

  // Veckodagar
  const wx = 44 + rw + 14;
  ctx.fillStyle = C.panel; rrect(ctx, wx, ry, rw, 270, 16);
  ctx.fillStyle = C.muted; ctx.font = '12pt PoppinsBold'; ctx.fillText('MEST AKTIVA DAGAR (8 VECKOR)', wx + 20, ry + 32);
  const days = d.weekdays || [];
  const dmax = Math.max(...days.map((x) => x.ms), 1);
  const best = days.reduce((b, x, i) => (x.ms > (days[b]?.ms ?? -1) ? i : b), 0);
  const dslot = (rw - 40) / Math.max(1, days.length);
  const dTop = ry + 56; const dBottom = ry + 232;
  days.forEach((x, i) => {
    const h = Math.round(((dBottom - dTop) * x.ms) / dmax);
    const bx = wx + 20 + i * dslot + dslot * 0.2; const bw = dslot * 0.6;
    ctx.fillStyle = C.panel2; rrect(ctx, bx, dTop, bw, dBottom - dTop, 6);
    if (h > 0) { ctx.fillStyle = i === best && x.ms > 0 ? C.gold : C.ice; rrect(ctx, bx, dBottom - h, bw, h, 6); }
    ctx.fillStyle = i === best && x.ms > 0 ? C.gold : C.muted; ctx.font = '10pt PoppinsMedium';
    ctx.fillText(x.label, bx + bw / 2 - textW(ctx, x.label) / 2, dBottom + 22);
  });
  return toBuffer(img);
}

// ---------- Inaktivitetskalender ----------
// d = { title, subtitle, from: 'ÅÅÅÅ-MM-DD' (måndag), days: 28, today, rows: [{ name, avatar, spans: [{ from, to, status }] }] }
const WD = ['M', 'T', 'O', 'T', 'F', 'L', 'S'];
const SHORT_MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
const dayIndex = (from, day) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);

async function calendarCard(d) {
  loadFonts();
  const W = 1000;
  const days = d.days || 28;
  const all = d.rows || [];
  const rows = all.slice(0, 14);
  const rowH = 48;
  const gridTop = 214;
  const gridBottom = gridTop + Math.max(1, rows.length) * rowH + (all.length > rows.length ? 34 : 0);
  const H = gridBottom + 76;
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  stripes(ctx, W, H);
  topBar(ctx, W);
  await drawLogo(ctx, d.logo, W - 108, 22, 72, 80);
  ctx.fillStyle = C.text; ctx.font = '28pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(d.title, 'Inaktivitet'), 800), 44, 68);
  ctx.fillStyle = C.muted; ctx.font = '13pt PoppinsMedium'; ctx.fillText(fitText(ctx, clean(d.subtitle, ''), 800), 46, 100);

  const nameW = 230;
  const gx = 44 + nameW;
  const gw = W - 44 - gx;
  const col = gw / days;
  const date = (i) => {
    const t0 = new Date(Date.parse(`${d.from}T00:00:00Z`) + i * 86400000);
    return { d: t0.getUTCDate(), m: t0.getUTCMonth(), wd: (t0.getUTCDay() + 6) % 7 };
  };
  const todayI = d.today ? dayIndex(d.from, d.today) : -1;

  // bakgrund för rutnätet
  ctx.fillStyle = C.panel; rrect(ctx, 44, 130, W - 88, gridBottom - 130 + 10, 16);
  for (let i = 0; i < days; i++) {
    const x = gx + i * col;
    const dt = date(i);
    if (dt.wd >= 5) { ctx.fillStyle = C.panel2; ctx.fillRect(x, 180, col, gridBottom - 180); }
    if (i === todayI) { ctx.fillStyle = '#1F4A6E'; ctx.fillRect(x, 140, col, gridBottom - 140); }
    if (dt.d === 1 || i === 0) {
      ctx.fillStyle = C.ice; ctx.font = '11pt PoppinsBold';
      ctx.fillText(SHORT_MONTHS[dt.m].toUpperCase(), x + 3, 160);
    }
    ctx.fillStyle = i === todayI ? C.text : C.muted;
    ctx.font = `${i === todayI ? '11pt PoppinsBold' : '10pt PoppinsMedium'}`;
    const dn = String(dt.d);
    ctx.fillText(dn, x + (col - textW(ctx, dn)) / 2, 186);
    ctx.font = '9pt PoppinsMedium'; ctx.fillStyle = dt.wd >= 5 ? C.ice : C.muted;
    ctx.fillText(WD[dt.wd], x + (col - textW(ctx, WD[dt.wd])) / 2, 204);
    if (dt.wd === 0 && i > 0) { ctx.fillStyle = C.line; ctx.fillRect(x, 168, 1, gridBottom - 168); }
  }
  ctx.fillStyle = C.muted; ctx.font = '11pt PoppinsBold'; ctx.fillText('MEDLEM', 64, 196);

  if (!rows.length) {
    ctx.fillStyle = C.muted; ctx.font = '14pt PoppinsMedium';
    ctx.fillText(fitText(ctx, 'Ingen är borta de här veckorna.', W - 160), 64, gridTop + 32);
  }
  rows.forEach((r, ri) => {
    const y = gridTop + ri * rowH;
    if (ri > 0) { ctx.fillStyle = C.line; ctx.fillRect(56, y, W - 112, 1); }
    drawAvatar(ctx, r.avatar, r.name, 80, y + rowH / 2, 32, null);
    ctx.fillStyle = C.text; ctx.font = '12pt PoppinsBold';
    ctx.fillText(fitText(ctx, clean(r.name), nameW - 76), 104, y + rowH / 2 + 6);
    for (const sp of r.spans || []) {
      const a = Math.max(0, dayIndex(d.from, sp.from));
      const b = Math.min(days - 1, dayIndex(d.from, sp.to));
      if (b < 0 || a > days - 1 || b < a) continue;
      const x = gx + a * col + 2;
      const w = (b - a + 1) * col - 4;
      if (sp.status === 'pending') {
        ctx.fillStyle = C.gold; rrect(ctx, x, y + 12, w, rowH - 24, 8);
        ctx.fillStyle = C.panel; rrect(ctx, x + 2, y + 14, w - 4, rowH - 28, 6);
        ctx.fillStyle = C.gold;
      } else {
        ctx.fillStyle = sp.status === 'ended' ? C.silver : C.ice; rrect(ctx, x, y + 12, w, rowH - 24, 8);
        ctx.fillStyle = C.bg;
      }
      // datumen i stapeln om den är bred nog
      const lab = `${Number(sp.from.slice(8))}/${Number(sp.from.slice(5, 7))} – ${Number(sp.to.slice(8))}/${Number(sp.to.slice(5, 7))}`;
      ctx.font = '10pt PoppinsBold';
      if (textW(ctx, lab) + 14 < w) ctx.fillText(lab, x + 8, y + rowH / 2 + 4);
    }
  });
  if (all.length > rows.length) {
    ctx.fillStyle = C.muted; ctx.font = '12pt PoppinsBold';
    ctx.fillText(`+ ${all.length - rows.length} till`, 64, gridBottom - 10);
  }
  // förklaring
  const ly = H - 34;
  const legend = [[C.ice, 'Godkänd'], [C.silver, 'Avslutad'], [C.gold, 'Väntar på svar']].filter(([, l]) => l !== 'Väntar på svar' || d.showPending);
  let lx = 44;
  ctx.font = '11pt PoppinsMedium';
  for (const [c, l] of legend) {
    ctx.fillStyle = c; rrect(ctx, lx, ly - 12, 18, 14, 4);
    ctx.fillStyle = C.muted; ctx.fillText(l, lx + 26, ly);
    lx += 26 + textW(ctx, l) + 28;
  }
  if (todayI >= 0) {
    ctx.fillStyle = '#1F4A6E'; rrect(ctx, lx, ly - 12, 18, 14, 4);
    ctx.fillStyle = C.muted; ctx.fillText('Idag', lx + 26, ly);
  }
  return toBuffer(img);
}

// ---------- Veckorapport ----------
/**
 * d: { title, subtitle, teamMs, prevMs, goalMs, active, avgMs, mvp: {name, avatar, ms, passes} | null,
 *      top: [{ name, avatar, ms, passes, live }], days: [{ label, ms, today }], done, members }
 */
async function reportCard(d) {
  loadFonts();
  const W = 1000; const H = 800;
  const img = PImage.make(W, H);
  const ctx = img.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H);
  stripes(ctx, W, H);
  topBar(ctx, W);
  await drawLogo(ctx, d.logo, W - 112, 24, 76, 84);
  ctx.fillStyle = C.text; ctx.font = '30pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(d.title, 'Veckorapport'), 800), 44, 72);
  ctx.fillStyle = C.muted; ctx.font = '14pt PoppinsMedium'; ctx.fillText(fitText(ctx, clean(d.subtitle, ''), 800), 46, 106);

  // rutor
  const change = d.prevMs > 0 ? Math.max(-100, Math.min(999, Math.round(((d.teamMs - d.prevMs) / d.prevMs) * 100))) : null;
  const tiles = [
    ['HELA POLISEN', fmtH(d.teamMs), C.text],
    [d.changeLabel || 'MOT FÖRRA VECKAN', change === null ? '–' : `${change >= 0 ? '+' : ''}${change} %`, change === null ? C.text : (change >= 0 ? C.green : C.red)],
    ['AKTIVA POLISER', String(d.active ?? 0), C.text],
    ['SNITT PER POLIS', d.active ? fmtH(d.avgMs) : '–', C.text],
  ];
  const tw = (W - 88 - 3 * 14) / 4;
  tiles.forEach(([label, value, color], i) => {
    const x = 44 + i * (tw + 14);
    ctx.fillStyle = C.panel; rrect(ctx, x, 134, tw, 92, 14);
    ctx.fillStyle = C.muted; ctx.font = '11pt PoppinsBold'; ctx.fillText(label, x + 16, 164);
    ctx.fillStyle = color; ctx.font = '20pt PoppinsBold'; ctx.fillText(fitText(ctx, value, tw - 28), x + 16, 206);
  });

  // lagmål / personligt mål
  let y = 252;
  if (d.goalMs) {
    const frac = Math.min(1, d.teamMs / d.goalMs);
    ctx.fillStyle = C.muted; ctx.font = '12pt PoppinsBold'; ctx.fillText('LAGMÅL', 44, y + 4);
    const gt = `${fmtH(d.teamMs)}  /  ${fmtH(d.goalMs)}`;
    ctx.fillStyle = C.text; ctx.font = '14pt PoppinsBold'; ctx.fillText(gt, W - 44 - textW(ctx, gt), y + 4);
    ctx.fillStyle = C.panel; rrect(ctx, 44, y + 16, W - 88, 24, 12);
    if (frac > 0) { ctx.fillStyle = frac >= 1 ? C.green : C.ice; rrect(ctx, 44, y + 16, Math.max(24, (W - 88) * frac), 24, 12); }
    y += 62;
  } else if (d.members) {
    const frac = d.members ? d.done / d.members : 0;
    ctx.fillStyle = C.muted; ctx.font = '12pt PoppinsBold'; ctx.fillText('KLARADE VECKOMÅLET', 44, y + 4);
    const gt = `${d.done} av ${d.members}`;
    ctx.fillStyle = C.text; ctx.font = '14pt PoppinsBold'; ctx.fillText(gt, W - 44 - textW(ctx, gt), y + 4);
    ctx.fillStyle = C.panel; rrect(ctx, 44, y + 16, W - 88, 24, 12);
    if (frac > 0) { ctx.fillStyle = frac >= 1 ? C.green : C.ice; rrect(ctx, 44, y + 16, Math.max(24, (W - 88) * frac), 24, 12); }
    y += 62;
  }

  // veckans polis
  const top = y + 4;
  ctx.fillStyle = C.panel; rrect(ctx, 44, top, 330, 250, 18);
  ctx.fillStyle = C.gold; ctx.font = '12pt PoppinsBold'; ctx.fillText(d.mvpLabel || 'VECKANS POLIS', 64, top + 34);
  if (d.mvp) {
    drawAvatar(ctx, d.mvp.avatar, d.mvp.name, 209, top + 110, 104, C.gold);
    ctx.fillStyle = C.text; ctx.font = '18pt PoppinsBold';
    const nm = fitText(ctx, clean(d.mvp.name), 290);
    ctx.fillText(nm, 209 - textW(ctx, nm) / 2, top + 196);
    ctx.fillStyle = C.gold; ctx.font = '15pt PoppinsBold';
    const hm = d.mvp.passes == null ? fmtH(d.mvp.ms) : `${fmtH(d.mvp.ms)}  ·  ${d.mvp.passes} pass`;
    ctx.fillText(hm, 209 - textW(ctx, hm) / 2, top + 228);
  } else {
    ctx.fillStyle = C.muted; ctx.font = '14pt PoppinsMedium'; ctx.fillText('Ingen tid ännu', 136, top + 140);
  }

  // topp 5
  const lx = 396; const lw = W - 44 - lx;
  ctx.fillStyle = C.panel; rrect(ctx, lx, top, lw, 250, 18);
  ctx.fillStyle = C.muted; ctx.font = '12pt PoppinsBold'; ctx.fillText('TOPP 5', lx + 20, top + 34);
  const max = Math.max(...(d.top || []).map((r) => r.ms), 1);
  const medal = [C.gold, C.silver, C.bronze];
  (d.top || []).slice(0, 5).forEach((r, i) => {
    const cy = top + 66 + i * 40;
    ctx.fillStyle = medal[i] || C.panel2; circle(ctx, lx + 30, cy, 12);
    ctx.fillStyle = i < 3 ? C.bg : C.text; ctx.font = '10pt PoppinsBold';
    const n = String(i + 1); ctx.fillText(n, lx + 30 - textW(ctx, n) / 2, cy + 5);
    drawAvatar(ctx, r.avatar, r.name, lx + 66, cy, 30, r.live ? C.green : null);
    ctx.fillStyle = C.text; ctx.font = '12pt PoppinsBold'; ctx.fillText(fitText(ctx, clean(r.name), 200), lx + 90, cy - 1);
    ctx.fillStyle = C.panel2; rrect(ctx, lx + 90, cy + 7, 250, 6, 3);
    ctx.fillStyle = i === 0 ? C.gold : C.ice; rrect(ctx, lx + 90, cy + 7, Math.max(6, (250 * r.ms) / max), 6, 3);
    const hm = fmtH(r.ms);
    ctx.fillStyle = C.text; ctx.font = '13pt PoppinsBold'; ctx.fillText(hm, lx + lw - 20 - textW(ctx, hm), cy + 6);
  });
  if (!(d.top || []).length) { ctx.fillStyle = C.muted; ctx.font = '14pt PoppinsMedium'; ctx.fillText('Ingen har stämplat in ännu.', lx + 20, top + 120); }

  // timmar per dag
  const dy = top + 276;
  ctx.fillStyle = C.muted; ctx.font = '12pt PoppinsBold'; ctx.fillText(d.chartLabel || 'TIMMAR PER DAG', 44, dy);
  const days = d.days || [];
  const cTop = dy + 18; const cBottom = H - 46;
  const dmax = Math.max(...days.map((x) => x.ms), 1);
  const slot = (W - 88) / Math.max(1, days.length);
  days.forEach((x, i) => {
    const h = Math.round(((cBottom - cTop) * x.ms) / dmax);
    const bx = 44 + i * slot + slot * 0.2; const bw = slot * 0.6;
    ctx.fillStyle = C.panel; rrect(ctx, bx, cTop, bw, cBottom - cTop, 8);
    if (h > 0) { ctx.fillStyle = x.today ? C.gold : C.ice; rrect(ctx, bx, cBottom - h, bw, h, 8); }
    if (x.ms > 0 && slot >= 50) {
      const hrs = x.ms / 3600000;
      const v = hrs >= 10 ? `${Math.round(hrs)} h` : `${hrs.toFixed(1).replace('.', ',').replace(',0', '')} h`;
      ctx.font = '11pt PoppinsBold'; ctx.fillStyle = h > 26 ? C.bg : C.text;
      ctx.fillText(v, bx + bw / 2 - textW(ctx, v) / 2, h > 26 ? cBottom - h + 18 : cBottom - h - 6);
    }
    ctx.fillStyle = x.today ? C.gold : C.muted; ctx.font = '11pt PoppinsMedium';
    ctx.fillText(x.label, bx + bw / 2 - textW(ctx, x.label) / 2, cBottom + 22);
  });
  return toBuffer(img);
}

module.exports = {
  memberName, calendarCard, dutyPanelCard, statsCard, reportCard, dutyCard, leaderboardCard, welcomeCard, loadAvatar, avatarUrl, decodePng, fmtH, clean,
};
