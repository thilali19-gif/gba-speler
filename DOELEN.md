# Doelen: GBA Speler (Mac + iPhone)

Elke regel is meetbaar. `tests/` meet ze; uitkomsten staan onderaan.

| # | Doel | Meetlat (geslaagd als…) |
|---|------|-------------------------|
| 1 | Eén app, Mac én iPhone | Dezelfde web-app draait in een desktop-venster (1280×800) én in een iPhone-venster (390×844) zonder dat iets buiten beeld valt. |
| 2 | Echte snelheid | Fire Red draait 59,7 fps (±2%) in de browser, gemeten over 10 s. |
| 3 | Verder met je huidige save | Na de eerste keer openen sta je in je spel van 8 oktober; de save toont CONTINUE met 6 badges. |
| 4 | Automatisch verder op ander apparaat | Apparaat A speelt en slaat op; apparaat B opent en krijgt binnen 10 s dezelfde stand (exact gelijke bytes). Opslaan gebeurt vanzelf: lokaal elke 10 s, online elke 60 s, en meteen bij wegklikken/pauze (spel pauzeert dan zelf). |
| 5 | Geen save kwijt | Elke upload is een nieuwe versie in de privé-repo (geschiedenis blijft); bij twijfel wint de nieuwste stand en de oude blijft bewaard. |
| 6 | 8BitDo-controller | Een standaard-controller (zoals 8BitDo) wordt automatisch herkend; alle 10 GBA-knoppen werken (getest met nagebootste controller: 10/10). Melding "Controller verbonden". |
| 7 | iPhone zonder controller | Aanraakknoppen voor alle 10 GBA-knoppen + snel-knop op het iPhone-scherm. |
| 8 | Clean en simpel | Na de eerste keer: openen → spelen in 1 tik ("Verder spelen"), opstart ≤ 3 s. Maximaal 4 knoppen in beeld naast de spelknoppen. |
| 9 | Werkt zonder Claude | Staat op GitHub Pages (https geeft 200), werkt offline na eerste keer laden (service worker), gebruikt geen Claude-dienst. |
| 10 | Rom blijft privé | De rom wordt alleen lokaal bewaard (IndexedDB); geen enkel netwerkverzoek bevat de rom; de openbare repo bevat geen .gba/.sav. |

## Uitkomsten (8 dec 2026)

| # | Resultaat |
|---|-----------|
| 1 | ✅ Desktop 1280×800: groot beeld, 2 knoppen. iPhone 390×844: 16 knoppen allemaal in beeld, niet scrollen. |
| 2 | ✅ 59,69 fps in de browser over 10 s (afwijking 0,06%). Motor kan 21× sneller. |
| 3 | ✅ Save en stand in de privé-repo zijn byte-gelijk aan OpenEmu (save 3 mrt, stand 8 okt); spel opent in de wereld; dezelfde save toont CONTINUE met 6 badges. |
| 4 | ✅ B kreeg A's stand in 0,1 s; A kreeg B's stand in 0,05 s na terugkomen; vingerafdrukken exact gelijk (nagebootste GitHub). |
| 5 | ✅ Elke upload = nieuwe versie (11 versies bewaard in test); botsing → nieuwste wint; openstaand venster pauzeert en overschrijft niets. |
| 6 | ✅ Nagebootste 8BitDo Pro 2: 10/10 knoppen + stick; melding "Controller verbonden: 8BitDo Pro 2". |
| 7 | ✅ Aanraakknoppen 10/10, twee vingers tegelijk werkt, snel-knop zichtbaar. |
| 8 | ✅ 1 tik "Verder spelen", start in 0,3 s, 2 knoppen in beeld tijdens spelen. |
| 9 | ✅ https://thilali19-gif.github.io/gba-speler/ geeft 200; alle 10 app-bestanden in offline-cache; geen Claude-dienst. |
| 10 | ✅ Rom (16,8 MB) nooit geüpload: grootste upload 78 KB; openbare repo bevat 0 rom/save-bestanden. |

Niet automatisch te testen: echte 8BitDo via Bluetooth, echte iPhone, echte GitHub-sleutel (die maak en plak je zelf).

## DS-doelen en uitkomsten (13 dec 2026)

Meten: `node tests/alles.mjs` (43/43 goed) en `node tests/sync.mjs` (14/14 goed).

| # | Doel | Meetlat | Resultaat |
|---|------|---------|-----------|
| 11 | Alle spellen starten | 6 van 6 | ✅ 6/6 |
| 12 | DS snel genoeg | minstens 120 beelden/s op de Mac (60 nodig) | ✅ 378–691 |
| 13 | Opslaan in het spel werkt | na koude start CONTINUE op dezelfde plek, 4 DS-spellen, web én tv | ✅ 8/8 |
| 14 | Verder op ander apparaat | beeld exact gelijk na overzetten | ✅ 8/8 (motor), 12/12 (app) |
| 15 | Nooit vast na laden | 40 momenten op rij | ✅ 40/40 (was 33/40) |
| 16 | Niets overschrijven | stilstaand toestel uploadt niets in 70 s | ✅ 0 |
| 17 | Klok klopt | spel toont de echte tijd | ✅ (stond vast op 1:10) |
| 18 | Goed in beeld zonder DS | twee schermen passen op Mac, iPhone en tv; geen knop over het beeld | ✅ 3 standen |
| 19 | Aanraakscherm zonder DS | vinger, muis, controller, afstandsbediening of iPhone als onderscherm | ✅ nagebootst getest |
| 20 | DS vol tempo op de tv zelf | 60 beelden/s op de Q80B | ❌ chip te traag (schatting 50% in 3D). Oplossing: AirPlay. |
| 21 | Verder zonder Claude | geen Claude-dienst nodig; Gemini kan bouwen en testen | ✅ scripts + HANDOFF |
