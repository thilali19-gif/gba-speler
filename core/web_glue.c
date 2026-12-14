// Brug tussen de mGBA-motor (libretro-API) en JavaScript.
#include <emscripten/emscripten.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include "libretro.h"

static uint32_t fb[240 * 160]; // RGBA voor canvas
static int16_t audioBuf[8192 * 2];
static int audioFrames;
static uint32_t joy;
static uint8_t* rom;
static uint8_t* stateBuf;
static size_t stateCap;
static uint32_t lut[65536];

static void cb_video(const void* data, unsigned w, unsigned h, size_t pitch) {
	if (!data || w != 240 || h != 160) return;
	for (unsigned y = 0; y < h; y++) {
		const uint16_t* row = (const uint16_t*) ((const uint8_t*) data + y * pitch);
		for (unsigned x = 0; x < w; x++) fb[y * 240 + x] = lut[row[x]];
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
	if (port || dev != RETRO_DEVICE_JOYPAD) return 0;
	if (id == RETRO_DEVICE_ID_JOYPAD_MASK) return (int16_t) joy;
	return (joy >> id) & 1;
}
static bool cb_env(unsigned cmd, void* data) {
	switch (cmd) {
	case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY:
	case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY: *(const char**) data = "/"; return true;
	case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: return *(enum retro_pixel_format*) data == RETRO_PIXEL_FORMAT_RGB565;
	case RETRO_ENVIRONMENT_GET_INPUT_BITMASKS: return true;
	default: return false;
	}
}

EMSCRIPTEN_KEEPALIVE uint8_t* gs_alloc(int n) { return malloc(n); }
EMSCRIPTEN_KEEPALIVE void gs_free(void* p) { free(p); }

// rom moet met gs_alloc gemaakt zijn; de motor bewaart hem.
EMSCRIPTEN_KEEPALIVE int gs_load(uint8_t* data, int len) {
	for (int c = 0; c < 65536; c++) {
		int r = (c >> 11) & 31, g = (c >> 5) & 63, b = c & 31;
		r = (r << 3) | (r >> 2); g = (g << 2) | (g >> 4); b = (b << 3) | (b >> 2);
		lut[c] = 0xFF000000u | (b << 16) | (g << 8) | r;
	}
	rom = data;
	retro_set_environment(cb_env);
	retro_set_video_refresh(cb_video);
	retro_set_audio_sample(cb_audio);
	retro_set_audio_sample_batch(cb_audio_batch);
	retro_set_input_poll(cb_poll);
	retro_set_input_state(cb_input);
	retro_init();
	struct retro_game_info info = { .path = "spel.gba", .data = data, .size = (size_t) len };
	return retro_load_game(&info) ? 1 : 0;
}

EMSCRIPTEN_KEEPALIVE void gs_set_joy(uint32_t j) { joy = j; }
EMSCRIPTEN_KEEPALIVE void gs_run(void) { audioFrames = 0; retro_run(); }
EMSCRIPTEN_KEEPALIVE uint32_t* gs_fb(void) { return fb; }
EMSCRIPTEN_KEEPALIVE int16_t* gs_audio(void) { return audioBuf; }
EMSCRIPTEN_KEEPALIVE int gs_audio_frames(void) { return audioFrames; }

EMSCRIPTEN_KEEPALIVE uint8_t* gs_sav(void) { return retro_get_memory_data(RETRO_MEMORY_SAVE_RAM); }
EMSCRIPTEN_KEEPALIVE int gs_sav_size(void) { return (int) retro_get_memory_size(RETRO_MEMORY_SAVE_RAM); }
// Ruimte in het save-geheugen (128 KB) om een bestaande save in te zetten vóór het eerste frame.
EMSCRIPTEN_KEEPALIVE int gs_sav_cap(void) { return 0x20000; }

EMSCRIPTEN_KEEPALIVE int gs_state_save(void) {
	size_t n = retro_serialize_size();
	if (n > stateCap) { free(stateBuf); stateBuf = malloc(n); stateCap = n; }
	return retro_serialize(stateBuf, n) ? (int) n : 0;
}
EMSCRIPTEN_KEEPALIVE uint8_t* gs_state_ptr(void) { return stateBuf; }
EMSCRIPTEN_KEEPALIVE int gs_state_load(uint8_t* data, int len) { return retro_unserialize(data, (size_t) len) ? 1 : 0; }
EMSCRIPTEN_KEEPALIVE void gs_cheat_reset(void) { retro_cheat_reset(); }
EMSCRIPTEN_KEEPALIVE void gs_cheat_set(int idx, int on, const char* code) { retro_cheat_set((unsigned) idx, on != 0, code); }
