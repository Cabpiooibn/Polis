// Håller Discords kommandolista i takt med boten
const { commandsJSON } = require('./commands');

// Registrerar botens kommandon och tar bort gamla som inte finns längre (t.ex. /rakel, /befordra)
async function registerCommands(guild) {
  try {
    const before = await guild.commands.fetch().catch(() => null);
    const list = commandsJSON();
    await guild.commands.set(list);
    const names = new Set(list.map((c) => c.name));
    const removed = before ? [...before.values()].filter((c) => !names.has(c.name)).map((c) => `/${c.name}`) : [];
    console.log(`✅ Kommandon registrerade på ${guild.name}${removed.length ? ` · tog bort gamla: ${removed.join(', ')}` : ''}`);
  } catch (err) {
    console.error(`❌ Kunde inte registrera kommandon på ${guild.name}: ${err.message}`);
  }
}

// Gamla globala kommandon (från tidigare versioner) ger dubbletter i listan – ta bort dem
async function clearGlobalCommands(client) {
  try {
    const global = await client.application.commands.fetch();
    if (global.size) {
      await client.application.commands.set([]);
      console.log(`🧹 Tog bort ${global.size} gamla globala kommandon: ${[...global.values()].map((x) => `/${x.name}`).join(', ')}`);
    }
  } catch (err) { console.warn('Kunde inte kolla globala kommandon:', err.message); }
}

module.exports = { registerCommands, clearGlobalCommands };
