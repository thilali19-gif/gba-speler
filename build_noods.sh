#!/bin/bash
# Bouwt de NooDS-motor (DS) naar WebAssembly.
#   docs/noods-core.js + .wasm   = web-app (Mac, iPhone)
#   tv-app/ds-core.js + .wasm    = Samsung-tv (zelfde motor, in het oude WASM 1.0-formaat)
# Bron: https://github.com/Hydr8gon/NooDS (GPL-3.0) op vaste versie + core/noods.patch
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"; cd "$ROOT"
EMSDK="${EMSDK_DIR:-$HOME/.cache/emsdk}"; REV=4cb1439
if [ ! -d "$EMSDK" ]; then git clone https://github.com/emscripten-core/emsdk "$EMSDK"; (cd "$EMSDK" && ./emsdk install latest && ./emsdk activate latest); fi
source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
if [ ! -d core/noods ]; then git clone https://github.com/Hydr8gon/NooDS core/noods; (cd core/noods && git checkout -q $REV && git apply ../noods.patch); fi
N=core/noods/src/core; O=build/noods-obj2; mkdir -p "$O"
# Is er een .h-bestand veranderd? Dan alles opnieuw bouwen.
if [ -n "$(find "$N" -name "*.h" -newer "$O/.klaar" 2>/dev/null)" ]; then rm -f "$O"/*.o; fi
FLAGS="-O3 -flto -std=c++17 -w -DNDEBUG -include cstdlib -I$N"
OBJS=(); i=0
for s in $(find "$N" -name "*.cpp" | sort) core/noods_glue.cpp; do
  o="$O/$(echo "${s#core/}" | tr '/' '_').o"; OBJS+=("$o"); i=$((i+1))
  if [ ! -f "$o" ] || [ "$s" -nt "$o" ]; then em++ $FLAGS -c "$s" -o "$o" & fi
  (( i % 8 == 0 )) && wait
done; wait
EXP=_ds_alloc,_ds_free,_ds_load,_ds_set_joy,_ds_set_touch,_ds_set_frameskip,_ds_set_hires,_ds_fb_w,_ds_fb_h,_ds_cheats_reload,_ds_run,_ds_frame_drawn,_ds_fb,_ds_audio,_ds_audio_frames,_ds_state_save,_ds_state_ptr,_ds_state_load,_ds_sav_flush,_ds_read_ram,_malloc,_free
LINK="-sMODULARIZE=1 -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=32MB -sFORCE_FILESYSTEM=1 -sENVIRONMENT=web,worker,node -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAPU32,FS -sEXPORTED_FUNCTIONS=$EXP"
em++ -O3 -flto "${OBJS[@]}" -o docs/noods-core.js -sEXPORT_NAME=NoodsCore -sMAXIMUM_MEMORY=2GB $LINK
em++ -O3 -flto "${OBJS[@]}" -o tv-app/ds-core.js -sEXPORT_NAME=DsCore -sMAXIMUM_MEMORY=256MB -sMIN_CHROME_VERSION=85 -sINCOMING_MODULE_JS_API=wasmBinary,print,printErr $LINK
W="$EMSDK/upstream/bin/wasm-opt"
"$W" --mvp-features --enable-mutable-globals --enable-sign-ext --enable-nontrapping-float-to-int --enable-bulk-memory \
  --signext-lowering --llvm-nontrapping-fptoint-lowering --llvm-memory-copy-fill-lowering -O3 tv-app/ds-core.wasm -o tv-app/tmp.wasm && mv tv-app/tmp.wasm tv-app/ds-core.wasm
"$W" --mvp-features tv-app/ds-core.wasm -o /dev/null && echo "tv-formaat in orde"
touch "$O/.klaar"
ls -la docs/noods-core.* tv-app/ds-core.*
