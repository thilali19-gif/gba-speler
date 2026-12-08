#!/bin/bash
# Bouwt de mGBA-motor (libretro-variant) als statische bibliotheek.
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"
M="$ROOT/vendor/mgba"; O="$ROOT/build/obj"; mkdir -p "$O"
SRCS=()
for f in arm.c decoder-arm.c decoder.c decoder-thumb.c isa-arm.c isa-thumb.c; do SRCS+=("$M/src/arm/$f"); done
for f in ../gb/audio.c audio.c bios.c cart/ereader.c cart/gpio.c cart/matrix.c cart/vfame.c cheats.c cheats/codebreaker.c cheats/gameshark.c cheats/parv3.c core.c dma.c gba.c hle-bios.c input.c io.c memory.c overrides.c renderers/cache-set.c renderers/common.c renderers/software-bg.c renderers/software-mode0.c renderers/software-obj.c renderers/video-software.c savedata.c serialize.c sharkport.c sio.c sio/gbp.c sio/joybus.c timer.c video.c extra/audio-mixer.c; do SRCS+=("$M/src/gba/$f"); done
for f in bitmap-cache.c cache-set.c cheats.c config.c core.c directories.c input.c interface.c library.c lockstep.c log.c map-cache.c mem-search.c rewind.c serialize.c sync.c thread.c tile-cache.c timing.c; do SRCS+=("$M/src/core/$f"); done
for f in circle-buffer.c configuration.c crc32.c formatting.c gbk-table.c hash.c string.c table.c vfs.c convolve.c elf-read.c export.c patch.c patch-fast.c patch-ips.c patch-ups.c png-io.c ring-fifo.c text-codec.c vfs/vfs-mem.c vfs/vfs-fifo.c vfs/vfs-fd.c vfs/vfs-dirent.c; do SRCS+=("$M/src/util/$f"); done
for f in "$M"/src/platform/posix/*.c "$M"/src/third-party/inih/*.c "$M"/src/third-party/blip_buf/blip_buf.c "$M"/src/platform/libretro/libretro.c "$ROOT/build/gen/version.c"; do SRCS+=("$f"); done
CFLAGS=(-O3 -flto=thin -std=gnu11 -fPIC -w -D__LIBRETRO__ -DCOLOR_16_BIT -DCOLOR_5_6_5 -DDISABLE_THREADING -DMGBA_STANDALONE -DMINIMAL_CORE=2 -DM_CORE_GBA -DHAVE_LOCALTIME_R -DHAVE_STRDUP -DHAVE_STRLCPY -DHAVE_XLOCALE -DHAVE_STRTOF_L
  -I"$ROOT/build/gen" -I"$M/include" -I"$M/src" -I"$M/src/platform/libretro" -I"$M/src/third-party/inih" -I"$M/src/third-party/blip_buf")
OBJS=(); i=0
for s in "${SRCS[@]}"; do i=$((i+1)); o="$O/$i-$(basename "$s" .c).o"; OBJS+=("$o")
  if [ ! -f "$o" ] || [ "$s" -nt "$o" ]; then clang "${CFLAGS[@]}" -c "$s" -o "$o" & fi
  (( i % 10 == 0 )) && wait
done; wait
rm -f "$ROOT/build/libmgbacore.a"; ar rcs "$ROOT/build/libmgbacore.a" "${OBJS[@]}"
echo "OK: $(ls -la "$ROOT/build/libmgbacore.a")"
