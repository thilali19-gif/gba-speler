# GBA Speler

Een eenvoudige Game Boy Advance- en Nintendo DS-speler voor Mac en iPhone, met automatische save-sync.

- **Spelen:** open de site, kies één keer je eigen `.gba`- of `.nds`-bestand. Het spel blijft alleen op je apparaat.
- **Mac:** Safari → *Bestand* → *Voeg toe aan Dock*.
- **iPhone:** Safari → deelknop → *Zet op beginscherm*.
- **Verder op een ander apparaat:** koppel een GitHub-sleutel met alleen toegang tot je eigen privé save-repo.
  De app slaat elke 10 s lokaal op, elke minuut online, en meteen bij wegklikken. Bij terugkomen pakt hij de nieuwste stand.
- **Controller:** elke standaard-controller (8BitDo, Xbox, PlayStation) via Bluetooth. GBA A = rechter knop, B = onderste knop, rechter trekker = snel.
- **Toetsenbord:** pijltjes, X = A, Z = B, Enter = Start, Backspace = Select, A/S = L/R, spatie = snel, Esc = menu.

## Bouwen
- `core/mgba`: broncode van [mGBA 0.10.5](https://github.com/mgba-emu/mgba) (MPL-2.0), niet meegeleverd in deze repo.
- `./build_web.sh` bouwt de motor naar `docs/gba-core.wasm` met Emscripten.
- `./build_noods.sh` bouwt de DS-motor [NooDS](https://github.com/Hydr8gon/NooDS) (versie `4cb1439` + `core/noods.patch`) naar `docs/noods-core.wasm`.
- Testen: `node tests/alles.mjs` en `node tests/sync.mjs`.
- `native/`: oudere Mac-only versie (SDL3).

**DS:** schermen wisselen met Tab, de schermknop of de linkerstick; aanraken met vinger, muis of rechterstick (indrukken = tikken).

DS-motor: NooDS © Hydr8gon, GNU GPL v3. De volledige bron is de vaste versie hierboven plus `core/noods.patch` en `core/noods_glue.cpp`.

GBA-motor: mGBA © Jeffrey Pfau en anderen, Mozilla Public License 2.0.
