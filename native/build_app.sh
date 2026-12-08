#!/bin/bash
# Bouwt "GBA Speler.app" (motor + venster + meegeleverde SDL3) en de testprogramma's.
set -e
ROOT="$(cd "$(dirname "$0")" && pwd)"; cd "$ROOT"
[ -f build/libmgbacore.a ] || ./build_core.sh
M=vendor/mgba/src/platform/libretro
SDL=/opt/homebrew/opt/sdl3
CF=(-O2 -flto=thin -std=gnu11 -Wall -Wno-unused-function -I$M -Isrc)
clang "${CF[@]}" src/emu.c src/tests.c build/libmgbacore.a -o build/gbaspeler-test
APP="build/GBA Speler.app"; rm -rf "$APP"; mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Frameworks" "$APP/Contents/Resources"
clang "${CF[@]}" -I$SDL/include src/emu.c src/app.c build/libmgbacore.a -L$SDL/lib -lSDL3 -Wl,-rpath,@executable_path/../Frameworks -o "$APP/Contents/MacOS/GBA Speler"
cp "$SDL/lib/libSDL3.0.dylib" "$APP/Contents/Frameworks/"; chmod u+w "$APP/Contents/Frameworks/libSDL3.0.dylib"
install_name_tool -id @rpath/libSDL3.0.dylib "$APP/Contents/Frameworks/libSDL3.0.dylib"
install_name_tool -change "$SDL/lib/libSDL3.0.dylib" @rpath/libSDL3.0.dylib "$APP/Contents/MacOS/GBA Speler"
cat > "$APP/Contents/Info.plist" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleName</key><string>GBA Speler</string>
<key>CFBundleDisplayName</key><string>GBA Speler</string>
<key>CFBundleExecutable</key><string>GBA Speler</string>
<key>CFBundleIdentifier</key><string>local.gbaspeler</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleShortVersionString</key><string>1.0</string>
<key>CFBundleVersion</key><string>1</string>
<key>LSMinimumSystemVersion</key><string>13.0</string>
<key>NSHighResolutionCapable</key><true/>
<key>LSApplicationCategoryType</key><string>public.app-category.games</string>
</dict></plist>
PL
codesign --force --deep -s - "$APP"
echo "Klaar: $APP"
