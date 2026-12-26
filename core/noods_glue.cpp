// Brug tussen de NooDS-motor (C++ core) en JavaScript (WebAssembly).
// Zelfde C-API als ds_glue.cpp zodat tv-app/index.html direct kan schakelen!
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <cstdio>
#include <vector>
#include "core.h"

#define W 256
#define H 384

static Core *core = nullptr;
static uint32_t fb[512 * 768];
static int16_t audioBuf[8192 * 2];
static int audioFrames = 0;
static int frameDrawn = 0;
static uint32_t prevJoy = 0;
static uint8_t *stateBuf = nullptr;
static size_t stateCap = 0;
int noods_frame_done = 0;

void noods_push_sample(int16_t l, int16_t r) {
    if (audioFrames < 8192) {
        audioBuf[audioFrames * 2] = l;
        audioBuf[audioFrames * 2 + 1] = r;
        audioFrames++;
    }
}

// Mapping van onze libretro-bitmask naar NooDS key index:
// Onze bits: B=0, Y=1, SELECT=2, START=3, UP=4, DOWN=5, LEFT=6, RIGHT=7, A=8, X=9, L=10, R=11
// NooDS keys: 0=A, 1=B, 2=SELECT, 3=START, 4=RIGHT, 5=LEFT, 6=UP, 7=DOWN, 8=R, 9=L, 10=X, 11=Y
static const int BIT_TO_NOODS[12] = {
    1,  // bit 0: B -> 1
    11, // bit 1: Y -> 11
    2,  // bit 2: SELECT -> 2
    3,  // bit 3: START -> 3
    6,  // bit 4: UP -> 6
    7,  // bit 5: DOWN -> 7
    5,  // bit 6: LEFT -> 5
    4,  // bit 7: RIGHT -> 4
    0,  // bit 8: A -> 0
    10, // bit 9: X -> 10
    9,  // bit 10: L -> 9
    8   // bit 11: R -> 8
};

extern "C" {

EMSCRIPTEN_KEEPALIVE uint8_t *ds_alloc(int n) { return (uint8_t *) malloc(n); }
EMSCRIPTEN_KEEPALIVE void ds_free(void *p) { free(p); }

EMSCRIPTEN_KEEPALIVE void ds_set_frameskip(int fs) {
    Settings::frameskip = fs;
}

EMSCRIPTEN_KEEPALIVE void ds_set_hires(int on) {
    Settings::highRes3D = on ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE int ds_fb_w(void) { return Settings::highRes3D ? 512 : 256; }
EMSCRIPTEN_KEEPALIVE int ds_fb_h(void) { return Settings::highRes3D ? 768 : 384; }

EMSCRIPTEN_KEEPALIVE int ds_cheats_reload(void) {
    if (!core) return 0;
    core->actionReplay.setPath("/g/spel.cht");
    return core->actionReplay.loadCheats() ? 1 : 0;
}

// De app bewaart DS-saves als .dsv (DeSmuME: ruwe save + staartje van 122 bytes).
// NooDS leest en schrijft de ruwe save (.sav). Deze twee functies vertalen dat.
static const char DSV_COOKIE[] = "|-DESMUME SAVE-|";
static std::vector<uint8_t> dsvTail; // staartje bewaren, zodat DeSmuME de save ook weer leest

static std::vector<uint8_t> readAll(const char *path) {
    std::vector<uint8_t> v;
    if (FILE *f = fopen(path, "rb")) {
        fseek(f, 0, SEEK_END); v.resize(ftell(f)); fseek(f, 0, SEEK_SET);
        if (!v.empty()) fread(v.data(), 1, v.size(), f);
        fclose(f);
    }
    return v;
}
static void writeAll(const char *path, const uint8_t *p, size_t n) {
    if (FILE *f = fopen(path, "wb")) { fwrite(p, 1, n, f); fclose(f); }
}
static void importSave() {
    remove("/g/spel.sav"); dsvTail.clear();
    std::vector<uint8_t> v = readAll("/g/spel.dsv");
    if (v.size() >= 122 && !memcmp(v.data() + v.size() - 16, DSV_COOKIE, 16)) {
        dsvTail.assign(v.end() - 122, v.end());
        v.resize(v.size() - 122);
    }
    for (uint8_t b : v) if (b != 0xFF) { writeAll("/g/spel.sav", v.data(), v.size()); return; }
    // Nog geen save: Pokémon gen 4 en 5 hebben allemaal 512 KB. Meteen goed neerzetten in plaats van laten raden.
    char id[4] = {};
    if (FILE *f = fopen("/g/spel.nds", "rb")) { fseek(f, 0x0C, SEEK_SET); fread(id, 1, 3, f); fclose(f); }
    for (const char *k : { "ADA", "APA", "CPU", "IPK", "IPG", "IRB", "IRA", "IRE", "IRD" })
        if (!strcmp(id, k)) { std::vector<uint8_t> leeg(524288, 0xFF); writeAll("/g/spel.sav", leeg.data(), leeg.size()); return; }
}
// Schrijft de save uit het spel naar /g/spel.dsv. Geeft de grootte terug (0 = nog geen save).
EMSCRIPTEN_KEEPALIVE int ds_sav_flush(void) {
    if (!core) return 0;
    core->cartridgeNds.writeSave();
    std::vector<uint8_t> v = readAll("/g/spel.sav");
    bool leeg = true;
    for (uint8_t b : v) if (b != 0xFF) { leeg = false; break; }
    if (leeg) return 0;
    size_t n = v.size();
    if (dsvTail.size() == 122 && n == 524288) v.insert(v.end(), dsvTail.begin(), dsvTail.end());
    writeAll("/g/spel.dsv", v.data(), v.size());
    return (int) n;
}

EMSCRIPTEN_KEEPALIVE int ds_load(void) {
    if (core) { delete core; core = nullptr; }
    Settings::directBoot = 1;
    Settings::romInRam = 0; // MEMFS staat al in RAM -> bespaart 128 MB op 32-bit TV!
    Settings::fpsLimiter = 0;
    Settings::frameskip = 1;
    Settings::threaded2D = 0;
    Settings::threaded3D = 0;
    Settings::highRes3D = 0;
    Settings::screenGhost = 0;
    Settings::emulateAudio = 1;
    Settings::audio16Bit = 1;
    Settings::savesFolder = 0;
    Settings::statesFolder = 0;
    Settings::cheatsFolder = 0;
    Settings::screenFilter = 0;
    Settings::dsiMode = 0;
    Settings::arm7Hle = 0; // Echte ARM7 nodig voor Pokémon HeartGold geluid!
    importSave();
    try {
        core = new Core("/g/spel.nds");
        prevJoy = 0;
        return 1;
    } catch (...) {
        core = nullptr;
        return 0;
    }
}

EMSCRIPTEN_KEEPALIVE void ds_set_joy(uint32_t j) {
    if (!core || j == prevJoy) return;
    uint32_t diff = j ^ prevJoy;
    for (int b = 0; b < 12; b++) {
        if (diff & (1u << b)) {
            if (j & (1u << b)) core->input.pressKey(BIT_TO_NOODS[b]);
            else core->input.releaseKey(BIT_TO_NOODS[b]);
        }
    }
    prevJoy = j;
}

EMSCRIPTEN_KEEPALIVE void ds_set_touch(int x, int y, int on) {
    if (!core) return;
    if (on) {
        if (x < 0) x = 0; else if (x > 255) x = 255;
        if (y < 0) y = 0; else if (y > 191) y = 191;
        core->spi.setTouch(x, y);
        core->input.pressScreen();
    } else {
        core->spi.clearTouch();
        core->input.releaseScreen();
    }
}

EMSCRIPTEN_KEEPALIVE void ds_run(void) {
    if (!core) return;
    audioFrames = 0;
    frameDrawn = 0;
    noods_frame_done = 0;
    // runCore stopt ook tussendoor (als een processor gaat slapen): doorgaan tot het beeld echt af is.
    int guard = 0;
    while (!noods_frame_done && guard++ < 2000000) {
        core->runCore();
    }
    if (core->gpu.getFrame(fb, false)) {
        frameDrawn = 1;
    }
}

EMSCRIPTEN_KEEPALIVE int ds_frame_drawn(void) { return frameDrawn; }
EMSCRIPTEN_KEEPALIVE uint32_t *ds_fb(void) { return fb; }
EMSCRIPTEN_KEEPALIVE int16_t *ds_audio(void) { return audioBuf; }
EMSCRIPTEN_KEEPALIVE int ds_audio_frames(void) { return audioFrames; }

// Volledige stand (alle onderdelen van de DS) via de eigen functies van NooDS; begint met "NOOD".
EMSCRIPTEN_KEEPALIVE int ds_state_save(void) {
    if (!core) return 0;
    core->saveStates.setPath("/g/state.tmp", false);
    if (!core->saveStates.saveState()) return 0;
    std::vector<uint8_t> v = readAll("/g/state.tmp");
    remove("/g/state.tmp");
    if (v.size() < 1000000) return 0; // nooit een onvolledige stand teruggeven
    if (v.size() > stateCap) { free(stateBuf); stateBuf = (uint8_t *) malloc(v.size()); stateCap = v.size(); }
    memcpy(stateBuf, v.data(), v.size());
    return (int) v.size();
}

EMSCRIPTEN_KEEPALIVE uint8_t *ds_state_ptr(void) { return stateBuf; }

EMSCRIPTEN_KEEPALIVE int ds_state_load(uint8_t *data, int len) {
    if (!core || !data || len < 1000000) return 0; // te klein: kapotte stand, start dan vanaf de save
    writeAll("/g/state.tmp", data, (size_t) len);
    core->saveStates.setPath("/g/state.tmp", false);
    int ok = core->saveStates.checkState() == STATE_SUCCESS && core->saveStates.loadState();
    remove("/g/state.tmp");
    prevJoy = 0;
    return ok;
}

EMSCRIPTEN_KEEPALIVE int ds_read_ram(uint32_t addr, uint8_t *dst, int len) {
    if (!core || !dst || len <= 0 || len > 65536) return 0;
    if (addr < 0x02000000u || addr >= 0x02400000u) return 0;
    if ((uint32_t)len > 0x02400000u - addr) return 0;
    for (int i = 0; i < len; i++) dst[i] = core->memory.read<uint8_t>(0, addr + (uint32_t)i);
    return len;
}

}
