// GBA Speler - meet-tests (zonder venster). Gebruik: gbaspeler-test <test> [uitvoermap]
#include "emu.h"
#include "libretro.h"

#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

static const char* outDir = ".";

static uint64_t now_ns(void) {
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return (uint64_t) ts.tv_sec * 1000000000ULL + ts.tv_nsec;
}

static void save_bmp(const char* name, const uint32_t* px, int w, int h) {
	char p[1200];
	snprintf(p, sizeof p, "%s/%s.bmp", outDir, name);
	FILE* f = fopen(p, "wb");
	if (!f) return;
	int row = w * 3, pad = (4 - row % 4) % 4, size = 54 + (row + pad) * h;
	uint8_t hd[54] = { 'B', 'M' };
	*(uint32_t*) (hd + 2) = size; *(uint32_t*) (hd + 10) = 54; *(uint32_t*) (hd + 14) = 40;
	*(int32_t*) (hd + 18) = w; *(int32_t*) (hd + 22) = h; *(uint16_t*) (hd + 26) = 1; *(uint16_t*) (hd + 28) = 24;
	fwrite(hd, 1, 54, f);
	for (int y = h - 1; y >= 0; y--) {
		for (int x = 0; x < w; x++) { uint32_t c = px[y * w + x]; uint8_t b[3] = { c & 255, (c >> 8) & 255, (c >> 16) & 255 }; fwrite(b, 1, 3, f); }
		for (int k = 0; k < pad; k++) fputc(0, f);
	}
	fclose(f);
}

static void shot(const char* name) {
	static uint32_t buf[GBA_W * GBA_H];
	filt_apply(FILT_SHARP, buf);
	save_bmp(name, buf, GBA_W, GBA_H);
}

static int nonblack(void) {
	int n = 0;
	for (int i = 0; i < GBA_W * GBA_H; i++) n += emu_fb[i] != 0;
	return n;
}

// Vast, herhaalbaar invoerpatroon: rondlopen in de wereld.
static uint32_t walk_input(long f) {
	static const int dirs[4] = { RETRO_DEVICE_ID_JOYPAD_UP, RETRO_DEVICE_ID_JOYPAD_RIGHT, RETRO_DEVICE_ID_JOYPAD_DOWN, RETRO_DEVICE_ID_JOYPAD_LEFT };
	uint32_t j = 1u << dirs[(f / 60) % 4];
	if (f % 200 < 4) j |= 1u << RETRO_DEVICE_ID_JOYPAD_B; // menu's wegklikken
	return j;
}

static void frame(void) { emu_run_frame(); emu_audio_frames = 0; }

static int result(int goal, bool ok, const char* fmt, ...) {
	char msg[512];
	va_list ap;
	va_start(ap, fmt);
	vsnprintf(msg, sizeof msg, fmt, ap);
	va_end(ap);
	printf("DOEL %d: %s - %s\n", goal, ok ? "GESLAAGD" : "MISLUKT", msg);
	return ok ? 0 : 1;
}

static bool load_resume(void) {
	char p[1200];
	emu_slot_path(0, p, sizeof p);
	frame();
	return emu_load_state_file(p);
}

int main(int argc, char** argv) {
	if (argc < 2) { fprintf(stderr, "gebruik: %s <test> [uitvoermap]\n", argv[0]); return 2; }
	if (argc > 2) outDir = argv[2];
	const char* t = argv[1];
	paths_init();
	if (strcmp(t, "import") == 0) {
		int n = import_openemu();
		char g[1200];
		return result(0, find_game(g, sizeof g), "%d spel(len) geïmporteerd, spel: %s", n, g);
	}
	char rom[1200];
	if (!find_game(rom, sizeof rom)) return result(0, false, "geen spel gevonden in %s", P.gamesDir);
	if (!emu_load(rom)) return result(0, false, "spel laden mislukt");

	if (strcmp(t, "boot") == 0) {
		// Strenger: een echt beeld heeft veel pixels én veel verschillende kleuren.
		int bestColors = 0, bestPx = 0;
		static uint8_t seen[65536];
		for (int f = 1; f <= 1800; f++) {
			frame();
			if (f % 10) continue;
			memset(seen, 0, sizeof seen);
			int colors = 0;
			for (int i = 0; i < GBA_W * GBA_H; i++) if (!seen[emu_fb[i]]) { seen[emu_fb[i]] = 1; colors++; }
			int px = nonblack();
			if (px > 1000 && colors > bestColors) { bestColors = colors; bestPx = px; shot("doel1-opstart"); }
		}
		return result(1, bestPx > 1000 && bestColors >= 16, "beeld met %d niet-zwarte pixels en %d kleuren binnen 30 s (eis > 1000 en >= 16)", bestPx, bestColors);
	}
	if (strcmp(t, "speed") == 0) {
		for (int i = 0; i < 60; i++) frame();
		uint64_t t0 = now_ns(); long done = 0;
		while (done < 600) {
			uint64_t due = (now_ns() - t0) / FRAME_NS;
			if ((long) due > done) { frame(); done++; }
			else usleep(500);
		}
		double fps = done / ((now_ns() - t0) / 1e9);
		double dev = (fps - GBA_FPS) / GBA_FPS * 100;
		return result(2, dev > -2 && dev < 2, "%.3f fps gemeten over 10 s (doel 59,727; afwijking %.2f%%)", fps, dev);
	}
	if (strcmp(t, "turbo") == 0) {
		load_resume();
		uint64_t t0 = now_ns();
		for (int i = 0; i < 3000; i++) { emu_joy = walk_input(i); frame(); }
		double raw = 3000 / ((now_ns() - t0) / 1e9);
		// Turbo 8x zoals de app het doet: 8 frames per tik, plus terugspoel-opname.
		rw_reset();
		t0 = now_ns(); long ticks = 0, frames = 0;
		while (now_ns() - t0 < 3000000000ULL) {
			uint64_t due = (now_ns() - t0) / FRAME_NS;
			if ((long) due > ticks) { ticks++; for (int k = 0; k < 8; k++) { emu_joy = walk_input(frames); frame(); if (++frames % 2 == 0) rw_push(); } }
			else usleep(300);
		}
		double eff = frames / ((now_ns() - t0) / 1e9) / GBA_FPS;
		return result(3, eff >= 7.8 && raw >= 1200, "turbo 8x haalt %.2fx; ongeremde motor %.0f fps (%.1fx)", eff, raw, raw / GBA_FPS);
	}
	if (strcmp(t, "menu") == 0) {
		// Alleen Start drukken: zo komt het spel in het hoofdmenu zonder iets te kiezen.
		for (int f = 0; f < 2400; f++) {
			emu_joy = (f >= 300 && f % 150 < 6) ? (1u << RETRO_DEVICE_ID_JOYPAD_START) : 0;
			frame();
		}
		emu_joy = 0;
		for (int f = 0; f < 120; f++) frame();
		shot(argc > 3 ? argv[3] : "doel4-menu");
		printf("MENUHASH %016llx\n", (unsigned long long) emu_fb_hash());
		return 0;
	}
	if (strcmp(t, "resume") == 0) {
		bool ok = load_resume();
		for (int f = 0; f < 120; f++) frame();
		shot("doel4-hervat");
		return result(4, ok && nonblack() > 1000, "OpenEmu-stand van je laatste sessie %s", ok ? "geladen" : "NIET geladen");
	}
	if (strcmp(t, "slots") == 0) {
		load_resume();
		for (int f = 0; f < 200; f++) { emu_joy = walk_input(f); frame(); }
		int fails = 0;
		for (int s = 1; s <= 4; s++) {
			char p[1200];
			emu_slot_path(s, p, sizeof p);
			if (!emu_save_state_file(p)) { fails++; continue; }
			uint64_t h[301];
			for (int f = 1; f <= 300; f++) { emu_joy = walk_input(1000 * s + f); frame(); h[f] = emu_fb_hash(); }
			if (!emu_load_state_file(p)) { fails++; continue; }
			int bad = 0;
			for (int f = 1; f <= 300; f++) { emu_joy = walk_input(1000 * s + f); frame(); bad += emu_fb_hash() != h[f]; }
			if (bad) fails++;
			unlink(p);
		}
		return result(5, fails == 0, "4 slots getest: opslaan, 300 frames verder, laden; %d slot(s) wijken af", fails);
	}
	if (strcmp(t, "rewind") == 0) {
		load_resume();
		rw_reset();
		static uint64_t h[1601];
		for (int f = 1; f <= 1500; f++) { emu_joy = walk_input(f); frame(); h[f] = emu_fb_hash(); if (f % 2 == 0) rw_push(); }
		int steps = 0;
		for (int i = 0; i < 600; i++) steps += rw_pop();
		// Nu terug op de stand na frame 300; frame 301 moet exact hetzelfde beeld geven.
		emu_joy = walk_input(301); frame();
		bool same = emu_fb_hash() == h[301];
		double secs = steps * 2 / GBA_FPS;
		return result(6, same && secs >= 20, "%.1f s teruggespoeld (%d stappen), beeld %s; buffer %.1f MB", secs, steps, same ? "exact gelijk" : "ANDERS", rw_bytes() / 1e6);
	}
	if (strcmp(t, "filters") == 0) {
		load_resume();
		for (int f = 0; f < 60; f++) frame();
		static uint32_t buf[GBA_W * 4 * GBA_H * 4];
		uint64_t hs[FILT_COUNT];
		for (int m = 0; m < FILT_COUNT; m++) {
			int s = filt_scale(m);
			filt_apply(m, buf);
			uint64_t hh = 1469598103934665603ULL;
			for (int i = 0; i < GBA_W * s * GBA_H * s; i++) { hh ^= buf[i]; hh *= 1099511628211ULL; }
			hs[m] = hh;
			char n[64];
			snprintf(n, sizeof n, "doel7-filter%d-%s", m, filt_names[m]);
			save_bmp(n, buf, GBA_W * s, GBA_H * s);
		}
		int distinct = 1;
		for (int a = 0; a < FILT_COUNT; a++) for (int b = a + 1; b < FILT_COUNT; b++) distinct &= hs[a] != hs[b];
		return result(7, distinct && FILT_COUNT >= 4, "%d beeldstanden, allemaal verschillend: %s", FILT_COUNT, distinct ? "ja" : "nee");
	}
	if (strcmp(t, "savesafe") == 0) {
		for (int f = 0; f < 600; f++) frame(); // spel leest de save in
		int kept = 0;
		for (int i = 0; i < 7; i++) kept = emu_backup_sav();
		bool wrote = emu_write_sav(true);
		char p[1200];
		snprintf(p, sizeof p, "%s/%s.sav", P.savesDir, emu_base());
		FILE* f = fopen(p, "rb");
		size_t n = retro_get_memory_size(RETRO_MEMORY_SAVE_RAM);
		uint8_t* a = malloc(n + 1);
		size_t got = f ? fread(a, 1, n + 1, f) : 0;
		if (f) fclose(f);
		bool same = got == n && memcmp(a, retro_get_memory_data(RETRO_MEMORY_SAVE_RAM), n) == 0;
		bool unchanged = !emu_write_sav(false); // niets veranderd = niet opnieuw schrijven
		return result(8, kept == BACKUPS_KEEP && wrote && same && unchanged && AUTOSAVE_SECONDS == 30,
			"%d back-ups bewaard na 7 starts; save weggeschreven (%zu bytes, gelijk: %s); autosave elke %d s", kept, n, same ? "ja" : "nee", AUTOSAVE_SECONDS);
	}
	if (strcmp(t, "stable") == 0) {
		load_resume();
		rw_reset();
		size_t m0 = 0;
		uint64_t t0 = now_ns();
		for (long f = 1; f <= 108000; f++) {
			emu_joy = walk_input(f);
			frame();
			if (f % 2 == 0) rw_push();
			if (f == 10000) m0 = mem_footprint();
		}
		size_t m1 = mem_footprint();
		double grow = ((double) m1 - (double) m0) / 1e6;
		return result(9, grow < 10, "108.000 frames (30 min speeltijd) in %.0f s zonder crash; geheugen %.1f -> %.1f MB (groei %.1f MB)",
			(now_ns() - t0) / 1e9, m0 / 1e6, m1 / 1e6, grow);
	}
	fprintf(stderr, "onbekende test: %s\n", t);
	return 2;
}
