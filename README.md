# 🚓 IBRP Polisbot

Discord-bot för polisen: tjänstetid, veckomål, rapporter och inaktivitet. Allt sköts med knappar som funkar bra på mobilen. Du behöver aldrig ändra i koden.

## Så funkar den

### Knapparna
| Knapp i tjänstepanelen | Vad den gör |
|---|---|
| 🟢 **Gå i tjänst** / 🔴 **Gå ur tjänst** | Stämplar in och ut |
| 👤 **Min sida** | Din tid, dina pass och topplistan. Flikarna byts i samma meddelande. |
| 🏆 **Topplista** | Denna vecka, förra veckan, totalt och statistik |

Färgerna betyder samma sak överallt: **grön** = börja eller godkänn, **röd** = sluta eller ta bort, **blå** = fliken du är på. I `/ledning` och `/inställningar` är **blå** det som behöver ses över. Ett dubbeltryck räknas som ett tryck.

### Tjänst
- **Tjänstepanelen** är en bild som uppdateras av sig själv och visar vem som är i tjänst, veckans tid mot lagmålet och veckans topp 3.
- Är en polisroll vald kan bara de med polisrollen (och ledningen) gå i tjänst.
- Den som går i tjänst får rollen **I Tjänst** och ett privat svar med Gå ur tjänst och flikarna på Min sida.
- Efter 4 h frågar boten i DM om man är kvar. Svarar man inte inom 15 min stämplas man ut och tiden räknas fram till frågan. Har man stängda DM kommer frågan i tjänstekanalen. Ett pass kan vara max 12 h.
- Var 2:a timme pingas @I Tjänst med en påminnelse att stämpla ut.
- Lämnar någon servern mitt i ett pass stämplas hen ut direkt.

### Tid och rapporter
- **Min tid** är ett tjänstekort med veckan mot veckomålet, förra veckan, månaden, totalt, placering, 🔥 svit och de senaste 8 veckorna.
- **Topplista** för denna vecka, förra veckan och totalt. Den som lämnat servern syns inte.
- **Veckorapport** måndag 00:05 och **månadsrapport** den 1:a: topp 10, vilka som klarat målet och vilka som varit inaktiva.
- Veckor räknas måndag–söndag i svensk tid. Ett pass räknas till veckan då det slutar.
- Valfritt: DM på fredagar kl. 18 till de som ligger efter med veckomålet.

### Inaktivitet
- I inaktivitetspanelen finns **📝 Anmäl inaktivitet**, **👋 Jag är tillbaka**, **🗒️ Mina anmälningar** och **📅 Kalender** (vem som är borta de kommande veckorna).
- Ledningen godkänner eller nekar i granskningskanalen eller i `/ledning` › 📥 Anmälningar, och ser personens tid de senaste 4 veckorna. Svaret skickas i DM.
- Rollen **Inaktiv** ges när perioden börjar och tas bort när den slutar. Den som är inaktiv räknas inte som att ha missat veckomålet.
- Går man i tjänst avslutas inaktiviteten automatiskt.
- Den som inte varit i tjänst på 14 dagar utan anmälan får en påminnelse i DM, och ledningen får en lista. Boten räknar bara från den dag den lades till, så ingen flaggas direkt.

### För ledningen
Skriv **`/ledning`**:
- **Välj en polis** i listan: stämpla ut, lägg till pass, justera tid, se och ta bort pass, avsluta inaktivitet.
- **🚓 I tjänst**, **📥 Anmälningar**, **🚨 Inaktiva**, **📊 Veckorapport** (visa eller skicka) och **⚙️ Inställningar**. Är knappen blå finns det något att titta på.
- **👑 Välj ledning**: välj vilka roller (högst 5) och enskilda personer (högst 15) som är ledning. De får också se loggarna och granskningskanalen. Med **Roller ovanför räknas** väljer du om roller ovanför ledningsrollen i rollistan också är ledning.

Samma saker går med kommandon:
- `/aktivitet lägg-till-pass` lägger in ett pass för någon som glömt stämpla in, t.ex. **igår 18:00–21:30**. Slutar passet efter midnatt skriver du bara sluttiden. Högst 60 dagar bakåt, går att ångra och märks med ✏️.
- `/aktivitet historik` visar någons pass. Där kan du också lägga till eller ta bort pass.
- `/aktivitet justera` lägger till eller drar av minuter, `/aktivitet stämpla-ut` stämplar ut någon som glömt.
- Allt loggas i aktivitetsloggen med vem som gjorde det.

## Kommandon

**Alla:** `/tjänst in`, `ut`, `status`, `min-tid` · `/aktivitet topplista`, `statistik`, `person` · `/inaktivitet anmäl`, `avsluta`, `lista`

**Ledningen:** `/ledning` · `/inställningar` · `/setup all`, `visa`, `utseende` · `/aktivitet rapport`, `inaktiva`, `historik`, `lägg-till-pass`, `justera`, `stämpla-ut` · `/uppdatera`

**En sak i taget:** `/setup tjänstekanal`, `inaktivitetskanal`, `granskningskanal`, `rapportkanal`, `aktivitetslogg`, `inaktivitetslogg`, `påminnelsekanal`, `välkomstkanal`, `polisroll`, `ledningsroll`, `tjänstroll`, `inaktivroll` och `veckomål`. Panelerna läggs upp direkt i kanalen du väljer.

Ledningen är de roller och personer du valt under 👑 Välj ledning, roller ovanför dem i rollistan (går att stänga av), serverägaren och de med *Hantera server*. @everyone kan aldrig vara ledning. Polisrollen, startrollen, I Tjänst och Inaktiv gör aldrig någon till ledning, även om de ligger högt upp i listan.

---

# Installation

## 1. Skapa boten
1. Gå till **discord.com/developers/applications** och tryck **New Application**.
2. Under **Bot**: tryck **Reset Token** och kopiera tokenen (dela den aldrig). Slå på **Server Members Intent** och spara.
3. Under **General Information**: kopiera **Application ID**.

## 2. Bjud in boten
Byt `DITT_ID` mot ditt Application ID och öppna länken:

```
https://discord.com/oauth2/authorize?client_id=DITT_ID&scope=bot%20applications.commands&permissions=269601936
```

## 3. Lägg upp boten hos hosten
1. **Files** › **Upload** › välj zip-filen › **Unarchive**. `index.js`, `package.json` och `src` ska ligga direkt i huvudmappen.
2. Döp om `.env.example` till `.env`, öppna den och klistra in tokenen efter `=`:
   ```
   TOKEN=MTIzNDU2Nzg5...hela-tokenen
   ```
   Spara. Inga mellanslag eller citattecken.
3. **Console** › **Start**. Det ska stå `🚓 Inloggad som ...`.

## 4. Rollordning
**Serverinställningar › Roller:** dra botens roll ovanför I Tjänst och Inaktiv.

## 5. Ställ in boten
Skriv **`/setup all`**. Boten hittar kanaler och roller som redan finns, skapar det som saknas, lägger upp panelerna och visar vad som behöver fixas. Du kan välja själv i kommandot, t.ex. `/setup all polisroll:@Polismyndigheten ledningsroll:@Ledning veckomål:4`.

Vill du hellre ställa in en sak i taget? Använd t.ex. `/setup tjänstekanal kanal:#aktivitet`, `/setup polisroll roll:@Polis` och `/setup granskningskanal kanal:#ledning` (se listan under Kommandon).

Kolla sedan i **`/inställningar`** att inga ⚠️ syns högst upp och att rätt polisroll är vald under 🎯 Veckomål.

## Uppdatera
Skriv **`uppdatera`** i hostens Console, eller **`/uppdatera`** i Discord. Boten hämtar senaste versionen, byter filer och startar om. `.env` och mappen `data` rörs aldrig. Kommer den inte tillbaka inom en minut, tryck **Start**.

Andra kommandon i konsolen: `nollställ` (tar bort alla tider, pass och inaktivitetsanmälningar – du får se vad som försvinner och bekräfta först), `version` och `hjälp`.

## Bra att veta
- All data sparas i `data/db.json`. Boten sparar en kopia i timmen och en om dagen (de 7 senaste) i `data/kopior` och använder dem om filen skulle bli trasig.
- Är Discord eller nätet nere väntar boten och loggar in igen av sig själv. En trasig uppdatering installeras inte.
- Boten är testad för 500 poliser och över 2000 medlemmar i två år i sträck. Varje natt städas gammalt bort: pass äldre än två månader (utöver de 25 senaste), anmälningar äldre än ett halvår och personer som lämnat servern för över 90 dagar sedan. Hela polisens total minskar aldrig av det.
- Ta inte bort `typescript` ur `package.json`. Boten använder det inte själv, men många hostar startar boten med ts-node och då måste det finnas.
- Raderas en panel lägger boten upp en ny. Raderas en kanal varnar `/inställningar`.
- Boten ger sig själv rätt i sina kanaler så länge den har *Hantera roller*.
- Strular Discord när boten ger eller tar bort en roll försöker den igen varje minut. Går en rapport inte att skicka försöker den igen var 5:e minut.

## Felsökning

| Problem | Lösning |
|---|---|
| `Ingen token hittades` | Filen ska heta exakt `.env` och innehålla `TOKEN=...` |
| `An invalid token was provided` | Gör en ny token (Reset Token) och klistra in den igen |
| `Used disallowed intents` | Slå på **Server Members Intent** under Bot i Developer Portal |
| Kommandona syns inte | Starta om Discord. Kolla att boten bjöds in med länken i steg 2 |
| Boten ger inga roller | Dra botens roll ovanför rollerna (steg 4) |
| Någon kan inte gå i tjänst | Hen saknar polisrollen. Kolla polisrollen under 🎯 Veckomål i `/inställningar` |
| Bilder syns inte | Boten behöver **Bifoga filer**. Bjud in den igen med länken i steg 2 |

---

Typsnittet Poppins (`assets/fonts`) används under SIL Open Font License, se `assets/fonts/OFL.txt`.
