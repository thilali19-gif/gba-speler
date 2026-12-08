// GBA Speler - venster, geluid, toetsenbord en controller (SDL3).
#include "emu.h"
#include "libretro.h"

#include <SDL3/SDL.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static SDL_Window* win;
static SDL_Renderer* ren;
static SDL_Texture* tex[FILT_COUNT];
static SDL_AudioStream* audio;
static SDL_Gamepad* pad;
static uint32_t* outBuf;

static int filter = FILT_COLOR;
static int turboIdx = 2; // 2x 4x 8x 16x
static const int turboLevels[4] = { 2, 4, 8, 16 };
static bool turboToggle, paused, showHelp, fullscreen;
static char osd[128];
static uint64_t osdUntil;
static char settingsPath[1200];

static const char* HELP[] = {
	"TOETSEN",
	"",
	"Pijltjes  lopen         X  = A      Z = B",
	"Enter     Start         Backspace = Select",
	"A / S     L / R",
	"",
	"Spatie    snel (vasthouden)   T  snel aan/uit",
	"1 2 3 4   snelheid 2x 4x 8x 16x",
	"R         terugspoelen (vasthouden)",
	"F1-F4     opslaan in slot 1-4",
	"F5-F8     laden uit slot 1-4",
	"G  beeldstand   F  volledig scherm   P  pauze",
	"H  deze hulp    Esc  opslaan en stoppen",
	"",
	"Controller: A/B, Start/Select, L/R,",
	"rechter trekker = snel, linker trekker = terug",
	NULL
};

static void say(const char* fmt, ...) {
	va_list ap;
	va_start(ap, fmt);
	vsnprintf(osd, sizeof osd, fmt, ap);
	va_end(ap);
	osdUntil = SDL_GetTicks() + 2000;
}

static void load_settings(void) {
	FILE* f = fopen(settingsPath, "r");
	if (!f) return;
	int a, b;
	if (fscanf(f, "beeldstand=%d\nturbo=%d", &a, &b) == 2) {
		if (a >= 0 && a < FILT_COUNT) filter = a;
		if (b >= 0 && b < 4) turboIdx = b;
	}
	fclose(f);
}

static void save_settings(void) {
	FILE* f = fopen(settingsPath, "w");
	if (!f) return;
	fprintf(f, "beeldstand=%d\nturbo=%d\n", filter, turboIdx);
	fclose(f);
}

static uint32_t read_input(void) {
	const bool* k = SDL_GetKeyboardState(NULL);
	uint32_t j = 0;
#define B(id) (1u << RETRO_DEVICE_ID_JOYPAD_##id)
	if (k[SDL_SCANCODE_UP]) j |= B(UP);
	if (k[SDL_SCANCODE_DOWN]) j |= B(DOWN);
	if (k[SDL_SCANCODE_LEFT]) j |= B(LEFT);
	if (k[SDL_SCANCODE_RIGHT]) j |= B(RIGHT);
	if (k[SDL_SCANCODE_X]) j |= B(A);
	if (k[SDL_SCANCODE_Z]) j |= B(B);
	if (k[SDL_SCANCODE_RETURN]) j |= B(START);
	if (k[SDL_SCANCODE_BACKSPACE] || k[SDL_SCANCODE_RSHIFT]) j |= B(SELECT);
	if (k[SDL_SCANCODE_A]) j |= B(L);
	if (k[SDL_SCANCODE_S]) j |= B(R);
	if (pad) {
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_SOUTH)) j |= B(A);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_EAST)) j |= B(B);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_WEST)) j |= B(B);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_START)) j |= B(START);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_BACK)) j |= B(SELECT);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_LEFT_SHOULDER)) j |= B(L);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_RIGHT_SHOULDER)) j |= B(R);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_DPAD_UP)) j |= B(UP);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_DPAD_DOWN)) j |= B(DOWN);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_DPAD_LEFT)) j |= B(LEFT);
		if (SDL_GetGamepadButton(pad, SDL_GAMEPAD_BUTTON_DPAD_RIGHT)) j |= B(RIGHT);
		int ax = SDL_GetGamepadAxis(pad, SDL_GAMEPAD_AXIS_LEFTX), ay = SDL_GetGamepadAxis(pad, SDL_GAMEPAD_AXIS_LEFTY);
		if (ax < -16000) j |= B(LEFT);
		if (ax > 16000) j |= B(RIGHT);
		if (ay < -16000) j |= B(UP);
		if (ay > 16000) j |= B(DOWN);
	}
#undef B
	return j;
}

static bool pad_trigger(SDL_GamepadAxis a) { return pad && SDL_GetGamepadAxis(pad, a) > 12000; }

static void render(void) {
	int W, H;
	SDL_GetCurrentRenderOutputSize(ren, &W, &H);
	SDL_SetRenderDrawColor(ren, 0, 0, 0, 255);
	SDL_RenderClear(ren);

	int s = filt_scale(filter);
	filt_apply(filter, outBuf);
	SDL_UpdateTexture(tex[filter], NULL, outBuf, GBA_W * s * 4);
	float sc = SDL_min((float) W / GBA_W, (float) H / GBA_H);
	if (filter != FILT_SMOOTH && sc >= 1) sc = SDL_floorf(sc); // scherpe pixels: hele vergroting
	SDL_FRect dst = { (W - GBA_W * sc) / 2, (H - GBA_H * sc) / 2, GBA_W * sc, GBA_H * sc };
	SDL_RenderTexture(ren, tex[filter], NULL, &dst);

	float ts = SDL_max(1.0f, SDL_floorf(H / 300.0f));
	SDL_SetRenderScale(ren, ts, ts);
	SDL_SetRenderDrawBlendMode(ren, SDL_BLENDMODE_BLEND);
	if (showHelp) {
		int lines = 0; size_t wmax = 0;
		for (; HELP[lines]; lines++) wmax = SDL_max(wmax, strlen(HELP[lines]));
		SDL_FRect box = { 8, 8, 8.0f * wmax + 16, 12.0f * lines + 12 };
		SDL_SetRenderDrawColor(ren, 0, 0, 0, 225);
		SDL_RenderFillRect(ren, &box);
		SDL_SetRenderDrawColor(ren, 255, 255, 255, 255);
		for (int i = 0; HELP[i]; i++) SDL_RenderDebugText(ren, 16, 14 + i * 12.0f, HELP[i]);
	}
	if (SDL_GetTicks() < osdUntil || paused) {
		const char* m = paused ? "PAUZE  (P = verder)" : osd;
		SDL_FRect box = { 8, H / ts - 26, 8.0f * strlen(m) + 12, 18 };
		SDL_SetRenderDrawColor(ren, 0, 0, 0, 190);
		SDL_RenderFillRect(ren, &box);
		SDL_SetRenderDrawColor(ren, 255, 240, 120, 255);
		SDL_RenderDebugText(ren, 14, H / ts - 21, m);
	}
	SDL_SetRenderScale(ren, 1, 1);
	SDL_RenderPresent(ren);
}

static void push_audio(bool play) {
	if (audio && play && emu_audio_frames) {
		SDL_PutAudioStreamData(audio, emu_audio, (int) emu_audio_frames * 4);
		// Kleine snelheidsbijsturing houdt het geluid zonder haperen in de pas met het beeld.
		const float target = 4 * 549 * 4;
		float q = (float) SDL_GetAudioStreamQueued(audio);
		if (q > target * 3) SDL_ClearAudioStream(audio);
		float ratio = 1.0f + 0.005f * (q - target) / target;
		SDL_SetAudioStreamFrequencyRatio(audio, SDL_clamp(ratio, 0.995f, 1.005f));
	}
	emu_audio_frames = 0;
}

static void slot(int n, bool save) {
	char p[1200];
	emu_slot_path(n, p, sizeof p);
	if (save) say(emu_save_state_file(p) ? "Opgeslagen in slot %d" : "Opslaan in slot %d mislukt", n);
	else say(emu_load_state_file(p) ? "Slot %d geladen" : "Slot %d is nog leeg", n);
}

int main(int argc, char** argv) {
	paths_init();
	snprintf(settingsPath, sizeof settingsPath, "%s/instellingen.txt", P.dataDir);
	load_settings();
	long autotest = 0; // --autotest N: N frames spelen, schermafbeelding maken en stoppen (voor de test)
	const char* romArg = NULL;
	for (int i = 1; i < argc; i++) {
		if (!strcmp(argv[i], "--autotest") && i + 1 < argc) autotest = atol(argv[++i]);
		else if (!strcmp(argv[i], "--toon-hulp")) showHelp = true;
		else if (argv[i][0] != '-') romArg = argv[i];
	}

	if (!SDL_Init(SDL_INIT_VIDEO | SDL_INIT_AUDIO | SDL_INIT_GAMEPAD)) { log_msg("SDL: %s", SDL_GetError()); return 1; }
	char rom[1200];
	if (romArg) snprintf(rom, sizeof rom, "%s", romArg);
	else if (!find_game(rom, sizeof rom)) { import_openemu(); }
	if (!romArg && !find_game(rom, sizeof rom)) {
		SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_INFORMATION, "GBA Speler",
			"Geen spel gevonden.\nZet een .gba-bestand in:\n~/Library/Application Support/GBA Speler/spellen", NULL);
		return 1;
	}
	if (!emu_load(rom)) { SDL_ShowSimpleMessageBox(SDL_MESSAGEBOX_ERROR, "GBA Speler", "Spel laden mislukt.", NULL); return 1; }
	emu_backup_sav();

	if (!SDL_CreateWindowAndRenderer("GBA Speler", GBA_W * 4, GBA_H * 4, SDL_WINDOW_RESIZABLE | SDL_WINDOW_HIGH_PIXEL_DENSITY, &win, &ren)) {
		log_msg("Venster: %s", SDL_GetError());
		return 1;
	}
	SDL_SetWindowMinimumSize(win, GBA_W, GBA_H);
	SDL_SetRenderVSync(ren, 1);
	for (int m = 0; m < FILT_COUNT; m++) {
		int s = filt_scale(m);
		tex[m] = SDL_CreateTexture(ren, SDL_PIXELFORMAT_XRGB8888, SDL_TEXTUREACCESS_STREAMING, GBA_W * s, GBA_H * s);
		SDL_SetTextureScaleMode(tex[m], m == FILT_SMOOTH ? SDL_SCALEMODE_LINEAR : SDL_SCALEMODE_NEAREST);
	}
	outBuf = malloc(GBA_W * 4 * GBA_H * 4 * 4);
	SDL_AudioSpec spec = { SDL_AUDIO_S16, 2, AUDIO_RATE };
	audio = SDL_OpenAudioDeviceStream(SDL_AUDIO_DEVICE_DEFAULT_PLAYBACK, &spec, NULL, NULL);
	if (audio) SDL_ResumeAudioStreamDevice(audio);

	// Verder spelen waar je gebleven was.
	emu_run_frame();
	emu_audio_frames = 0;
	char resume[1200];
	emu_slot_path(0, resume, sizeof resume);
	if (emu_load_state_file(resume)) say("Verder waar je was  -  H = hulp");
	else say("H = hulp bij de toetsen");
	rw_reset();

	uint64_t t0 = SDL_GetTicksNS(), ticks = 0, lastAutosave = SDL_GetTicks();
	long frames = 0;
	bool running = true;
	while (running) {
		SDL_Event e;
		while (SDL_PollEvent(&e)) {
			if (e.type == SDL_EVENT_QUIT) running = false;
			else if (e.type == SDL_EVENT_GAMEPAD_ADDED && !pad) { pad = SDL_OpenGamepad(e.gdevice.which); if (pad) say("Controller verbonden"); }
			else if (e.type == SDL_EVENT_GAMEPAD_REMOVED && pad && e.gdevice.which == SDL_GetGamepadID(pad)) { SDL_CloseGamepad(pad); pad = NULL; say("Controller losgekoppeld"); }
			else if (e.type == SDL_EVENT_KEY_DOWN && !e.key.repeat) {
				SDL_Keycode k = e.key.key;
				if (k == SDLK_ESCAPE) running = false;
				else if (k >= SDLK_F1 && k <= SDLK_F4) slot(k - SDLK_F1 + 1, true);
				else if (k >= SDLK_F5 && k <= SDLK_F8) slot(k - SDLK_F5 + 1, false);
				else if (k == SDLK_G) { filter = (filter + 1) % FILT_COUNT; say("Beeld: %s", filt_names[filter]); save_settings(); }
				else if (k == SDLK_F) { fullscreen = !fullscreen; SDL_SetWindowFullscreen(win, fullscreen); }
				else if (k == SDLK_P) paused = !paused;
				else if (k == SDLK_H) showHelp = !showHelp;
				else if (k == SDLK_T) { turboToggle = !turboToggle; say(turboToggle ? "Snel AAN (%dx)" : "Snel UIT", turboLevels[turboIdx]); }
				else if (k >= SDLK_1 && k <= SDLK_4) { turboIdx = k - SDLK_1; say("Snelheid: %dx", turboLevels[turboIdx]); save_settings(); }
			} else if (e.type == SDL_EVENT_WINDOW_FOCUS_LOST && !autotest) {
				emu_write_sav(false);
			}
		}

		const bool* ks = SDL_GetKeyboardState(NULL);
		bool rewinding = ks[SDL_SCANCODE_R] || pad_trigger(SDL_GAMEPAD_AXIS_LEFT_TRIGGER);
		bool fast = ks[SDL_SCANCODE_SPACE] || turboToggle || pad_trigger(SDL_GAMEPAD_AXIS_RIGHT_TRIGGER);
		emu_joy = read_input();

		uint64_t now = SDL_GetTicksNS();
		uint64_t due = (now - t0) / FRAME_NS;
		if (paused) { t0 = now - ticks * FRAME_NS; due = ticks; }
		if (due > ticks + 4) ticks = due - 1; // na een hapering niet inhalen
		int todo = (int) (due - ticks);
		for (int t = 0; t < todo; t++) {
			ticks++;
			if (rewinding) {
				if (rw_pop()) { emu_run_frame(); push_audio(false); }
				else say("Verder terug kan niet");
			} else {
				int n = fast ? turboLevels[turboIdx] : 1;
				for (int i = 0; i < n; i++) {
					emu_run_frame();
					push_audio(!fast);
					if (++frames % 2 == 0) rw_push();
				}
			}
		}
		if (rewinding && SDL_GetTicks() >= osdUntil) say("<< terugspoelen");
		else if (fast && !rewinding && SDL_GetTicks() >= osdUntil) say(">> %dx", turboLevels[turboIdx]);
		render();
		if (todo == 0) SDL_DelayNS(1000000);

		if (SDL_GetTicks() - lastAutosave >= AUTOSAVE_SECONDS * 1000) {
			lastAutosave = SDL_GetTicks();
			emu_write_sav(false);
		}
		if (autotest && frames >= autotest) {
			SDL_Surface* s = SDL_RenderReadPixels(ren, NULL);
			char p[1300];
			snprintf(p, sizeof p, "%s/autotest.bmp", P.dataDir);
			if (s) { SDL_SaveBMP(s, p); SDL_DestroySurface(s); }
			running = false;
		}
	}

	// Netjes afsluiten: save en hervat-stand wegschrijven.
	emu_write_sav(false);
	if (!autotest) emu_save_state_file(resume);
	save_settings();
	emu_unload();
	if (pad) SDL_CloseGamepad(pad);
	if (audio) SDL_DestroyAudioStream(audio);
	SDL_Quit();
	return 0;
}
