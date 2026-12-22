// Lätt start. Många hostar startar boten med ts-node, som laddar hela TypeScript (ungefär 100 MB minne) fast boten inte
// använder det. Här byts processen ut mot en ren node med inställningar som håller minnet nere. Kontakten med hostens
// konsol, stoppknappen och omstarten fungerar precis som förut, eftersom det fortfarande är samma process för hosten.
const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
// Finns filen vid start dog boten innan den hann logga in förra gången – då startas den på det vanliga sättet
const MARK = path.join(DATA, '.latt-start');
// Lämna tillbaka minnet direkt när en bild är klar i stället för att spara det till senare
const MEMORY = { MALLOC_ARENA_MAX: '2', MALLOC_MMAP_THRESHOLD_: '65536', MALLOC_TRIM_THRESHOLD_: '131072' };
const FLAGS = ['--max-semi-space-size=2', '--max-old-space-size=300'];

function clearMark() {
  try { fs.rmSync(MARK, { force: true }); } catch { /* ignorera */ }
}

function light() {
  if (process.env.POLISBOT_LATT || typeof process.execve !== 'function' || process.platform !== 'linux') return;
  if (fs.existsSync(MARK)) { clearMark(); console.log('Startar på det vanliga sättet (den lätta starten gick inte förra gången).'); return; }
  try {
    fs.mkdirSync(DATA, { recursive: true });
    fs.writeFileSync(MARK, new Date().toISOString());
    process.emitWarning = () => {}; // node varnar för att execve är nytt
    process.execve(process.execPath, [process.execPath, ...FLAGS, path.join(__dirname, 'bot.js')], { ...process.env, ...MEMORY, POLISBOT_LATT: '1' });
  } catch (err) {
    clearMark();
    console.warn('Den lätta starten gick inte, startar på det vanliga sättet:', err.message);
  }
}

module.exports = { light, clearMark, MARK, FLAGS };
