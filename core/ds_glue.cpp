// Brug tussen de DeSmuME-motor (libretro-API) en JavaScript.
// Het spel en de save staan als bestand in het geheugen-bestandssysteem (/g/spel.nds, /g/spel.dsv).
#include <emscripten/emscripten.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "libretro.h"
#include "emufile.h"
#include "saves.h"

#define W 256
#define H 384
static uint32_t fb[W * H]; // RGBA voor canvas (boven- en onderscherm onder elkaar)
static int16_t audioBuf[8192 * 2];
static int audioFrames;
static uint32_t joy;
static int touchX, touchY, touchOn;
static uint8_t* stateBuf;
static size_t stateCap;
static uint32_t lut[65536];
static int frameDrawn;

static void cb_video(const void* data, unsigned w, unsigned h, size_t pitch) {
	if (!data || w != W || h != H) return;
	frameDrawn = 1;
	for (unsigned y = 0; y < h; y++) {
		const uint16_t* row = (const uint16_t*) ((const uint8_t*) data + y * pitch);
		for (unsigned x = 0; x < w; x++) fb[y * W + x] = lut[row[x]];
	}
}
static size_t cb_audio_batch(const int16_t* d, size_t n) {
	size_t room = 8192 - audioFrames;
	if (n > room) n = room;
	memcpy(audioBuf + audioFrames * 2, d, n * 4);
	audioFrames += n;
	return n;
}
static void cb_audio(int16_t l, int16_t r) { int16_t s[2] = { l, r }; cb_audio_batch(s, 1); }
static void cb_poll(void) {}
static int16_t cb_input(unsigned port, unsigned dev, unsigned idx, unsigned id) {
	(void) idx;
	if (port) return 0;
	if (dev == RETRO_DEVICE_JOYPAD) return (joy >> id) & 1;
	if (dev == RETRO_DEVICE_POINTER) {
		// libretro: -32767..32767 over het hele beeld (256x384); onderscherm is y 192..383
		if (id == RETRO_DEVICE_ID_POINTER_PRESSED) return touchOn;
		if (id == RETRO_DEVICE_ID_POINTER_X) return (int16_t) (touchX * 65534 / W - 32767);
		if (id == RETRO_DEVICE_ID_POINTER_Y) return (int16_t) ((touchY + 192) * 65534 / H - 32767);
	}
	return 0;
}
static bool cb_env(unsigned cmd, void* data) {
	switch (cmd) {
	case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
	case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY: *(const char**) data = "/g"; return true;
	case RETRO_ENVIRONMENT_GET_VARIABLE: { // instellingen: aanraken aan (vinger/muis = DS-pen)
		struct retro_variable* v = (struct retro_variable*) data;
		if (!strcmp(v->key, "desmume_pointer_mouse")) { v->value = "enabled"; return true; }
		if (!strcmp(v->key, "desmume_pointer_type")) { v->value = "touch"; return true; }
		if (!strcmp(v->key, "desmume_pointer_colour")) { v->value = "none"; return true; }
#ifdef TV_FAST
		if (!strcmp(v->key, "desmume_advanced_timing")) { v->value = "disabled"; return true; }
		if (!strcmp(v->key, "desmume_frameskip")) { v->value = "2"; return true; }
		if (!strcmp(v->key, "desmume_gfx_edgemark")) { v->value = "disabled"; return true; }
		if (!strcmp(v->key, "desmume_gfx_linehack")) { v->value = "disabled"; return true; }
#endif
		return false;
	}
	case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: return *(enum retro_pixel_format*) data == RETRO_PIXEL_FORMAT_RGB565;
	default: return false;
	}
}

extern "C" {
EMSCRIPTEN_KEEPALIVE uint8_t* ds_alloc(int n) { return (uint8_t*) malloc(n); }
EMSCRIPTEN_KEEPALIVE void ds_free(void* p) { free(p); }

// Laad het spel dat JavaScript in /g/spel.nds heeft gezet.
EMSCRIPTEN_KEEPALIVE int ds_load(void) {
	for (int c = 0; c < 65536; c++) {
		int r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
		r = (r << 3) | (r >> 2); g = (g << 2) | (g >> 4); b = (b << 3) | (b >> 2);
		lut[c] = 0xFF000000u | (b << 16) | (g << 8) | r;
	}
	retro_set_environment(cb_env);
	retro_set_video_refresh(cb_video);
	retro_set_audio_sample(cb_audio);
	retro_set_audio_sample_batch(cb_audio_batch);
	retro_set_input_poll(cb_poll);
	retro_set_input_state(cb_input);
	retro_init();
	struct retro_game_info info = { "/g/spel.nds", NULL, 0, NULL };
	return retro_load_game(&info) ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE void ds_set_joy(uint32_t j) { joy = j; }
EMSCRIPTEN_KEEPALIVE void ds_set_touch(int x, int y, int on) { touchX = x; touchY = y; touchOn = on; }
EMSCRIPTEN_KEEPALIVE void ds_run(void) { audioFrames = 0; frameDrawn = 0; retro_run(); }
EMSCRIPTEN_KEEPALIVE int ds_frame_drawn(void) { return frameDrawn; }
EMSCRIPTEN_KEEPALIVE uint32_t* ds_fb(void) { return fb; }
EMSCRIPTEN_KEEPALIVE int16_t* ds_audio(void) { return audioBuf; }
EMSCRIPTEN_KEEPALIVE int ds_audio_frames(void) { return audioFrames; }

EMSCRIPTEN_KEEPALIVE int ds_state_save(void) {
	EMUFILE_MEMORY st;
	if (!savestate_save(&st)) return 0;
	size_t n = st.size();
	if (n > stateCap) { free(stateBuf); stateBuf = (uint8_t*) malloc(n); stateCap = n; }
	memcpy(stateBuf, st.buf(), n);
	return (int) n;
}
EMSCRIPTEN_KEEPALIVE uint8_t* ds_state_ptr(void) { return stateBuf; }
EMSCRIPTEN_KEEPALIVE int ds_state_load(uint8_t* data, int len) { return retro_unserialize(data, (size_t) len) ? 1 : 0; }
}
