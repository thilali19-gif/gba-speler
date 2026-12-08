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
