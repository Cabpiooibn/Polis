// Alla slash-kommandon. De registreras automatiskt på varje server när boten startar.
const {
  SlashCommandBuilder, ChannelType, InteractionContextType,
} = require('discord.js');

const TEXT = [ChannelType.GuildText, ChannelType.GuildAnnouncement];

const setup = new SlashCommandBuilder()
  .setName('setup')
  .setDescription('Ställ in boten (ledning)')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('all').setDescription('Fixar allt: hittar det som finns, skapar kanaler och roller som saknas, kopplar allt')
    .addChannelOption((o) => o.setName('tjänstkanal').setDescription('Kanal för tjänstepanelen (annars letar boten efter t.ex. #aktivitet)').addChannelTypes(...TEXT))
    .addChannelOption((o) => o.setName('inaktivitetskanal').setDescription('Kanal för inaktivitetsanmälan (annars t.ex. #inaktivitet)').addChannelTypes(...TEXT))
    .addChannelOption((o) => o.setName('granskningskanal').setDescription('Kanal där ledningen godkänner inaktivitet').addChannelTypes(...TEXT))
    .addRoleOption((o) => o.setName('polisroll').setDescription('Rollen som alla poliser har (annars t.ex. @Polis)'))
    .addRoleOption((o) => o.setName('ledningsroll').setDescription('Ledningens roll (annars t.ex. @Ledning)'))
    .addNumberOption((o) => o.setName('veckomål').setDescription('Timmar per vecka som varje polis ska ha (0 = inget mål)').setMinValue(0).setMaxValue(168))
    .addRoleOption((o) => o.setName('tjänstroll').setDescription('Roll när man är i tjänst (annars t.ex. @I Tjänst)'))
    .addRoleOption((o) => o.setName('inaktivroll').setDescription('Roll under inaktivitet (annars t.ex. @Inaktiv)'))
    .addChannelOption((o) => o.setName('rapportkanal').setDescription('Kanal för veckorapporten (annars t.ex. #veckorapport)').addChannelTypes(...TEXT))
    .addChannelOption((o) => o.setName('välkomstkanal').setDescription('Kanal för välkomstkort (annars t.ex. #välkommen)').addChannelTypes(...TEXT)))
  .addSubcommand((s) => s.setName('utseende').setDescription('Egen banner, logga, namn och färg')
    .addAttachmentOption((o) => o.setName('banner').setDescription('Bild överst i panelerna (bred, t.ex. 1200×400)'))
    .addAttachmentOption((o) => o.setName('logga').setDescription('Logga som visas när bannern är av'))
    .addStringOption((o) => o.setName('namn').setDescription('Namn som visas i panelerna').setMaxLength(60))
    .addStringOption((o) => o.setName('färg').setDescription('Färg i hex, t.ex. 5FB8F0').setMaxLength(7))
    .addBooleanOption((o) => o.setName('återställ').setDescription('Tillbaka till IceBear-standarden')))
  .addSubcommand((s) => s.setName('visa').setDescription('Visa nuvarande inställningar'))
  .addSubcommand((s) => s.setName('tjänstekanal').setDescription('Kanal för tjänstepanelen (Gå i tjänst-knapparna)')
    .addChannelOption((o) => o.setName('kanal').setDescription('Välj kanal').setRequired(true).addChannelTypes(...TEXT)))
  .addSubcommand((s) => s.setName('inaktivitetskanal').setDescription('Kanal för inaktivitetspanelen (Anmäl inaktivitet)')
    .addChannelOption((o) => o.setName('kanal').setDescription('Välj kanal').setRequired(true).addChannelTypes(...TEXT)))
  .addSubcommand((s) => s.setName('granskningskanal').setDescription('Kanal där ledningen godkänner inaktivitet')
    .addChannelOption((o) => o.setName('kanal').setDescription('Välj kanal').setRequired(true).addChannelTypes(...TEXT)))
  .addSubcommand((s) => s.setName('rapportkanal').setDescription('Kanal för veckorapporten')
    .addChannelOption((o) => o.setName('kanal').setDescription('Välj kanal').setRequired(true).addChannelTypes(...TEXT)))
  .addSubcommand((s) => s.setName('aktivitetslogg').setDescription('Loggkanal för in- och utstämplingar')
    .addChannelOption((o) => o.setName('kanal').setDescription('Välj kanal').setRequired(true).addChannelTypes(...TEXT)))
  .addSubcommand((s) => s.setName('inaktivitetslogg').setDescription('Loggkanal för inaktivitet')
    .addChannelOption((o) => o.setName('kanal').setDescription('Välj kanal').setRequired(true).addChannelTypes(...TEXT)))
  .addSubcommand((s) => s.setName('påminnelsekanal').setDescription('Kanal för påminnelsen att stämpla ut')
    .addChannelOption((o) => o.setName('kanal').setDescription('Välj kanal').setRequired(true).addChannelTypes(...TEXT)))
  .addSubcommand((s) => s.setName('välkomstkanal').setDescription('Kanal för välkomstmeddelanden (slår på välkomsten)')
    .addChannelOption((o) => o.setName('kanal').setDescription('Välj kanal').setRequired(true).addChannelTypes(...TEXT)))
  .addSubcommand((s) => s.setName('polisroll').setDescription('Rollen som alla poliser har – bara de kan gå i tjänst')
    .addRoleOption((o) => o.setName('roll').setDescription('Välj roll').setRequired(true)))
  .addSubcommand((s) => s.setName('ledningsroll').setDescription('Lägg till en ledningsroll')
    .addRoleOption((o) => o.setName('roll').setDescription('Välj roll').setRequired(true)))
  .addSubcommand((s) => s.setName('tjänstroll').setDescription('Rollen man får när man är i tjänst')
    .addRoleOption((o) => o.setName('roll').setDescription('Välj roll').setRequired(true)))
  .addSubcommand((s) => s.setName('inaktivroll').setDescription('Rollen man får under godkänd inaktivitet')
    .addRoleOption((o) => o.setName('roll').setDescription('Välj roll').setRequired(true)))
  .addSubcommand((s) => s.setName('veckanspolis').setDescription('Rollen som Veckans polis får')
    .addRoleOption((o) => o.setName('roll').setDescription('Välj roll').setRequired(true)))
  .addSubcommand((s) => s.setName('veckomål').setDescription('Timmar per vecka som varje polis ska ha')
    .addNumberOption((o) => o.setName('timmar').setDescription('0 = inget mål').setRequired(true).setMinValue(0).setMaxValue(168)))
  .addSubcommand((s) => s.setName('rensa').setDescription('Töm servern på kanaler och roller (visar först, sedan bekräftar du)'));

const tjanst = new SlashCommandBuilder()
  .setName('tjänst')
  .setDescription('Stämpla in/ut och se vem som är i tjänst')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('in').setDescription('Gå i tjänst'))
  .addSubcommand((s) => s.setName('ut').setDescription('Gå ur tjänst'))
  .addSubcommand((s) => s.setName('status').setDescription('Vem är i tjänst just nu?'))
  .addSubcommand((s) => s.setName('min-tid').setDescription('Din tid, veckomål, placering och senaste pass'));

const aktivitet = new SlashCommandBuilder()
  .setName('aktivitet')
  .setDescription('Tjänstetid, topplista och rapporter')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('topplista').setDescription('Mest tid i tjänst')
    .addStringOption((o) => o.setName('period').setDescription('Vilken period?').addChoices(
      { name: 'Denna vecka', value: 'vecka' },
      { name: 'Förra veckan', value: 'forra' },
      { name: 'Totalt', value: 'totalt' },
    )))
  .addSubcommand((s) => s.setName('statistik').setDescription('Statistik för hela polisen: månaden, rekord och veckodagar'))
  .addSubcommand((s) => s.setName('person').setDescription('Se en medlems tid och statistik')
    .addUserOption((o) => o.setName('medlem').setDescription('Vem?').setRequired(true)))
  .addSubcommand((s) => s.setName('inaktiva').setDescription('Vilka poliser har inte varit i tjänst på länge? (ledning)'))
  .addSubcommand((s) => s.setName('historik').setDescription('Se någons senaste 20 pass (ledning)')
    .addUserOption((o) => o.setName('medlem').setDescription('Vem?').setRequired(true)))
  .addSubcommand((s) => s.setName('rapport').setDescription('Visa eller skicka veckorapporten (ledning)')
    .addStringOption((o) => o.setName('period').setDescription('Vilken vecka?').addChoices(
      { name: 'Denna vecka (hittills)', value: 'vecka' },
      { name: 'Förra veckan', value: 'forra' },
    ))
    .addBooleanOption((o) => o.setName('skicka').setDescription('Skicka rapporten i rapportkanalen nu (annars visas den bara för dig)')))
  .addSubcommand((s) => s.setName('justera').setDescription('Lägg till eller dra av minuter (ledning)')
    .addUserOption((o) => o.setName('medlem').setDescription('Vem?').setRequired(true))
    .addIntegerOption((o) => o.setName('minuter').setDescription('T.ex. 30 eller -30').setRequired(true).setMinValue(-10000).setMaxValue(10000))
    .addStringOption((o) => o.setName('anledning').setDescription('Varför? (visas i loggen)').setMaxLength(200)))
  .addSubcommand((s) => s.setName('lägg-till-pass').setDescription('Lägg till ett pass för någon som glömde stämpla in (ledning)')
    .addUserOption((o) => o.setName('medlem').setDescription('Vem?').setRequired(true))
    .addStringOption((o) => o.setName('datum').setDescription('idag, igår, 24/12 eller 2026-12-24').setRequired(true).setMaxLength(10))
    .addStringOption((o) => o.setName('start').setDescription('När passet började, t.ex. 18:00').setRequired(true).setMaxLength(5))
    .addStringOption((o) => o.setName('slut').setDescription('När passet slutade, t.ex. 21:30 (före start = över midnatt)').setRequired(true).setMaxLength(5))
    .addStringOption((o) => o.setName('anledning').setDescription('Varför? (visas i loggen)').setMaxLength(200)))
  .addSubcommand((s) => s.setName('stämpla-ut').setDescription('Stämpla ut någon som glömt (ledning)')
    .addUserOption((o) => o.setName('medlem').setDescription('Vem?').setRequired(true)));

const inaktivitet = new SlashCommandBuilder()
  .setName('inaktivitet')
  .setDescription('Anmäl, avsluta eller se inaktivitet')
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((s) => s.setName('anmäl').setDescription('Anmäl att du ska vara borta en period'))
  .addSubcommand((s) => s.setName('avsluta').setDescription('Avsluta din inaktivitet – du är tillbaka'))
  .addSubcommand((s) => s.setName('lista').setDescription('Vilka är inaktiva nu och snart?'));

const installningar = new SlashCommandBuilder()
  .setName('inställningar')
  .setDescription('Öppna setup-menyn – ställ in allt med knappar (ledning)')
  .setContexts(InteractionContextType.Guild);

const uppdatera = new SlashCommandBuilder()
  .setName('uppdatera')
  .setDescription('Hämta senaste versionen av boten och starta om (ledning)')
  .setContexts(InteractionContextType.Guild)
  .addBooleanOption((o) => o.setName('tvinga').setDescription('Installera om även om du redan har senaste versionen'));

const commands = [installningar, setup, tjanst, aktivitet, inaktivitet, uppdatera];

module.exports = { commands, commandsJSON: () => commands.map((c) => c.toJSON()) };
