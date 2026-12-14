#!/bin/bash
# Bouwt de mGBA-motor naar WebAssembly: docs/gba-core.js + docs/gba-core.wasm
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"; cd "$ROOT"
EMSDK="${EMSDK_DIR:-$HOME/.cache/emsdk}"
source "$EMSDK/emsdk_env.sh" >/dev/null 2>&1
M=core/mgba; O=build/wasm-obj; mkdir -p "$O"
S=()
for f in arm.c decoder-arm.c decoder.c decoder-thumb.c isa-arm.c isa-thumb.c; do S+=("$M/src/arm/$f"); done
for f in ../gb/audio.c audio.c bios.c cart/ereader.c cart/gpio.c cart/matrix.c cart/vfame.c cheats.c cheats/codebreaker.c cheats/gameshark.c cheats/parv3.c core.c dma.c gba.c hle-bios.c input.c io.c memory.c overrides.c renderers/cache-set.c renderers/common.c renderers/software-bg.c renderers/software-mode0.c renderers/software-obj.c renderers/video-software.c savedata.c serialize.c sharkport.c sio.c sio/gbp.c sio/joybus.c timer.c video.c extra/audio-mixer.c; do S+=("$M/src/gba/$f"); done
for f in bitmap-cache.c cache-set.c cheats.c config.c core.c directories.c input.c interface.c library.c lockstep.c log.c map-cache.c mem-search.c rewind.c serialize.c sync.c thread.c tile-cache.c timing.c; do S+=("$M/src/core/$f"); done
for f in circle-buffer.c configuration.c crc32.c formatting.c gbk-table.c hash.c string.c table.c vfs.c convolve.c elf-read.c export.c patch.c patch-fast.c patch-ips.c patch-ups.c png-io.c ring-fifo.c text-codec.c vfs/vfs-mem.c vfs/vfs-fifo.c vfs/vfs-fd.c vfs/vfs-dirent.c; do S+=("$M/src/util/$f"); done
for f in "$M"/src/platform/posix/*.c "$M"/src/third-party/inih/*.c "$M"/src/third-party/blip_buf/blip_buf.c "$M"/src/platform/libretro/libretro.c core/gen/version.c core/web_glue.c; do S+=("$f"); done
CF=(-O3 -std=gnu11 -w -D__LIBRETRO__ -DCOLOR_16_BIT -DCOLOR_5_6_5 -DDISABLE_THREADING -DMGBA_STANDALONE -DMINIMAL_CORE=2 -DM_CORE_GBA -DHAVE_STRDUP -DHAVE_LOCALTIME_R
  -Icore/gen-web -DHAVE_LOCALE -I$M/include -I$M/src -I$M/src/platform/libretro -I$M/src/third-party/inih -I$M/src/third-party/blip_buf)
OBJS=(); i=0
for s in "${S[@]}"; do i=$((i+1)); o="$O/$i-$(basename "$s" .c).o"; OBJS+=("$o")
  if [ ! -f "$o" ] || [ "$s" -nt "$o" ]; then emcc "${CF[@]}" -c "$s" -o "$o" & fi
  (( i % 8 == 0 )) && wait
done; wait
emcc -O3 "${OBJS[@]}" -o docs/gba-core.js -sMODULARIZE=1 -sEXPORT_NAME=GbaCore -sALLOW_MEMORY_GROWTH=1 -sINITIAL_MEMORY=64MB \
  -sENVIRONMENT=web,worker,node -sEXPORTED_RUNTIME_METHODS=HEAPU8,HEAP16,HEAPU32 \
  -sEXPORTED_FUNCTIONS=_gs_alloc,_gs_free,_gs_load,_gs_set_joy,_gs_run,_gs_fb,_gs_audio,_gs_audio_frames,_gs_sav,_gs_sav_size,_gs_sav_cap,_gs_state_save,_gs_state_ptr,_gs_state_load,_gs_cheat_reset,_gs_cheat_set,_malloc,_free
ls -la docs/gba-core.*
