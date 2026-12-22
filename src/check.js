// Körs av uppdateraren innan en ny version installeras: går alla filer att läsa in? Loggar aldrig in och ändrar ingenting.
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const files = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(path.join(dir, d.name)) : [path.join(dir, d.name)]));
try {
  for (const f of files(__dirname).filter((x) => x.endsWith('.js'))) {
    if (path.basename(f) === 'bot.js') new vm.Script(`(function(){${fs.readFileSync(f, 'utf8')}\n})`, { filename: f }); // bara stavningen: den loggar in
    else if (f !== __filename) require(f);
  }
  require('./commands').commandsJSON();
  process.exit(0);
} catch (err) {
  console.error(err);
  process.exit(1);
}
