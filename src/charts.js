// Stapeldiagram som PNG – ren JavaScript (pureimage), inga extra program behövs på hosten
const path = require('path');
const { PassThrough } = require('stream');
const PImage = require('pureimage');

const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
let fontsLoaded = false;
function loadFonts() {
  if (fontsLoaded) return;
  PImage.registerFont(path.join(FONT_DIR, 'Poppins-Bold.ttf'), 'PoppinsBold').loadSync();
  PImage.registerFont(path.join(FONT_DIR, 'Poppins-Medium.ttf'), 'PoppinsMedium').loadSync();
  fontsLoaded = true;
}

const C = {
  bg: '#0F1E2B', panel: '#152A3C', grid: '#22405A', text: '#E8F1F8', muted: '#8FA9BF',
  bar: '#5FB8F0', barHi: '#F2C14E', goal: '#F2C14E', live: '#2ECC71',
};

function toBuffer(img) {
  return new Promise((resolve, reject) => {
    const stream = new PassThrough();
    const chunks = [];
    stream.on('data', (c) => chunks.push(c));
    stream.on('end', () => resolve(Buffer.concat(chunks)));
    stream.on('error', reject);
    PImage.encodePNGToStream(img, stream).catch(reject);
  });
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
  ctx.fill();
}

function textW(ctx, s) {
  try { return ctx.measureText(s).width; } catch { return s.length * 9; }
}

// Axelns topp – alltid fyra jämna steg (1, 1,5, 2, 2,5, 3, 4, 5 … × 10ⁿ) så att linjerna får runda tal
function niceMax(v) {
  if (!(v > 0)) return 4;
  const raw = v / 4;
  if (raw <= 1) return raw <= 0.5 ? 2 : 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].map((m) => m * mag).find((s) => s >= raw - 1e-9);
  return step * 4;
}

const fmtH = (h) => (h >= 10 ? `${Math.round(h)}` : `${Math.round(h * 10) / 10}`.replace('.', ','));

/**
 * bars: [{ label, value (timmar), highlight? }]
 * opts: { title, subtitle, goal (timmar), unit }
 */
async function barChart(bars, { title = '', subtitle = '', goal = 0, width = 900, height = 420 } = {}) {
  loadFonts();
  const img = PImage.make(width, height);
  const ctx = img.getContext('2d');
  ctx.fillStyle = C.bg; ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#D9443B'; ctx.fillRect(0, 0, width / 2 - 3, 5);
  ctx.fillStyle = '#3B86E0'; ctx.fillRect(width / 2 + 3, 0, width / 2, 5);

  ctx.fillStyle = C.text; ctx.font = '26pt PoppinsBold';
  ctx.fillText(title, 32, 52);
  if (subtitle) { ctx.fillStyle = C.muted; ctx.font = '14pt PoppinsMedium'; ctx.fillText(subtitle, 32, 80); }

  const maxVal = niceMax(Math.max(goal * 1.1, ...bars.map((b) => (Number.isFinite(b.value) ? b.value : 0)), 1));
  // vänstermarginalen växer med de största siffrorna (t.ex. "16000 h") så att inget klipps
  ctx.font = '12pt PoppinsMedium';
  const left = Math.max(64, 20 + textW(ctx, `${fmtH(maxVal)} h`));
  const right = width - 28; const top = 112; const bottom = height - 54;
  const y = (v) => bottom - (v / maxVal) * (bottom - top);

  // rutnät
  ctx.font = '12pt PoppinsMedium';
  for (let i = 0; i <= 4; i++) {
    const v = (maxVal / 4) * i;
    const yy = Math.round(y(v));
    ctx.fillStyle = C.grid; ctx.fillRect(left, yy, right - left, 1);
    ctx.fillStyle = C.muted;
    const lbl = `${fmtH(v)} h`;
    ctx.fillText(lbl, left - 10 - textW(ctx, lbl), yy + 5);
  }

  const n = Math.max(1, bars.length);
  const slot = (right - left) / n;
  const bw = Math.min(64, slot * 0.62);
  bars.forEach((b, i) => {
    const cx = left + slot * i + slot / 2;
    const top0 = y(b.value);
    ctx.fillStyle = b.highlight ? C.barHi : (b.live ? C.live : C.bar);
    if (b.value > 0) roundRect(ctx, cx - bw / 2, top0, bw, bottom - top0, 8);
    ctx.fillStyle = C.text; ctx.font = '12pt PoppinsBold';
    if (b.value > 0) {
      const v = fmtH(b.value);
      ctx.fillText(v, cx - textW(ctx, v) / 2, top0 - 8);
    }
    ctx.fillStyle = b.highlight ? C.barHi : C.muted; ctx.font = '12pt PoppinsMedium';
    const lb = String(b.label);
    ctx.fillText(lb, cx - textW(ctx, lb) / 2, bottom + 26);
  });

  if (goal > 0) {
    const gy = Math.round(y(goal));
    ctx.fillStyle = C.goal;
    for (let x = left; x < right; x += 14) ctx.fillRect(x, gy - 1, 8, 3);
    ctx.font = '12pt PoppinsBold';
    const gl = `Mål ${fmtH(goal)} h`;
    // mörk bakgrund så att texten syns även ovanpå en stapel
    const gw = textW(ctx, gl);
    const gx = right - gw - 8;
    const gt = Math.max(top - 30, gy - 30);
    ctx.fillStyle = C.bg; roundRect(ctx, gx - 8, gt, gw + 16, 26, 8);
    ctx.fillStyle = C.goal; ctx.fillText(gl, gx, gt + 19);
  }
  return toBuffer(img);
}

module.exports = { barChart };
