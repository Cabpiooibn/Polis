// Snabb ritning av bilderna. pureimage används för att läsa typsnitt och bilder, men själva ritandet görs här:
// bokstäver, loggor och profilbilder sparas mellan bilderna i stället för att räknas om varje gång. Det gör en bild
// ungefär tio gånger snabbare, så att boten hinner svara alla även när många trycker samtidigt.
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const PImage = require('pureimage');

const deflate = promisify(zlib.deflate);
const FONT_DIR = path.join(__dirname, '..', 'assets', 'fonts');
const FILES = { PoppinsBold: 'Poppins-Bold.ttf', PoppinsMedium: 'Poppins-Medium.ttf' };

// ---------- färger ----------
const colors = new Map();
function rgb(style) {
  let c = colors.get(style);
  if (!c) {
    const n = parseInt(String(style).slice(1), 16);
    c = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    colors.set(style, c);
  }
  return c;
}

// ---------- typsnitt ----------
const fonts = {};
function font(name) {
  if (!fonts[name]) fonts[name] = PImage.registerFont(path.join(FONT_DIR, FILES[name]), name).loadSync().font;
  return fonts[name];
}

const layouts = new Map(); // "typsnitt|text" → { glyphs: [{ glyph, x }], width } i typsnittets egna mått
function layout(name, text) {
  const key = `${name}|${text}`;
  let l = layouts.get(key);
  if (!l) {
    const f = font(name);
    const glyphs = [];
    let x = 0;
    for (const glyph of f.stringToGlyphs(text, f.defaultRenderOptions)) { glyphs.push({ glyph, x }); x += glyph.advanceWidth; }
    l = { glyphs, width: x, em: f.unitsPerEm };
    if (layouts.size > 800) layouts.clear();
    layouts.set(key, l);
  }
  return l;
}

// En bokstav ritas en gång per storlek och läge (fjärdedels pixel) och sparas som en mask 0–255
const masks = new Map();
function mask(name, glyph, size, fx, fy) {
  const key = `${name}|${glyph.index}|${size}|${fx}|${fy}`;
  let m = masks.get(key);
  if (m !== undefined) return m;
  const { commands } = glyph.getPath(0, 0, size);
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  for (const c of commands) {
    for (const [px, py] of [[c.x, c.y], [c.x1, c.y1], [c.x2, c.y2]]) {
      if (px === undefined) continue;
      x0 = Math.min(x0, px); x1 = Math.max(x1, px); y0 = Math.min(y0, py); y1 = Math.max(y1, py);
    }
  }
  m = null; // mellanslag har ingen form
  if (x1 > x0 && y1 > y0) {
    const ox = Math.floor(x0) - 2; const oy = Math.floor(y0) - 2;
    const w = Math.ceil(x1) - ox + 3; const h = Math.ceil(y1) - oy + 3;
    const img = PImage.make(w, h);
    const ctx = img.getContext('2d');
    ctx.fillStyle = '#000000'; ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffffff';
    const dx = fx / 4 - ox; const dy = fy / 4 - oy;
    ctx.beginPath();
    for (const c of commands) {
      if (c.type === 'M') ctx.moveTo(c.x + dx, c.y + dy);
      else if (c.type === 'L') ctx.lineTo(c.x + dx, c.y + dy);
      else if (c.type === 'Q') ctx.quadraticCurveTo(c.x1 + dx, c.y1 + dy, c.x + dx, c.y + dy);
      else if (c.type === 'C') ctx.bezierCurveTo(c.x1 + dx, c.y1 + dy, c.x2 + dx, c.y2 + dy, c.x + dx, c.y + dy);
      else ctx.closePath();
    }
    ctx.fill();
    const a = new Uint8Array(w * h);
    for (let i = 0; i < a.length; i++) a[i] = img.data[i * 4];
    m = { ox, oy, w, h, a };
  }
  if (masks.size > 4000) masks.clear();
  masks.set(key, m);
  return m;
}

// ---------- duken ----------
// En bild behöver flera MB medan den ritas. Samma minne används om och om igen i stället för att tas på nytt varje gång.
const spare = [];
function take(bytes) {
  const i = spare.findIndex((b) => b.length >= bytes);
  return i >= 0 ? spare.splice(i, 1)[0] : new Uint8Array(Math.ceil(bytes / 1e6) * 1e6);
}
function give(buf) {
  if (spare.length < 2) spare.push(buf);
  clearTimeout(tidy);
  tidy = setTimeout(() => { spare.length = 0; }, 60000).unref(); // ingen har tittat på en bild på en minut: lämna tillbaka minnet
}
let tidy = null;

class Duk {
  constructor(width, height) {
    this.width = Math.floor(width);
    this.height = Math.floor(height);
    const bytes = this.width * this.height * 4;
    this.buf = take(bytes);
    this.data = this.buf.subarray(0, bytes).fill(255);
    this.px = new Uint32Array(this.buf.buffer, 0, this.width * this.height);
    this.fillStyle = '#000000';
    this.font = '12pt PoppinsMedium';
    this.path = [];
  }

  // en pixel med täckning 0–1
  dot(i, c, cov) {
    const { data } = this;
    data[i] += (c[0] - data[i]) * cov;
    data[i + 1] += (c[1] - data[i + 1]) * cov;
    data[i + 2] += (c[2] - data[i + 2]) * cov;
  }

  // hela pixlar på en rad, från x0 till (men inte med) x1
  span(y, x0, x1, c) {
    if (y < 0 || y >= this.height) return;
    const a = Math.max(0, x0); const b = Math.min(this.width, x1);
    if (b <= a) return;
    const row = y * this.width;
    const i = (row + a) * 4;
    [this.data[i], this.data[i + 1], this.data[i + 2]] = c;
    this.data[i + 3] = 255;
    this.px.fill(this.px[row + a], row + a, row + b);
  }

  fillRect(x, y, w, h) {
    const x0 = Math.round(x); const y0 = Math.round(y);
    const x1 = Math.max(x0 + 1, Math.round(x + w)); const y1 = Math.max(y0 + 1, Math.round(y + h));
    const c = rgb(this.fillStyle);
    for (let j = Math.max(0, y0); j < Math.min(this.height, y1); j++) this.span(j, x0, x1, c);
  }

  // ruta med runda hörn och mjuka kanter
  round(x, y, w, h, r) {
    if (!(w > 0) || !(h > 0)) return;
    const rr = Math.max(0, Math.min(r, w / 2, h / 2));
    const c = rgb(this.fillStyle);
    const xe = x + w; const ye = y + h;
    const y0 = Math.max(0, Math.floor(y)); const y1 = Math.min(this.height, Math.ceil(ye));
    const x0 = Math.max(0, Math.floor(x)); const x1 = Math.min(this.width, Math.ceil(xe));
    for (let j = y0; j < y1; j++) {
      const my = j + 0.5;
      const vy = Math.min(ye, j + 1) - Math.max(y, j); // hur mycket av raden som täcks
      const cy = my < y + rr ? y + rr : (my > ye - rr ? ye - rr : my); // närmaste hörncentrum
      const dy = my - cy;
      const corner = dy !== 0;
      const inL = Math.ceil(corner ? x + rr : x); const inR = Math.floor(corner ? xe - rr : xe);
      for (let i = x0; i < Math.min(x1, inL); i++) this.edge(i, j, x + rr, dy, rr, corner, Math.min(i + 1, xe) - Math.max(i, x), vy, c);
      if (inR > inL) {
        if (vy >= 1) this.span(j, inL, inR, c);
        else for (let i = Math.max(x0, inL); i < Math.min(x1, inR); i++) this.dot((j * this.width + i) * 4, c, vy);
      }
      for (let i = Math.max(x0, inL, inR); i < x1; i++) this.edge(i, j, xe - rr, dy, rr, corner, Math.min(i + 1, xe) - Math.max(i, x), vy, c);
    }
  }

  edge(i, j, cx, dy, rr, corner, vx, vy, c) {
    let cov = vx * vy;
    if (corner) cov = Math.min(1, Math.max(0, rr + 0.5 - Math.hypot(i + 0.5 - cx, dy)));
    if (cov > 0) this.dot((j * this.width + i) * 4, c, Math.min(1, cov));
  }

  circle(cx, cy, r) {
    const c = rgb(this.fillStyle);
    for (let j = Math.max(0, Math.floor(cy - r - 1)); j < Math.min(this.height, Math.ceil(cy + r + 1)); j++) {
      const dy = j + 0.5 - cy;
      const full = r - 0.75 > Math.abs(dy) ? Math.sqrt((r - 0.75) ** 2 - dy * dy) - 0.5 : -1; // säkert helt inne i cirkeln
      const a = Math.ceil(cx - full - 0.5); const b = Math.floor(cx + full - 0.5) + 1;
      if (full > 0 && b > a) this.span(j, a, b, c);
      for (let i = Math.max(0, Math.floor(cx - r - 1)); i < Math.min(this.width, Math.ceil(cx + r + 1)); i++) {
        if (full > 0 && i >= a && i < b) { i = b - 1; continue; }
        const cov = r + 0.5 - Math.hypot(i + 0.5 - cx, dy);
        if (cov > 0) this.dot((j * this.width + i) * 4, c, Math.min(1, cov));
      }
    }
  }

  // enkla fyrhörningar och trianglar (utan hål och inbuktningar)
  polygon(...p) {
    const c = rgb(this.fillStyle);
    const pts = [];
    for (let i = 0; i < p.length; i += 2) pts.push([p[i], p[i + 1]]);
    const ys = pts.map((q) => q[1]);
    const cov = new Float32Array(this.width + 2);
    const n = pts.length;
    const from = new Float64Array(4); const to = new Float64Array(4);
    for (let j = Math.max(0, Math.floor(Math.min(...ys))); j < Math.min(this.height, Math.ceil(Math.max(...ys))); j++) {
      cov.fill(0);
      let lo = this.width; let hi = 0;
      let inL = 0; let inR = this.width; // mellan dem är alla fyra delraderna helt täckta
      for (let q = 0; q < 4; q++) {
        const y = j + 0.125 + q * 0.25;
        let a = Infinity; let b = -Infinity;
        for (let k = 0; k < n; k++) {
          const p1 = pts[k]; const p2 = pts[k + 1 === n ? 0 : k + 1];
          if ((p1[1] <= y) === (p2[1] <= y)) continue;
          const x = p1[0] + ((y - p1[1]) / (p2[1] - p1[1])) * (p2[0] - p1[0]);
          if (x < a) a = x;
          if (x > b) b = x;
        }
        from[q] = Math.max(0, a); to[q] = Math.min(this.width, b);
        inL = Math.max(inL, Math.ceil(from[q])); inR = Math.min(inR, Math.floor(to[q]));
      }
      const solid = inR > inL;
      if (solid) this.span(j, inL, inR, c);
      for (let q = 0; q < 4; q++) {
        const a = from[q]; const b = to[q];
        if (!(b > a)) continue;
        const i0 = Math.floor(a); const i1 = Math.min(this.width - 1, Math.floor(b));
        lo = Math.min(lo, i0); hi = Math.max(hi, i1);
        for (let i = i0; i <= i1; i++) {
          if (solid && i === inL) { i = inR - 1; continue; }
          cov[i] += (Math.min(b, i + 1) - Math.max(a, i)) / 4;
        }
      }
      for (let i = lo; i <= hi; i++) {
        if (solid && i === inL) i = inR - 1;
        else if (cov[i] > 0.002) this.dot((j * this.width + i) * 4, c, Math.min(1, cov[i]));
      }
    }
  }

  fontParts() {
    const [, size, name] = this.font.match(/^([\d.]+)pt (\w+)$/);
    return { size: Number(size), name };
  }

  measureText(text) {
    const { size, name } = this.fontParts();
    const l = layout(name, String(text));
    return { width: (l.width * size) / l.em };
  }

  fillText(text, x, y) {
    const { size, name } = this.fontParts();
    const l = layout(name, String(text));
    const c = rgb(this.fillStyle);
    const qy = Math.round(y * 4); const iy = Math.floor(qy / 4);
    for (const g of l.glyphs) {
      const qx = Math.round((x + (g.x * size) / l.em) * 4); const ix = Math.floor(qx / 4);
      const m = mask(name, g.glyph, size, qx - ix * 4, qy - iy * 4);
      if (!m) continue;
      const left = ix + m.ox; const top = iy + m.oy;
      for (let j = Math.max(0, -top); j < m.h && top + j < this.height; j++) {
        for (let i = Math.max(0, -left); i < m.w && left + i < this.width; i++) {
          const a = m.a[j * m.w + i];
          if (a) this.dot(((top + j) * this.width + left + i) * 4, c, a / 255);
        }
      }
    }
  }

  // lägg en färdig bild (med genomskinlighet) på duken
  put(src, x, y) {
    const dx = Math.round(x); const dy = Math.round(y);
    for (let j = Math.max(0, -dy); j < src.height && dy + j < this.height; j++) {
      for (let i = Math.max(0, -dx); i < src.width && dx + i < this.width; i++) {
        const s = (j * src.width + i) * 4;
        const a = src.data[s + 3] / 255;
        if (!a) continue;
        const o = ((dy + j) * this.width + dx + i) * 4;
        this.data[o] += (src.data[s] - this.data[o]) * a;
        this.data[o + 1] += (src.data[s + 1] - this.data[o + 1]) * a;
        this.data[o + 2] += (src.data[s + 2] - this.data[o + 2]) * a;
      }
    }
  }
}

// ---------- bilder i andra storlekar ----------
// Medelvärdet av alla pixlar som hamnar i varje ny pixel – ger mjuka kanter. Sparas så länge originalet finns kvar.
const scaled = new WeakMap();
function resize(src, w, h, round = false) {
  const W = Math.max(1, Math.round(w)); const H = Math.max(1, Math.round(h));
  if (!scaled.has(src)) scaled.set(src, new Map());
  const saved = scaled.get(src);
  const key = `${W}x${H}${round ? 'o' : ''}`;
  if (saved.has(key)) return saved.get(key);
  const out = new Uint8Array(W * H * 4);
  const sx = src.width / W; const sy = src.height / H;
  for (let j = 0; j < H; j++) {
    const y0 = j * sy; const y1 = Math.max(y0 + 1e-6, (j + 1) * sy);
    for (let i = 0; i < W; i++) {
      const x0 = i * sx; const x1 = Math.max(x0 + 1e-6, (i + 1) * sx);
      let r = 0; let g = 0; let b = 0; let a = 0; let n = 0;
      for (let v = Math.floor(y0); v < Math.min(src.height, Math.ceil(y1)); v++) {
        const wy = Math.min(y1, v + 1) - Math.max(y0, v);
        for (let u = Math.floor(x0); u < Math.min(src.width, Math.ceil(x1)); u++) {
          const wt = wy * (Math.min(x1, u + 1) - Math.max(x0, u));
          const k = (v * src.width + u) * 4;
          const al = src.data[k + 3] * wt;
          r += src.data[k] * al; g += src.data[k + 1] * al; b += src.data[k + 2] * al; a += al; n += wt;
        }
      }
      const o = (j * W + i) * 4;
      if (a > 0) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
      let al = n > 0 ? a / n : 0;
      if (round) al *= Math.max(0, Math.min(1, W / 2 - Math.hypot(i + 0.5 - W / 2, j + 0.5 - H / 2) + 0.5));
      out[o + 3] = Math.round(al);
    }
  }
  const img = { width: W, height: H, data: out };
  if (saved.size > 12) saved.clear();
  saved.set(key, img);
  return img;
}

// ---------- PNG ----------
const crcTable = new Uint32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
function crc(buf) {
  if (zlib.crc32) return zlib.crc32(buf); // finns från node 22.2 och är mycket snabbare
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const out = Buffer.alloc(data.length + 12);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'latin1');
  data.copy(out, 8);
  out.writeUInt32BE(crc(out.subarray(4, data.length + 8)), data.length + 8);
  return out;
}

// Packningen görs utanför botens egen tråd, så den stoppar inget.
// Raderna skrivs om på plats i dukens eget minne (3 byte per pixel i stället för 4), så det behövs inget extra till dem.
async function toPng(duk) {
  const { width, height, data, px } = duk;
  const line = width * 3 + 1;
  let cur = new Uint32Array(width); let up = new Uint32Array(width);
  for (let y = 0; y < height; y++) {
    cur.set(px.subarray(y * width, (y + 1) * width));
    let o = y * line;
    data.fill(0, o, o + line);
    data[o++] = y ? 2 : 0; // 2 = skillnaden mot raden ovanför: stora enfärgade ytor blir nästan inget
    for (let x = 0; x < width; x++, o += 3) {
      const a = cur[x]; const b = up[x]; // första raden jämförs med noll
      if (a === b) continue;
      data[o] = (a & 255) - (b & 255);
      data[o + 1] = ((a >>> 8) & 255) - ((b >>> 8) & 255);
      data[o + 2] = ((a >>> 16) & 255) - ((b >>> 16) & 255);
    }
    [cur, up] = [up, cur];
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4);
  head[8] = 8; head[9] = 2; // 8 bitar, RGB
  const packed = await deflate(data.subarray(0, line * height), { level: 4 });
  give(duk.buf); // bilden är klar – minnet kan användas till nästa
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', head), chunk('IDAT', packed), chunk('IEND', Buffer.alloc(0)),
  ]);
}

module.exports = { Duk, resize, toPng };
