#!/bin/bash
# Maakt het Samsung-tv-pakket (tv-app/build/Games.wgt).
#   ./build_tv.sh              alleen inpakken
#   ./build_tv.sh installeer   inpakken, op de tv zetten en starten (tv moet aan staan)
set -e; ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"; TV="${TV_IP:-192.168.1.163}"; APP=TarikGames.Speler
export PATH="$HOME/tizen-studio/tools/ide/bin:$HOME/tizen-studio/tools:$HOME/tizen-studio/jdk/Contents/Home/bin:$PATH"
SRC=tv-app/build/src; rm -rf "$SRC"; mkdir -p "$SRC"
cp -R tv-app/{config.xml,index.html,icon.png,qr.js,mqtt-lite.js,gba-core.js,gba-core.wasm,ds-core.js,ds-core.wasm,covers,roms} "$SRC/"
tizen package -t wgt -s tv-home -o "$ROOT/tv-app/build" -- "$ROOT/$SRC"
ls -la tv-app/build/Games.wgt
if [ "$1" = installeer ]; then
  sdb connect "$TV"; tizen install -n Games.wgt -s "$TV:26101" -- "$ROOT/tv-app/build"; tizen run -p $APP -s "$TV:26101"
fi
