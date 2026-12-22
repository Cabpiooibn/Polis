// Alla knappar på ett ställe: text, emoji, färg och id. Ska en knapp heta något annat ändras det bara här.
//
// Färgerna betyder samma sak överallt:
//   grön = börja, godkänn, på   röd = sluta, neka, ta bort   blå = fliken man är på eller det viktigaste   grå = resten
//
// ":u" sist i id:t = knappen sitter i ett privat svar, så samma meddelande byts ut i stället för att ett nytt skickas.
const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');

const { Success: GREEN, Danger: RED, Primary: BLUE, Secondary: GRAY } = ButtonStyle;

const BUTTONS = {
  // stämpla
  in: ['duty:in', 'Gå i tjänst', '🟢', GREEN],
  out: ['duty:out', 'Gå ur tjänst', '🔴', RED],
  // min sida
  page: ['duty:me', 'Min sida', '👤', BLUE],
  me: ['duty:me', 'Min tid', '📊', GRAY],
  hist: ['duty:hist', 'Mina pass', '🗂️', GRAY],
  away: ['inact:mine', 'Inaktivitet', '💤', GRAY],
  top: ['duty:top', 'Topplista', '🏆', GRAY],
  // topplistan
  week: ['lb:vecka', 'Denna vecka', '📅', GRAY],
  last: ['lb:forra', 'Förra veckan', '⏮️', GRAY],
  total: ['lb:totalt', 'Totalt', '🏅', GRAY],
  stats: ['lb:stats', 'Statistik', '📈', GRAY],
  // inaktivitet
  apply: ['inact:open', 'Anmäl inaktivitet', '📝', BLUE],
  back: ['inact:end', 'Jag är tillbaka', '👋', GREEN],
  mine: ['inact:mine', 'Mina anmälningar', '🗒️', GRAY],
  calendar: ['inact:list', 'Kalender', '📅', GRAY],
  approve: ['inact:approve', 'Godkänn', '✅', GREEN],
  deny: ['inact:deny', 'Neka', '❌', RED],
  cancel: ['inact:cancel', 'Ta tillbaka anmälan', '🗑️', RED],
  // "Är du kvar?"
  stay: ['still:yes', 'Jag är kvar', '✅', GREEN],
  leave: ['still:out', 'Stämpla ut', '🔴', RED],
  // veckorapporten
  repLast: ['rep:forra', 'Förra veckan', '⏮️', GRAY],
  repRefresh: ['rep:refresh', 'Uppdatera', '🔄', GRAY],
  // ledning
  lead: ['led:hem', 'Ledning', '👑', GRAY], // bara i ledningens logg – annars /ledning
  leadBack: ['led:hem:u', 'Tillbaka', '⬅️', GRAY],
  onDuty: ['led:tjanst', 'I tjänst', '🚓', GRAY],
  requests: ['led:anm', 'Anmälningar', '📥', GRAY],
  inactive: ['led:inaktiva', 'Inaktiva', '🚨', GRAY],
  report: ['led:rapport:vecka', 'Veckorapport', '📊', GRAY],
  leaders: ['menu:lead', 'Välj ledning', '👑', GRAY],
  settings: ['menu:main', 'Inställningar', '⚙️', GRAY],
  showInactive: ['menu:act:inactList', 'Visa alla inaktiva', '📋', GRAY],
  // en polis (ledningen)
  person: ['led:p', 'Till polisen', '👮', GRAY],
  personOut: ['led:ut', 'Stämpla ut', '🔴', RED],
  personAdjust: ['led:justera', 'Justera tid', '⏱️', GRAY],
  personBack: ['led:borta', 'Avsluta inaktivitet', '👋', GRAY],
  passAdd: ['pass:add', 'Lägg till pass', '➕', GREEN],
  passHist: ['pass:hist', 'Visa passen', '🗂️', GRAY],
  passUndo: ['pass:undo', 'Ångra', '↩️', GRAY],
};

// Vilken knapp som helst, t.ex. inställningarnas egna
function custom(id, label, emoji = null, style = GRAY, disabled = false) {
  const b = new ButtonBuilder().setCustomId(id).setLabel(label).setStyle(style).setDisabled(disabled);
  if (emoji) b.setEmoji(emoji);
  return b;
}

// En knapp ur listan. add = det som läggs till sist i id:t (t.ex. en polis eller "u")
function button(name, {
  add = null, label = null, style = null, disabled = false,
} = {}) {
  const [id, text, emoji, color] = BUTTONS[name];
  return custom(add === null ? id : `${id}:${add}`, label ?? text, emoji, style ?? color, disabled);
}

const row = (...items) => new ActionRowBuilder().addComponents(...items);
// Av/på-knappar ser likadana ut överallt: grön när det är på
const toggle = (id, label, on, emoji, disabled = false) => custom(id, `${label}: ${on ? 'På' : 'Av'}`, emoji, on ? GREEN : GRAY, disabled);

// ---------- Rader som används på flera ställen ----------

// Under tjänstepanelen
const dutyPanel = () => [row(button('in'), button('out')), row(button('page'), button('top'), button('away'))];

// Flikarna på Min sida. Fliken man är på är blå – ett tryck på den hämtar allt på nytt.
const TABS = ['me', 'hist', 'away', 'top'];
const tabs = (current = null) => row(...TABS.map((k) => button(k, { add: 'u', style: k === current ? BLUE : GRAY })));

// Gå i eller ur tjänst (den som gäller just nu) och flikarna
const myPage = (g, userId, current = null) => [row(button(g.duty[userId] ? 'out' : 'in', { add: 'u' })), tabs(current)];

// Topplistans perioder och statistiken. Den man tittar på är blå.
const PERIODS = { vecka: 'week', forra: 'last', totalt: 'total', stats: 'stats' };
const topPage = (current) => [row(...Object.entries(PERIODS).map(([key, name]) => button(name, { style: key === current ? BLUE : GRAY }))), tabs('top')];

// Under rapporter och påminnelser i kanaler (svaren är privata)
const quick = (...names) => row(...names.map((n) => button(n)));

module.exports = {
  button, custom, row, toggle, dutyPanel, tabs, myPage, topPage, quick, GREEN, RED, BLUE, GRAY,
};
