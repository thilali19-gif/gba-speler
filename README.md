# GBA Speler

Een eenvoudige Game Boy Advance-speler voor Mac en iPhone, met automatische save-sync.

- **Spelen:** open de site, kies één keer je eigen `.gba`-bestand. Het spel blijft alleen op je apparaat.
- **Mac:** Safari → *Bestand* → *Voeg toe aan Dock*.
- **iPhone:** Safari → deelknop → *Zet op beginscherm*.
- **Verder op een ander apparaat:** koppel een GitHub-sleutel met alleen toegang tot je eigen privé save-repo.
  De app slaat elke 10 s lokaal op, elke minuut online, en meteen bij wegklikken. Bij terugkomen pakt hij de nieuwste stand.
- **Controller:** elke standaard-controller (8BitDo, Xbox, PlayStation) via Bluetooth. GBA A = rechter knop, B = onderste knop, rechter trekker = snel.
- **Toetsenbord:** pijltjes, X = A, Z = B, Enter = Start, Backspace = Select, A/S = L/R, spatie = snel, Esc = menu.

## Bouwen
- `core/mgba`: broncode van [mGBA 0.10.5](https://github.com/mgba-emu/mgba) (MPL-2.0), niet meegeleverd in deze repo.
- `./build_web.sh` bouwt de motor naar `docs/gba-core.wasm` met Emscripten.
- `native/`: oudere Mac-only versie (SDL3).

Motor: mGBA © Jeffrey Pfau en anderen, Mozilla Public License 2.0.
