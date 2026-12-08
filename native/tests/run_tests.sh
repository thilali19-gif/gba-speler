#!/bin/bash
# Meet alle 10 doelen uit DOELEN.md. Werkt in een tijdelijke testmap; OpenEmu wordt alleen gelezen.
ROOT="$(cd "$(dirname "$0")/.." && pwd)"; cd "$ROOT"
OE="$HOME/Library/Application Support/OpenEmu"
W="${TMPDIR:-/tmp}/gbaspeler-tests"; rm -rf "$W"; mkdir -p "$W/out"
T=build/gbaspeler-test; APP="build/GBA Speler.app"
sum() { find "$OE/Game Library/roms" "$OE/mGBA" "$OE/Save States" -type f -print0 | sort -z | xargs -0 shasum -a 256 | shasum -a 256; }
VOOR=$(sum)
export GBASPELER_HOME="$W/a"
$T import >/dev/null 2>&1
fails=0
run() { out=$("$T" "$@" "$W/out" 2>/dev/null); echo "$out" | grep "^DOEL"; echo "$out" | grep -q MISLUKT && fails=$((fails+1)); }
run boot; run speed; run turbo
# Doel 4: menu met jouw save versus zonder save, plus hervatten
mkdir -p "$W/b/spellen"; cp "$W"/a/spellen/*.gba "$W/b/spellen/"
H1=$("$T" menu "$W/out" menu-met 2>/dev/null | awk '/MENUHASH/{print $2}')
H2=$(GBASPELER_HOME="$W/b" "$T" menu "$W/out" menu-zonder 2>/dev/null | awk '/MENUHASH/{print $2}')
run resume
NA=$(sum)
if [ "$H1" != "$H2" ] && [ "$VOOR" = "$NA" ]; then echo "DOEL 4b: GESLAAGD - menu met save wijkt af van nieuw spel; OpenEmu-bestanden onveranderd (SHA-256 gelijk)"
else echo "DOEL 4b: MISLUKT - menu-hash $H1 / $H2, OpenEmu gelijk: $([ "$VOOR" = "$NA" ] && echo ja || echo NEE)"; fails=$((fails+1)); fi
run slots; run rewind; run filters
cp -R "$W/a" "$W/c"; GBASPELER_HOME="$W/c" run savesafe
run stable
# Doel 10: echte app openen zoals bij dubbelklikken
cp -R "$W/a" "$W/d"; rm -f "$W/d/autotest.bmp"
open -W -n --env GBASPELER_HOME="$W/d" "$APP" --args --autotest 300
PAD=$(grep -c "SDL_GetGamepadButton" src/app.c); KEYS=$(grep -c "SDL_SCANCODE_" src/app.c)
if [ -s "$W/d/autotest.bmp" ] && [ "$PAD" -ge 8 ] && [ "$KEYS" -ge 10 ] && codesign -v "$APP" 2>/dev/null; then
  echo "DOEL 10: GESLAAGD - app geopend en speelde 300 frames; $KEYS toetsen + $PAD controllerknoppen gekoppeld"
else echo "DOEL 10: MISLUKT"; fails=$((fails+1)); fi
FINAL=$(sum); [ "$VOOR" = "$FINAL" ] || { echo "WAARSCHUWING: OpenEmu-bestanden veranderd!"; fails=$((fails+1)); }
echo "----"; [ $fails -eq 0 ] && echo "ALLE DOELEN GESLAAGD" || echo "$fails doel(en) mislukt"
exit $fails
