// /setup all – fixar allt med ett kommando.
// Ordning för varje sak: valt i kommandot › redan inställt › hittat via namnet › skapas.
// Boten kollar alltid vad som finns först, så inget dubbleras om man kör kommandot igen.
const {
  ChannelType, PermissionFlagsBits: P, PermissionsBitField, OverwriteType,
} = require('discord.js');
const buttons = require('../buttons');
const db = require('../db');
const {
  COLORS, EPHEMERAL, embed, roleProblem, managerRoles, managerUsers, setPanelChannel, shrinkEmbeds, ensureBotAccess, fit, leadSummary, roleClash, categoryOk, allowedOverwrites,
} = require('../util');
const activity = require('./activity');
const inactivity = require('./inactivity');
const structure = require('./structure');

// ---------- vad boten letar efter ----------
const CHANNELS = {
  duty: {
    name: 'aktivitet', emoji: '📋', access: 'police', readonly: true, parents: ['aktivitet'],
    find: ['aktivitet', 'tjänst', 'tjänstepanel', 'stämpelklocka', 'stämpla', 'stämpling', 'in-ut', 'aktivitetspanel', 'duty'],
  },
  inact: {
    name: 'inaktivitet', emoji: '📋', access: 'police', readonly: true, parents: ['aktivitet'],
    find: ['inaktivitet', 'inaktivitetsanmälan', 'inaktivitet-anmälan', 'anmäl-inaktivitet', 'frånvaro', 'ledighet'],
  },
  review: {
    name: 'inaktivitet-ansökningar', emoji: '📥', access: 'staff',
    find: ['inaktivitet-ansökningar', 'inaktivitets-ansökningar', 'inaktivitet-granskning', 'inaktivitetsansökningar', 'granskning', 'frånvaro-ansökningar', 'ledighetsansökningar'],
  },
  report: {
    name: 'veckorapport', emoji: '🏆', access: 'police', readonly: true, parents: ['aktivitet'],
    find: ['veckorapport', 'veckorapporter', 'rapport', 'topplista'],
  },
  reminder: {
    name: 'påminnelse', emoji: '🔔', access: 'police', readonly: true, parents: ['aktivitet'],
    find: ['påminnelse', 'påminnelser'],
  },
  welcome: { find: ['välkommen', 'välkomst', 'welcome'] }, // skapas inte
};
const ROLES = {
  polis: {
    find: ['polismyndigheten', 'polis', 'poliser', 'polisen', 'polispersonal'], name: 'Polis', color: 0x1f4e79,
  },
  lead: { find: ['ledning', 'ledningen', 'polisledning', 'rikspolischef', 'biträdande rikspolischef', 'polischef'] },
  duty: {
    find: ['i tjänst', 'i-tjänst', 'tjänst', 'on duty'], name: 'I Tjänst', color: 0x2ecc71, hoist: true,
  },
  inact: { find: ['inaktiv', 'inaktivitet', 'frånvarande', 'ledig'], name: 'Inaktiv', color: 0x7f8c8d },
};
const STAFF_PARENTS = ['ledningen', 'ledning', 'loggar'];
const POLICE_CATEGORY = 'Polisen';
const BOT_ALLOW = [P.ViewChannel, P.SendMessages, P.EmbedLinks, P.AttachFiles, P.ReadMessageHistory];

const TEXT_TYPES = [ChannelType.GuildText, ChannelType.GuildAnnouncement];
const normChannel = (s) => String(s).toLowerCase().replace(/^.*[︱|│┃]\s*/, '').replace(/[^a-z0-9åäöéü\- ]/g, '').trim()
  .replace(/\s+/g, '-');
const normRole = (s) => String(s).toLowerCase().replace(/[^a-z0-9åäöéü\- ]/g, '').trim().replace(/\s+/g, ' ');
const normCat = (s) => String(s).toLowerCase().replace(/[^a-z0-9åäöéü]+/g, ' ').trim();

function findChannel(guild, names) {
  const text = guild.channels.cache.filter((c) => TEXT_TYPES.includes(c.type));
  for (const n of names) {
    const hit = text.find((c) => normChannel(c.name) === n);
    if (hit) return hit;
  }
  return null;
}

// Bara kategorier som boten ser och får skapa kanaler i
function findCategory(guild, names, usable = true) {
  const cats = guild.channels.cache.filter((c) => c.type === ChannelType.GuildCategory && categoryOk(guild, c) === usable);
  for (const n of names) {
    const hit = cats.find((c) => normCat(c.name) === n);
    if (hit) return hit;
  }
  return null;
}

function findRole(guild, names) {
  const roles = guild.roles.cache.filter((r) => r.id !== guild.id && !r.managed);
  for (const n of names) {
    const hit = roles.find((r) => normRole(r.name) === n);
    if (hit) return hit;
  }
  return null;
}

function findRoles(guild, names) {
  return [...guild.roles.cache.filter((r) => r.id !== guild.id && !r.managed && names.includes(normRole(r.name))).values()]
    .sort((a, b) => b.position - a.position);
}

const exists = (guild, id) => Boolean(id && (guild.channels.cache.has(id) || guild.roles.cache.has(id)));

function channelProblem(guild, channelId) {
  const channel = guild.channels.cache.get(channelId);
  if (!channel) return null;
  const perms = channel.permissionsFor(guild.members.me);
  const need = [[P.ViewChannel, 'Visa kanal'], [P.SendMessages, 'Skicka meddelanden'], [P.EmbedLinks, 'Bädda in länkar'], [P.AttachFiles, 'Bifoga filer']];
  const missing = need.filter(([bit]) => !perms?.has(bit)).map(([, n]) => n);
  return missing.length ? `Boten saknar **${missing.join(', ')}** i ${channel}.` : null;
}

// Slå ihop behörigheter – senare rader vinner
function merge(list) {
  const map = new Map();
  for (const o of list) {
    const cur = map.get(o.id) ?? {
      id: o.id, type: o.type, allow: 0n, deny: 0n,
    };
    const a = PermissionsBitField.resolve(o.allow ?? 0n);
    const d = PermissionsBitField.resolve(o.deny ?? 0n);
    cur.allow = (cur.allow | a) & ~d;
    cur.deny = (cur.deny & ~a) | d;
    map.set(o.id, cur);
  }
  return [...map.values()];
}

const copyOverwrites = (parent) => (parent?.permissionOverwrites?.cache
  ? [...parent.permissionOverwrites.cache.values()].map((o) => ({
    id: o.id, type: o.type, allow: o.allow.bitfield, deny: o.deny.bitfield,
  })) : []);

// Lägg upp panelen, eller uppdatera den som redan ligger i samma kanal
async function ensurePanel(guild, key, channel, mod) {
  const c = db.guild(guild.id).config[key] || {};
  if (c.panelChannel === channel.id && c.panelMessageId) {
    const msg = await channel.messages.fetch(c.panelMessageId).catch(() => null);
    if (msg) { await mod.updatePanel(guild, { withFiles: true }); return 'uppdaterad'; }
  }
  await mod.postPanel(guild, channel);
  return 'upplagd';
}

// Bara en gång åt gången per server – två tryck på ⚡ Fixa allt skulle annars skapa allt dubbelt
const running = new Set();
async function run(interaction, options = interaction.options) {
  const { guild } = interaction;
  if (running.has(guild.id)) return interaction.reply({ content: '⏳ Det körs redan – vänta tills det är klart.', flags: EPHEMERAL });
  running.add(guild.id);
  try { return await setupAll(interaction, options); } finally { running.delete(guild.id); }
}

async function setupAll(interaction, options) {
  const { guild } = interaction;
  await interaction.deferReply({ flags: EPHEMERAL });
  await interaction.editReply('⏳ Letar efter kanaler och roller...').catch(() => {});
  const g = db.guild(guild.id);
  const c = g.config;
  const me = guild.members.me;
  const fix = [];
  const createdRoles = [];
  const createdChannels = [];
  const canRoles = me.permissions.has(P.ManageRoles);
  const canChannels = me.permissions.has(P.ManageChannels);
  if (!canRoles || !canChannels) {
    fix.push(`Boten saknar **${[!canRoles && 'Hantera roller', !canChannels && 'Hantera kanaler'].filter(Boolean).join(' och ')}**, så det som saknas kunde inte skapas. Bjud in boten igen med länken i konsolen.`);
  }

  // Välj i ordningen: kommandot › befintlig inställning › hittad via namn
  const pick = (option, current, find) => {
    if (option) return { id: option.id, how: 'vald' };
    if (exists(guild, current)) return { id: current, how: 'befintlig' };
    const hit = find();
    return hit ? { id: hit.id, how: 'hittad' } : { id: null, how: null };
  };

  // ---- 2. roller ----
  const makeRole = async (def) => {
    if (!canRoles) return null;
    try {
      const role = await guild.roles.create({
        name: def.name, colors: { primaryColor: def.color }, hoist: Boolean(def.hoist), mentionable: false, permissions: [], reason: 'IBRP Polisbot: /setup all',
      });
      createdRoles.push(role.name);
      return role;
    } catch (err) { fix.push(`Kunde inte skapa rollen ${def.name}: ${err.message}`); return null; }
  };
  const roleOf = async (option, current, def) => {
    const p = pick(option, current, () => findRole(guild, def.find));
    if (p.id || !def.name) return p;
    const role = await makeRole(def);
    return role ? { id: role.id, how: 'skapad' } : p;
  };
  // En vald roll som inte passar (t.ex. @everyone, eller polisrollen som ledning – då skulle alla bli ledning) hoppas över
  const optRole = (name, use) => {
    const role = options.getRole(name);
    const clash = role && roleClash(guild, g, use, role.id);
    if (clash) fix.push(`\`${name}:\` hoppades över – ${clash}`);
    return clash ? null : role;
  };
  // rollerna sparas direkt en och en, så att nästa val kollas mot det nya
  const oldDuty = c.duty?.role ?? null;
  const oldInact = c.inactivity?.role ?? null;
  const polis = await roleOf(optRole('polisroll', 'req'), c.req?.role, ROLES.polis);
  c.req = { ...(c.req || {}), role: polis.id ?? null };
  const dutyRole = await roleOf(optRole('tjänstroll', 'duty'), c.duty?.role, ROLES.duty);
  c.duty = { ...(c.duty || {}), role: dutyRole.id ?? null };
  const inactRole = await roleOf(optRole('inaktivroll', 'inactivity'), c.inactivity?.role, ROLES.inact);
  c.inactivity = { ...(c.inactivity || {}), role: inactRole.id ?? null };
  const leadOpt = optRole('ledningsroll', 'lead');
  const curLead = managerRoles(g).filter((id) => guild.roles.cache.has(id) && id !== polis.id);
  let lead;
  let leadFound = false;
  if (leadOpt) lead = [...new Set([leadOpt.id, ...curLead])].slice(0, 5);
  else if (curLead.length || managerUsers(g).length) lead = curLead; // bara personer valda: leta inte efter roller
  else { lead = findRoles(guild, ROLES.lead.find).filter((r) => r.id !== polis.id && !roleClash(guild, g, 'lead', r.id)).slice(0, 5).map((r) => r.id); leadFound = lead.length > 0; }
  let leadCreated = false;
  if (!lead.length && !managerUsers(g).length) {
    // Ingen ledningsroll alls (t.ex. efter att servern tömts) – skapa en så att ledningens kanaler syns för någon
    const role = await makeRole({ name: 'Ledning', color: 0x3b86e0, hoist: true });
    if (role) { lead = [role.id]; leadCreated = true; }
  }
  c.managerRoles = lead;
  db.save();

  // ---- 3. loggkanaler ----
  let logLines = [];
  if (canChannels && canRoles) {
    try { logLines = await structure.ensureLogs(guild); } catch (err) { fix.push(`Loggkanalerna kunde inte skapas: ${err.message}`); }
  }

  // ---- 4. övriga kanaler ----
  let policeCat = null;
  let staffCat = null;
  const policeBase = () => [
    { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
    ...(polis.id ? [{ id: polis.id, type: OverwriteType.Role, allow: [P.ViewChannel, P.ReadMessageHistory, P.SendMessages] }] : []),
    ...lead.map((id) => ({ id, type: OverwriteType.Role, allow: [P.ViewChannel, P.ReadMessageHistory, P.SendMessages] })),
    { id: me.id, type: OverwriteType.Member, allow: BOT_ALLOW },
  ];
  const staffBase = () => [
    { id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [P.ViewChannel] },
    ...lead.map((id) => ({ id, type: OverwriteType.Role, allow: [P.ViewChannel, P.ReadMessageHistory, P.SendMessages] })),
    { id: me.id, type: OverwriteType.Member, allow: BOT_ALLOW },
  ];
  // Finns kategorin redan men är dold för boten? Säg det, så att ledningen kan flytta kanalerna om de vill
  const hiddenNote = (names) => {
    const hidden = findCategory(guild, names, false);
    if (hidden) fix.push(`Kategorin **${hidden.name}** är dold för boten, så en ny kategori skapades. Vill du ha kanalerna i den gamla: ge boten **Visa kanal** där och flytta dem.`);
  };
  const category = async (kind, def) => {
    if (kind === 'staff') {
      if (staffCat) return staffCat;
      const logParent = guild.channels.cache.get(c.inactivity?.logChannel)?.parent;
      staffCat = findCategory(guild, STAFF_PARENTS) ?? (categoryOk(guild, logParent) ? logParent : null);
      if (!staffCat) {
        hiddenNote(STAFF_PARENTS);
        staffCat = await guild.channels.create({
          name: 'Ledningen', type: ChannelType.GuildCategory, permissionOverwrites: allowedOverwrites(guild, merge(staffBase())), reason: 'IBRP Polisbot: /setup all',
        });
        createdChannels.push('Ledningen (kategori)');
      }
      return staffCat;
    }
    const preferred = def.parents ? findCategory(guild, def.parents) : null;
    if (preferred) return preferred;
    if (policeCat) return policeCat;
    const dutyParent = guild.channels.cache.get(c.duty?.panelChannel)?.parent;
    policeCat = (categoryOk(guild, dutyParent) ? dutyParent : null) ?? findCategory(guild, [normCat(POLICE_CATEGORY)]);
    if (!policeCat) {
      hiddenNote([...(def.parents ?? []), normCat(POLICE_CATEGORY)]);
      policeCat = await guild.channels.create({
        name: POLICE_CATEGORY, type: ChannelType.GuildCategory, permissionOverwrites: allowedOverwrites(guild, merge(policeBase())), reason: 'IBRP Polisbot: /setup all',
      });
      createdChannels.push(`${POLICE_CATEGORY} (kategori)`);
    }
    return policeCat;
  };
  const channelOf = async (option, current, key) => {
    const def = CHANNELS[key];
    const p = pick(option, current, () => findChannel(guild, def.find));
    if (p.id) {
      // Se till att boten kan skriva i kanalen; går det inte och kanalen inte är vald i kommandot görs en ny
      const existing = guild.channels.cache.get(p.id);
      const missing = await ensureBotAccess(guild, existing, { force: true });
      if (!missing.length || p.how === 'vald' || !def.name || !canChannels || !canRoles) return p;
      fix.push(`Boten kan inte skriva i ${existing} (saknar ${missing.join(', ')}), så en ny #${def.name} skapades i stället.`);
    } else if (!def.name || !canChannels || !canRoles) return p;
    try {
      const parent = await category(def.access, def);
      const ow = [...copyOverwrites(parent)];
      if (def.access === 'staff') ow.push(...staffBase());
      else {
        ow.push({ id: me.id, type: OverwriteType.Member, allow: BOT_ALLOW });
        if (def.readonly) {
          ow.push({ id: guild.roles.everyone.id, type: OverwriteType.Role, deny: [P.SendMessages] });
          if (polis.id) ow.push({ id: polis.id, type: OverwriteType.Role, deny: [P.SendMessages] });
          for (const id of lead) ow.push({ id, type: OverwriteType.Role, allow: [P.SendMessages] });
        }
      }
      const created = await guild.channels.create({
        name: `${def.emoji}︱${def.name}`, type: ChannelType.GuildText, parent: parent.id, permissionOverwrites: allowedOverwrites(guild, merge(ow)), reason: 'IBRP Polisbot: /setup all',
      });
      createdChannels.push(`${created}`);
      return { id: created.id, how: 'skapad' };
    } catch (err) {
      fix.push(`Kunde inte skapa #${def.name}: ${err.message}`);
      return p;
    }
  };

  const dutyCh = await channelOf(options.getChannel('tjänstekanal'), c.duty?.panelChannel, 'duty');
  const inactCh = await channelOf(options.getChannel('inaktivitetskanal'), c.inactivity?.panelChannel, 'inact');
  const review = await channelOf(options.getChannel('granskningskanal'), c.inactivity?.reviewChannel, 'review');
  const reportCh = await channelOf(options.getChannel('rapportkanal'), c.req?.channel, 'report');
  const reminderCh = await channelOf(null, c.req?.reminderChannel, 'reminder');
  const welcomeCh = pick(options.getChannel('välkomstkanal'), c.welcome?.channel, () => findChannel(guild, CHANNELS.welcome.find));
  if (welcomeCh.id) await ensureBotAccess(guild, guild.channels.cache.get(welcomeCh.id), { force: true });

  // ---- 5. spara ----
  const hours = options.getNumber('veckomål');
  c.duty = setPanelChannel({ ...(c.duty || {}) }, dutyCh.id);
  c.duty = {
    ...c.duty,
    role: dutyRole.id ?? null,
    checkHours: c.duty?.checkHours ?? activity.DEFAULTS.checkHours,
    maxHours: c.duty?.maxHours ?? activity.DEFAULTS.maxHours,
  };
  c.inactivity = {
    ...setPanelChannel({ ...(c.inactivity || {}) }, inactCh.id), reviewChannel: review.id ?? null, role: inactRole.id ?? null,
  };
  c.req = {
    hours: 0,
    teamHours: 0,
    reminders: false,
    inactiveDays: 14,
    ...(c.req || {}),
    role: polis.id ?? null,
    channel: reportCh.id ?? null,
    reminderChannel: reminderCh.id ?? null,
  };
  if (hours !== null) c.req.hours = hours;
  if (welcomeCh.id) {
    // Välkomsten slås bara på av sig själv om du valt kanalen i kommandot. En kanal som boten bara hittade
    // kopplas men får vara avstängd tills du slår på den – servern kan redan ha en annan bot som välkomnar.
    const chosen = Boolean(options.getChannel('välkomstkanal'));
    const off = chosen ? false : (c.welcome?.channel ? Boolean(c.welcome.disabled) : true);
    c.welcome = { ...(c.welcome || {}), channel: welcomeCh.id, disabled: off };
  }
  db.save();
  // Byttes en roll? De som är i tjänst eller inaktiva just nu får den nya (i bakgrunden, det kan vara många)
  activity.moveRole(guild, 'duty', oldDuty).then(() => activity.moveRole(guild, 'inactivity', oldInact))
    .catch((err) => console.warn(`[${guild.name}] Rollbytet: ${err.message}`));

  // ---- 6. kontroller ----
  const used = [['tjänstepanelen', dutyCh], ['inaktivitetspanelen', inactCh], ['ansökningar', review], ['veckorapporten', reportCh], ['påminnelser', reminderCh], ['välkomst', welcomeCh]];
  for (const [label, p] of used) {
    const prob = p.id && channelProblem(guild, p.id);
    if (prob) fix.push(`${prob} (${label})`);
  }
  const giveRoles = [dutyRole.id, inactRole.id].filter(Boolean);
  const roleProbs = [...new Set(giveRoles.map((id) => roleProblem(guild, id)).filter(Boolean))];
  fix.push(...roleProbs.slice(0, 4));
  if (roleProbs.length) fix.push('Dra **botens roll högst upp** i rollistan (Serverinställningar › Roller) så kan den ge alla roller.');
  if (!polis.id) fix.push('Ingen polisroll hittades. Välj den med `/setup all polisroll:`.');
  if (polis.how === 'skapad') fix.push(`Rollen <@&${polis.id}> skapades – ge den till alla poliser så att de ser polisens kanaler.`);
  if (!lead.length && !managerUsers(g).length) fix.push('Ingen ledningsroll hittades, så bara de med **Hantera server** räknas som ledning. Välj med `/setup all ledningsroll:`.');
  if (leadCreated) fix.push(`Rollen <@&${lead[0]}> skapades – ge den till ledningen.`);

  // ---- 7. paneler ----
  const panels = {};
  const post = async (key, p, mod, label) => {
    const channel = p.id && guild.channels.cache.get(p.id);
    if (!channel || channelProblem(guild, channel.id)) return;
    try { panels[key] = await ensurePanel(guild, key, channel, mod); } catch (err) { fix.push(`${label} kunde inte läggas upp: ${err.message}`); }
  };
  await interaction.editReply('⏳ Lägger upp panelerna...').catch(() => {});
  await post('duty', dutyCh, activity, 'Tjänstepanelen');
  await post('req', reportCh, require('./report'), 'Veckorapport-panelen');
  if (review.id) await post('inactivity', inactCh, inactivity, 'Inaktivitetspanelen');

  // de personer som valts som ledning ska se ledningens kanaler (rollerna fick det när kanalerna skapades)
  const closed = await require('./leaders').syncAccess(guild).catch(() => []);
  if (closed.length) fix.push(`De personer du valt som ledning ser kanske inte ${closed.map((id) => `<#${id}>`).join(' ')} – ge dem **Visa kanal** där.`);

  // ---- 8. sammanfattning ----
  const cfgNow = db.guild(guild.id).config;
  const mark = (p) => ({ hittad: ' 🔎', skapad: ' 🆕' }[p.how] ?? '');
  const ch = (p) => (p.id ? `<#${p.id}>${mark(p)}` : '`–`');
  const ro = (p) => (p.id ? `<@&${p.id}>${mark(p)}` : '`–`');
  const logOf = (key) => (cfgNow[key]?.logChannel ? `<#${cfgNow[key].logChannel}>` : '`–`');
  const e = embed(guild, fix.length ? COLORS.gold : COLORS.green)
    .setTitle(fix.length ? '⚙️ Inställt – några saker att kolla' : '✅ Allt är fixat!')
    .setDescription('🔎 = fanns redan · 🆕 = skapad nu. Kör `/setup all` igen när du vill, inget dubbleras.')
    .addFields(
      { name: '🚓 Aktivitet', value: `Panel: ${ch(dutyCh)}${panels.duty ? ` (${panels.duty})` : ''}\nLogg: ${logOf('duty')} · Tjänstroll: ${ro(dutyRole)}\n⏰ Påminnelse att stämpla ut: ${cfgNow.duty?.remindEvery === 0 ? 'av' : `${cfgNow.duty?.remindEvery === 1 ? 'varje timme' : `var ${cfgNow.duty?.remindEvery || 2}:e timme`} när någon är i tjänst`}` },
      { name: '💤 Inaktivitet', value: `Panel: ${ch(inactCh)}${panels.inactivity ? ` (${panels.inactivity})` : ''}\nAnsökningar: ${ch(review)} · Logg: ${logOf('inactivity')} · Roll: ${ro(inactRole)}\nVarnar inaktiva: ${cfgNow.inactivity?.warn === false ? 'av' : `på – efter ${cfgNow.req?.inactiveDays || 14} dagar utan tjänst`}` },
      { name: '🎯 Veckomål', value: `Polisroll: ${ro(polis)} · Mål: ${cfgNow.req.hours ? `${cfgNow.req.hours} h/vecka` : 'inget (ändra med `veckomål:`)'}\nRapport: ${ch(reportCh)}${panels.req ? ` (panel ${panels.req})` : ''} + månadsrapport den 1:a · Påminnelser: ${ch(reminderCh)}` },
      { name: '👑 Ledning', value: lead.length || managerUsers(g).length ? `${[...lead.map((id) => `<@&${id}>`), ...managerUsers(g).map((id) => `<@${id}>`)].join(' ')}${leadFound ? ' 🔎' : ''}${leadCreated ? ' 🆕' : ''}\n${leadSummary(guild, db.guild(guild.id))}`.slice(0, 1024) : '`–`' },
      { name: '👋 Välkomst', value: welcomeCh.id ? `${ch(welcomeCh)}${cfgNow.welcome?.disabled ? ' (avstängd – slå på under 👋 Välkomst i `/inställningar`)' : ''}` : '`–` (valfritt: `välkomstkanal:`)' },
    );
  const made = [...createdRoles.map((n) => `@${n}`), ...createdChannels];
  // fit() klipper vid hela rader – aldrig mitt i en @roll eller #kanal
  if (made.length) e.addFields({ name: `🆕 Skapat (${made.length})`, value: fit(made, 1024) });
  if (logLines.some((l) => l.startsWith('➕'))) e.addFields({ name: '📁 Loggkanaler', value: fit(logLines, 1024) });
  if (fix.length) e.addFields({ name: '⚠️ Att fixa', value: fit(fix.map((x) => `• ${x}`), 1024) });
  const next = buttons.row(buttons.button('settings', { style: buttons.BLUE }), buttons.button('leadBack', { label: 'Ledning' }), buttons.custom('menu:build', 'Kör igen', '🔄'));
  return interaction.editReply({
    content: '', embeds: shrinkEmbeds([e]), components: [next], allowedMentions: { parse: [] },
  });
}

module.exports = {
  run, findChannel, findRole, normChannel, normRole, merge, channelProblem,
};
