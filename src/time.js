// Tidshjälp – allt räknas i svensk tid (Europe/Stockholm).
const TZ = 'Europe/Stockholm';
const DAY = 86400000;

const pad = (n) => String(n).padStart(2, '0');

// Sommartid i Sverige (samma regel i hela EU): från sista söndagen i mars till sista söndagen i oktober, kl. 01:00 UTC.
// Räknas ut här i stället för med Intl, som tar en halv sekund och flera MB bara att ladda in.
const lastSunday = (y, month) => { // månad 0–11, båda har 31 dagar
  const last = new Date(Date.UTC(y, month, 31));
  return Date.UTC(y, month, 31 - last.getUTCDay(), 1);
};
const summers = new Map(); // år → [börjar, slutar]
function offset(ms) {
  const y = new Date(ms).getUTCFullYear();
  if (!summers.has(y)) summers.set(y, [lastSunday(y, 2), lastSunday(y, 9)]);
  const [from, to] = summers.get(y);
  return ms >= from && ms < to ? 7200000 : 3600000;
}

// Datum och klockslag i svensk tid. Varje minut räknas bara ut en gång.
const known = new Map();
function parts(date = new Date()) {
  const minute = Math.floor(date / 60000);
  let p = known.get(minute);
  if (!p) {
    const ms = minute * 60000;
    if (!Number.isFinite(ms)) throw new RangeError('Ogiltigt datum');
    const l = new Date(ms + offset(ms));
    p = Object.freeze({ y: l.getUTCFullYear(), m: l.getUTCMonth() + 1, d: l.getUTCDate(), h: l.getUTCHours(), min: l.getUTCMinutes() });
    if (known.size > 1500) known.clear();
    known.set(minute, p);
  }
  return p;
}

function isoWeekOf(y, m, d) {
  const dt = new Date(Date.UTC(y, m - 1, d));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((dt - yearStart) / DAY + 1) / 7);
  return `${dt.getUTCFullYear()}-V${pad(week)}`;
}

// Veckonyckel, t.ex. "2026-V51"
function weekKey(date = new Date()) {
  const p = parts(date);
  return isoWeekOf(p.y, p.m, p.d);
}

// En tidpunkt mitt i veckan (torsdag 12:00 UTC) `offset` veckor bort i svensk kalender.
// Räknas på datum, inte timmar, så att sommartid/vintertid aldrig flyttar den till fel vecka.
function weekRef(offset = 0, date = new Date()) {
  const p = parts(date);
  const day = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() || 7;
  return new Date(Date.UTC(p.y, p.m - 1, p.d + (4 - day) + offset * 7, 12));
}

function prevWeekKey(date = new Date()) {
  return weekKey(weekRef(-1, date));
}

// Dagens datum i svensk tid, "ÅÅÅÅ-MM-DD"
function todayStr(date = new Date()) {
  const p = parts(date);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}

// Lägg till dagar på ett datum "ÅÅÅÅ-MM-DD"
function addDays(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d) + days * DAY);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

// 1 = måndag ... 7 = söndag (svensk tid)
function weekday(date = new Date()) {
  const p = parts(date);
  return new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() || 7;
}

// Måndag–söndag för veckan som innehåller datumet
function weekRange(date = new Date()) {
  const today = todayStr(date);
  const monday = addDays(today, 1 - weekday(date));
  return { from: monday, to: addDays(monday, 6) };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'maj', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];

// Tolkar "2026-12-24", "20261224", "24/12/2026", "24-12-2026", "24.12.2026", "24/12" och "24 dec" (i år)
function parseDate(input, date = new Date()) {
  let s = String(input || '').trim().toLowerCase();
  const word = s.match(/^(\d{1,2})[.:e]?\s*([a-zåäö]{3,9})\.?$/); // "24 dec", "24 december"
  if (word && MONTHS.includes(word[2].slice(0, 3))) s = `${word[1]}/${MONTHS.indexOf(word[2].slice(0, 3)) + 1}`;
  const flat = s.match(/^(20\d{2})(\d{2})(\d{2})$/); // "20261224"
  if (flat) s = `${flat[1]}-${flat[2]}-${flat[3]}`;
  if (['idag', 'i dag', 'today'].includes(s)) return todayStr(date);
  if (['igår', 'i går', 'igar', 'yesterday'].includes(s)) return addDays(todayStr(date), -1);
  if (['imorgon', 'i morgon', 'tomorrow'].includes(s)) return addDays(todayStr(date), 1);
  let y, m, d, mt;
  if ((mt = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/))) [, y, m, d] = mt.map(Number);
  else if ((mt = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/))) [, d, m, y] = mt.map(Number);
  else if ((mt = s.match(/^(\d{1,2})[-/.](\d{1,2})$/))) { [, d, m] = mt.map(Number); y = parts(date).y; }
  else return null;
  const valid = (yy) => {
    const dt = new Date(Date.UTC(yy, m - 1, d));
    return dt.getUTCFullYear() === yy && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
  };
  // "29/2" utan år när i år inte är skottår: ta nästa år som har dagen
  if (!mt[3] && !valid(y)) { for (let k = 1; k <= 4; k++) if (valid(y + k)) return `${y + k}-${pad(m)}-${pad(d)}`; }
  if (!valid(y)) return null;
  // Utan år: "3/1" i december betyder januari nästa år (inte för länge sedan)
  if (!mt[3] && `${y}-${pad(m)}-${pad(d)}` < addDays(todayStr(date), -60)) {
    const next = new Date(Date.UTC(y + 1, m - 1, d));
    if (next.getUTCMonth() === m - 1) return `${y + 1}-${pad(m)}-${pad(d)}`;
  }
  return `${y}-${pad(m)}-${pad(d)}`;
}

function formatDuration(ms) {
  const totalMin = Math.max(0, Math.floor(ms / 60000));
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m} min`;
  return m ? `${h} h ${m} min` : `${h} h`;
}

// "2026-12-24" -> "24 dec 2026"
function prettyDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

// "2026-12-24" -> "24 dec"
function shortDate(dateStr) {
  const [, m, d] = dateStr.split('-').map(Number);
  return `${d} ${MONTHS[m - 1]}`;
}

// "2026-V51" -> 51
const weekNumber = (key) => Number(String(key).split('-V')[1]);

const unix = (ms) => Math.floor(ms / 1000);

// Månadsnyckel, t.ex. "2026-12"
function monthKey(date = new Date()) {
  const p = parts(date);
  return `${p.y}-${pad(p.m)}`;
}

// Månaden före en månadsnyckel
function prevMonth(key = monthKey()) {
  const [y, m] = key.split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

const LONG_MONTHS = ['januari', 'februari', 'mars', 'april', 'maj', 'juni', 'juli', 'augusti', 'september', 'oktober', 'november', 'december'];
// "december 2026"
function monthName(key) {
  const [y, m] = key.split('-').map(Number);
  return `${LONG_MONTHS[m - 1]} ${y}`;
}

// Antal dagar i månaden
function monthDays(key) {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).getUTCDate();
}

// Klockslag i svensk tid, t.ex. "19:42"
function clock(ms) {
  const p = parts(new Date(ms));
  return `${pad(p.h)}:${pad(p.min)}`;
}

// Klockslag: "18:00", "18.00", "1800", "18" → { h, min } (null om fel). "24:00" = midnatt i slutet av dagen.
function parseClock(input) {
  const mt = String(input || '').trim().match(/^(\d{1,2})(?:[:.]?(\d{2}))?$/);
  if (!mt) return null;
  const h = Number(mt[1]); const min = Number(mt[2] || 0);
  if (min > 59 || h > 24 || (h === 24 && min)) return null;
  return { h, min };
}

// Ett klockslag ett visst datum i svensk tid → ms (rätt även vintertid/sommartid)
function localTime(day, h, min = 0) {
  if (h === 24) return dayStart(addDays(day, 1)) + min * 60000;
  const [y, m, d] = day.split('-').map(Number);
  for (const off of [1, 2, 0, 3, -1]) {
    const ms = Date.UTC(y, m - 1, d, h, min) - off * 3600000;
    const p = parts(new Date(ms));
    if (p.y === y && p.m === m && p.d === d && p.h === h && p.min === min) return ms;
  }
  return Date.UTC(y, m - 1, d, h, min) - 3600000; // klockslaget finns inte (sommartid hoppar över 02–03)
}

// Tidpunkten (ms) när ett datum börjar i svensk tid – rätt både vintertid och sommartid
function dayStart(day) {
  const [y, m, d] = day.split('-').map(Number);
  const utc = Date.UTC(y, m - 1, d);
  // prova tidszonens möjliga avstånd (+1 vinter, +2 sommar först) tills midnatt stämmer
  for (const off of [1, 2, 0, 3, -1, 4, -2, 5]) {
    const ms = utc - off * 3600000;
    if (todayStr(new Date(ms)) === day && todayStr(new Date(ms - 1)) !== day) return ms;
  }
  return utc - 3600000;
}

module.exports = {
  parseClock, localTime, dayStart, TZ, parts, weekKey, prevWeekKey, weekRef, todayStr, addDays, weekday, weekRange,
  parseDate, formatDuration, prettyDate, shortDate, weekNumber, unix, clock, monthKey, prevMonth, monthName, monthDays, DAY,
};
