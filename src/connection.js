// Håller boten ansluten till Discord.
//
// Panelen slutar starta om en bot som stängts av två gånger inom en minut. Därför stänger boten aldrig av sig bara för att
// Discord eller nätet är nere: den väntar och försöker igen. Bara fel som måste rättas för hand (fel token) stoppar den.
const { Events } = require('discord.js');

const GIVE_UP = Number(process.env.POLISBOT_VAKT_MS) || 300000; // så länge får anslutningen vara borta innan boten startar om sig
const CHECK = Math.min(30000, GIVE_UP / 5);
const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });

// Svarar Discord just nu?
async function discordUp(client) {
  try {
    const { api, version } = client.rest.options;
    const res = await fetch(`${api}/v${version}/gateway`, { signal: AbortSignal.timeout(10000) });
    await res.arrayBuffer();
    return res.ok;
  } catch { return false; }
}

const mustBeFixed = (err) => err?.code === 'TokenInvalid' || /disallowed intents|invalid intents|invalid token/i.test(err?.message ?? '');

let waiting = false;
// Väntar tills Discord svarar. Första försöken kommer tätt, sedan en gång i minuten.
async function waitForDiscord(client) {
  waiting = true;
  for (let n = 0; !(await discordUp(client)); n++) {
    if (n % 5 === 0) console.warn('⏳ Discord svarar inte just nu. Boten väntar och loggar in så fort det går.');
    await sleep(Math.min(60000, 5000 * 2 ** Math.min(n, 4)));
  }
  waiting = false;
}

/**
 * Loggar in, hur lång tid det än tar.
 * onFatal(err): felet måste rättas för hand. restart(): börja om från början (när boten varit igång länge nog för panelen).
 */
async function login(client, token, { onFatal, restart }) {
  await waitForDiscord(client);
  try {
    await client.login(token);
  } catch (err) {
    if (mustBeFixed(err)) { onFatal(err); return; }
    console.warn(`Inloggningen avbröts (${err.message}). Försöker igen om en stund.`);
    restart();
  }
}

/**
 * Vakten: har det inte kommit något från Discord på 5 minuter, fast Discord svarar? Då startar boten om sig.
 * Biblioteket kopplar nästan alltid upp igen själv, men ibland fastnar det – då ser boten igång ut i panelen fast den är borta i Discord.
 *
 * Bibliotekets egen status går inte att lita på (den kan säga "klar" utan anslutning och "väntar" fast allt fungerar).
 * Därför räknas bara riktig trafik: händelser, och svaren på hjärtslagen som skickas var 40:e sekund.
 */
function guard(client, restart) {
  let begun = Date.now();
  let seen = begun;
  let checking = false;
  client.on(Events.Raw, () => { seen = Date.now(); });
  const heard = () => Math.max(seen, ...client.ws.shards.map((s) => s.lastPingTimestamp));
  // innan boten är inloggad räknas tiden från starten, sedan från det senaste som hördes
  const silent = () => Date.now() - (client.isReady() ? heard() : begun) >= GIVE_UP;
  const timer = setInterval(async () => {
    if (waiting) begun = Date.now(); // Discord är nere vid starten: då är det bara att vänta
    if (waiting || checking || !silent()) return;
    checking = true;
    const up = await discordUp(client);
    checking = false;
    if (!up || !silent()) return; // Discord är nere: vänta, det hjälper inte att starta om
    clearInterval(timer);
    console.error('Boten har varit utan anslutning för länge fast Discord fungerar. Startar om.');
    restart();
  }, CHECK);
  timer.unref();
}

module.exports = { login, guard, waitForDiscord };
