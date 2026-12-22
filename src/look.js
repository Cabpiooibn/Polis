// Utseende: namn, färg, banner och logga (standard = IceBear Polisen)
const fs = require('fs');
const path = require('path');
const { EmbedBuilder, AttachmentBuilder } = require('discord.js');
const db = require('./db');

const ASSETS = path.join(__dirname, '..', 'assets');
const CUSTOM_DIR = path.join(__dirname, '..', 'data', 'look');
const DEFAULTS = { name: null, color: 0x5fb8f0, banner: true, logo: true };

function look(guild) {
  const g = db.guild(guild.id);
  return { ...DEFAULTS, ...(g.config.look || {}) };
}

function brandName(guild) {
  return look(guild).name || guild.name;
}

function brandColor(guild) {
  return look(guild).color ?? DEFAULTS.color;
}

function customFile(guild, kind) {
  const ext = look(guild)[`${kind}Ext`];
  if (!ext) return null;
  const p = path.join(CUSTOM_DIR, `${guild.id}-${kind}.${ext}`);
  return fs.existsSync(p) ? { path: p, ext } : null;
}

function bannerFile(guild) {
  const c = customFile(guild, 'banner');
  return c ? { path: c.path, name: `banner.${c.ext}` } : { path: path.join(ASSETS, 'banner.jpg'), name: 'banner.jpg' };
}

function logoFile(guild) {
  const c = customFile(guild, 'logo');
  return c ? { path: c.path, name: `logo.${c.ext}` } : { path: path.join(ASSETS, 'logo.png'), name: 'logo.png' };
}

// Bilder och bannerembed för paneler: { topEmbeds, files, thumb }
function branding(guild) {
  const l = look(guild);
  const files = [];
  const topEmbeds = [];
  let thumb = null;
  if (l.banner) {
    const b = bannerFile(guild);
    files.push(new AttachmentBuilder(b.path, { name: b.name }));
    topEmbeds.push(new EmbedBuilder().setColor(brandColor(guild)).setImage(`attachment://${b.name}`));
  } else if (l.logo) {
    const lg = logoFile(guild);
    files.push(new AttachmentBuilder(lg.path, { name: lg.name }));
    thumb = `attachment://${lg.name}`;
  }
  return { topEmbeds, files, thumb };
}

async function saveCustom(guild, kind, attachment) {
  const okTypes = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp' };
  const byName = { png: 'png', jpg: 'jpg', jpeg: 'jpg', gif: 'gif', webp: 'webp' }[String(attachment.name || '').split('.').pop().toLowerCase()];
  const ext = okTypes[(attachment.contentType || '').split(';')[0]] || byName;
  if (!ext) throw new Error('Bilden måste vara PNG, JPG, GIF eller WEBP.');
  if (attachment.size > 8 * 1024 * 1024) throw new Error('Bilden får vara max 8 MB.');
  // högst 20 s – annars står svaret och "tänker" i evighet om Discords bildserver krånglar
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20000);
  let buf;
  try {
    const res = await fetch(attachment.url, { signal: ctrl.signal });
    if (!res.ok) throw new Error('Kunde inte ladda ner bilden.');
    buf = Buffer.from(await res.arrayBuffer());
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'Det tog för lång tid att ladda ner bilden. Försök igen.' : 'Kunde inte ladda ner bilden.');
  } finally { clearTimeout(timer); }
  if (buf.length > 8 * 1024 * 1024) throw new Error('Bilden får vara max 8 MB.');
  fs.mkdirSync(CUSTOM_DIR, { recursive: true });
  for (const e of Object.values(okTypes)) {
    const old = path.join(CUSTOM_DIR, `${guild.id}-${kind}.${e}`);
    if (fs.existsSync(old)) fs.unlinkSync(old);
  }
  fs.writeFileSync(path.join(CUSTOM_DIR, `${guild.id}-${kind}.${ext}`), buf);
  const g = db.guild(guild.id);
  g.config.look = {
    ...(g.config.look || {}), [`${kind}Ext`]: ext, [kind]: true, [`${kind}Px`]: (attachment.width || 0) * (attachment.height || 0) || null,
  };
  db.save();
}

function reset(guild) {
  const g = db.guild(guild.id);
  for (const kind of ['banner', 'logo']) {
    const c = customFile(guild, kind);
    if (c) fs.unlinkSync(c.path);
  }
  g.config.look = {};
  db.save();
}

// Loggan till bildkorten: bitmap = egen logga, undefined = IceBear-standard, null = loggan avstängd
const cardLogoCache = new Map();
async function cardLogo(guild) {
  const l = look(guild);
  if (!l.logo) return null;
  const c = customFile(guild, 'logo');
  if (!c || !['png', 'jpg'].includes(c.ext)) return undefined; // GIF/WEBP går inte att rita – standardloggan
  if ((l.logoPx || 0) > 2500000) return undefined; // jättestor bild (över ca 1600×1600) tar för lång tid att rita – standardloggan
  const key = `${c.path}:${fs.statSync(c.path).mtimeMs}`;
  if (!cardLogoCache.has(key)) {
    try {
      const PImage = require('pureimage');
      const stream = fs.createReadStream(c.path);
      cardLogoCache.set(key, c.ext === 'png' ? await PImage.decodePNGFromStream(stream) : await PImage.decodeJPEGFromStream(stream));
    } catch (err) {
      console.warn('Kunde inte läsa den egna loggan:', err.message);
      cardLogoCache.set(key, undefined);
    }
  }
  return cardLogoCache.get(key);
}

function parseColor(input) {
  const m = String(input || '').trim().replace(/^#/, '').match(/^[0-9a-f]{6}$/i);
  return m ? parseInt(m[0], 16) : null;
}

module.exports = {
  look, brandName, brandColor, branding, bannerFile, logoFile, saveCustom, reset, parseColor, cardLogo, DEFAULTS,
};
