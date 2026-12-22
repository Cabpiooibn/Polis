// Läser in PNG och JPG säkert: hela filen läses först, och jättestora bilder stoppas innan de packas upp.
// (En liten fil kan vara 20 000 pixlar bred – uppackad hade den tagit allt minne hosten har.)
const fs = require('fs');
const { Readable } = require('stream');
const PImage = require('pureimage');

const MAX_PIXELS = 2500000; // ca 1600×1600

// Bredd × höjd enligt filens huvud, null om det inte går att läsa
function pixels(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return buf.readUInt32BE(16) * buf.readUInt32BE(20);
  if (buf.length > 4 && buf.readUInt16BE(0) === 0xffd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const type = buf[i + 1];
      if (type === 0xff) { i++; continue; }
      if (type >= 0xc0 && type <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(type)) return buf.readUInt16BE(i + 5) * buf.readUInt16BE(i + 7);
      i += type >= 0xd0 && type <= 0xd9 ? 2 : 2 + buf.readUInt16BE(i + 2);
    }
  }
  return null;
}

async function decode(buf) {
  const size = pixels(buf);
  if (!size) throw new Error('filen är ingen hel PNG eller JPG');
  if (size > MAX_PIXELS) throw new Error('bilden är för stor att rita');
  const stream = Readable.from([buf]);
  return buf[0] === 0x89 ? PImage.decodePNGFromStream(stream) : PImage.decodeJPEGFromStream(stream);
}

const decodeFile = async (file) => decode(await fs.promises.readFile(file));

module.exports = { decode, decodeFile, pixels, MAX_PIXELS };
