#!/bin/bash
# Bouwt de DeSmuME-motor (DS) naar WebAssembly: docs/ds-core.js + docs/ds-core.wasm
# Bron: core/desmume (git clone https://github.com/libretro/desmume2015 core/desmume)
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"; cd "$ROOT"
EMSDK="${EMSDK_DIR:-$HOME/.cache/emsdk}"
source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
D=core/desmume/desmume
(cd "$D" && emmake make -f Makefile.libretro platform=emscripten -j10 >/dev/null)
em++ -O3 -fpermissive -w -I$D/src -I$D/src/libretro-common/include -I$D/src/libretro -c core/ds_glue.cpp -o build/ds_glue.o
cp $D/desmume2015_libretro_emscripten.bc build/libdesmume.a
em++ -O3 build/ds_glue.o build/libdesmume.a -o docs/ds-core.js \
  -sMODULARIZE=1 -sEXPORT_NAME=DsCore -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=128MB -sMAXIMUM_MEMORY=2GB \
  -sFORCE_FILESYSTEM=1 -sENVIRONMENT=web,worker,node -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAPU32,FS \
  -sEXPORTED_FUNCTIONS=_ds_alloc,_ds_free,_ds_load,_ds_set_joy,_ds_set_touch,_ds_run,_ds_fb,_ds_audio,_ds_audio_frames,_ds_state_save,_ds_state_ptr,_ds_state_load,_malloc,_free
ls -la docs/ds-core.*
