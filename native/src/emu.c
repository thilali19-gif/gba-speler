// GBA Speler - kern. Bevat geen SDL; wordt gedeeld door app en tests.
#include "emu.h"
#include "libretro.h"

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <mach/mach.h>
#include <math.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

extern char** environ;

Paths P;
uint16_t emu_fb[256 * 160];
unsigned emu_fbw = GBA_W, emu_fbh = GBA_H;
uint32_t emu_joy;
int16_t emu_audio[16384 * 2];
size_t emu_audio_frames;

static char g_base[512];
static char g_savPath[1200];
static uint8_t g_lastSav[0x20000];
static size_t g_lastSavLen;
static bool g_loaded;

void log_msg(const char* fmt, ...) {
	va_list ap;
	va_start(ap, fmt);
	vfprintf(stderr, fmt, ap);
	va_end(ap);
	fputc('\n', stderr);
}

/* ---------- paden ---------- */
static void mkdirp(const char* p) {
	char tmp[1024];
	snprintf(tmp, sizeof tmp, "%s", p);
	for (char* s = tmp + 1; *s; s++) {
		if (*s == '/') { *s = 0; mkdir(tmp, 0755); *s = '/'; }
	}
	mkdir(tmp, 0755);
}

void paths_init(void) {
	const char* home = getenv("HOME");
	const char* d = getenv("GBASPELER_HOME");
	if (d && *d) snprintf(P.dataDir, sizeof P.dataDir, "%s", d);
	else snprintf(P.dataDir, sizeof P.dataDir, "%s/Library/Application Support/GBA Speler", home);
	const char* oe = getenv("GBASPELER_OPENEMU");
	if (oe && *oe) snprintf(P.openemuDir, sizeof P.openemuDir, "%s", oe);
	else snprintf(P.openemuDir, sizeof P.openemuDir, "%s/Library/Application Support/OpenEmu", home);
	snprintf(P.gamesDir, sizeof P.gamesDir, "%s/spellen", P.dataDir);
	snprintf(P.savesDir, sizeof P.savesDir, "%s/saves", P.dataDir);
	snprintf(P.statesDir, sizeof P.statesDir, "%s/standen", P.dataDir);
	snprintf(P.backupsDir, sizeof P.backupsDir, "%s/back-ups", P.dataDir);
	mkdirp(P.gamesDir); mkdirp(P.savesDir); mkdirp(P.statesDir); mkdirp(P.backupsDir);
}

static bool ends_with(const char* s, const char* suf) {
	size_t a = strlen(s), b = strlen(suf);
	return a >= b && strcasecmp(s + a - b, suf) == 0;
}

static bool file_exists(const char* p) { struct stat st; return stat(p, &st) == 0; }

static bool read_file(const char* p, uint8_t** data, size_t* len) {
	FILE* f = fopen(p, "rb");
	if (!f) return false;
	fseek(f, 0, SEEK_END);
	long n = ftell(f);
	fseek(f, 0, SEEK_SET);
	if (n < 0) { fclose(f); return false; }
	*data = malloc(n ? n : 1);
	*len = fread(*data, 1, n, f);
	fclose(f);
	return *len == (size_t) n;
}

// Veilig schrijven: eerst naar tijdelijk bestand, dan in één keer vervangen.
static bool write_file_atomic(const char* p, const void* data, size_t len) {
	char tmp[1300];
	snprintf(tmp, sizeof tmp, "%s.tmp", p);
	FILE* f = fopen(tmp, "wb");
	if (!f) return false;
	bool ok = fwrite(data, 1, len, f) == len;
	ok = (fflush(f) == 0) && ok;
	fsync(fileno(f));
	fclose(f);
	if (!ok) { unlink(tmp); return false; }
	return rename(tmp, p) == 0;
}

static bool copy_file(const char* src, const char* dst) {
	uint8_t* d; size_t n;
	if (!read_file(src, &d, &n)) return false;
	bool ok = write_file_atomic(dst, d, n);
	free(d);
	return ok;
}

static void strip_ext(char* s) {
	char* dot = strrchr(s, '.');
	if (dot) *dot = 0;
}

/* ---------- import uit OpenEmu (alleen lezen daar) ---------- */
static bool unzip_to(const char* zip, const char* dir) {
	pid_t pid;
	char* argv[] = { "/usr/bin/unzip", "-o", "-j", "-qq", (char*) zip, "-d", (char*) dir, NULL };
	if (posix_spawn(&pid, argv[0], NULL, NULL, argv, environ) != 0) return false;
	int st;
	waitpid(pid, &st, 0);
	return WIFEXITED(st) && WEXITSTATUS(st) == 0;
}

// Zoek de nieuwste OpenEmu-stand (map *.oesavestate/State) voor een spel.
static bool newest_oe_state(const char* romBase, char* out, size_t n) {
	char dir[1400];
	snprintf(dir, sizeof dir, "%s/Save States/GameBoy Advance/%s", P.openemuDir, romBase);
	DIR* d = opendir(dir);
	if (!d) return false;
	struct dirent* e;
	time_t best = 0;
	bool found = false;
	while ((e = readdir(d))) {
		if (!ends_with(e->d_name, ".oesavestate")) continue;
		char p[1800];
		snprintf(p, sizeof p, "%s/%s/State", dir, e->d_name);
		struct stat st;
		if (stat(p, &st) == 0 && st.st_mtime > best) {
			best = st.st_mtime;
			snprintf(out, n, "%s", p);
			found = true;
		}
	}
	closedir(d);
	return found;
}

static void import_extras(const char* gbaBase, const char* oeRomBase) {
	char src[1800], dst[1800];
	snprintf(dst, sizeof dst, "%s/%s.sav", P.savesDir, gbaBase);
	if (!file_exists(dst)) {
		snprintf(src, sizeof src, "%s/mGBA/Battery Saves/%s.sav", P.openemuDir, gbaBase);
		if (copy_file(src, dst)) log_msg("Save geïmporteerd: %s", gbaBase);
	}
	snprintf(dst, sizeof dst, "%s/%s.hervat", P.statesDir, gbaBase);
	if (!file_exists(dst) && newest_oe_state(oeRomBase, src, sizeof src)) {
		if (copy_file(src, dst)) log_msg("Nieuwste OpenEmu-stand geïmporteerd: %s", src);
	}
}

int import_openemu(void) {
	char romDir[1200];
	snprintf(romDir, sizeof romDir, "%s/Game Library/roms/Game Boy Advance", P.openemuDir);
	DIR* d = opendir(romDir);
	if (!d) return 0;
	int count = 0;
	struct dirent* e;
	while ((e = readdir(d))) {
		char src[1800];
		snprintf(src, sizeof src, "%s/%s", romDir, e->d_name);
		char oeBase[512];
		snprintf(oeBase, sizeof oeBase, "%s", e->d_name);
		strip_ext(oeBase);
		if (ends_with(e->d_name, ".gba")) {
			char dst[1800];
			snprintf(dst, sizeof dst, "%s/%s", P.gamesDir, e->d_name);
			if (!file_exists(dst) && copy_file(src, dst)) count++;
			import_extras(oeBase, oeBase);
		} else if (ends_with(e->d_name, ".zip")) {
			char tmp[1200];
			snprintf(tmp, sizeof tmp, "%s/.uitpakken", P.dataDir);
			mkdirp(tmp);
			if (!unzip_to(src, tmp)) continue;
			DIR* t = opendir(tmp);
			struct dirent* f;
			while (t && (f = readdir(t))) {
				char a[1800], b[1800];
				snprintf(a, sizeof a, "%s/%s", tmp, f->d_name);
				if (!ends_with(f->d_name, ".gba")) { if (f->d_name[0] != '.') unlink(a); continue; }
				snprintf(b, sizeof b, "%s/%s", P.gamesDir, f->d_name);
				if (!file_exists(b)) { if (rename(a, b) == 0) count++; } else unlink(a);
				char gbaBase[512];
				snprintf(gbaBase, sizeof gbaBase, "%s", f->d_name);
				strip_ext(gbaBase);
				import_extras(gbaBase, oeBase);
			}
			if (t) closedir(t);
			rmdir(tmp);
		}
	}
	closedir(d);
	return count;
}

bool find_game(char* out, size_t n) {
	DIR* d = opendir(P.gamesDir);
	if (!d) return false;
	struct dirent* e;
	char best[512] = "";
	while ((e = readdir(d))) {
		if (!ends_with(e->d_name, ".gba")) continue;
		if (!best[0] || strcmp(e->d_name, best) < 0) snprintf(best, sizeof best, "%s", e->d_name);
	}
	closedir(d);
	if (!best[0]) return false;
	snprintf(out, n, "%s/%s", P.gamesDir, best);
	return true;
}

/* ---------- libretro-koppeling ---------- */
static void cb_video(const void* data, unsigned w, unsigned h, size_t pitch) {
	if (!data || w > 256 || h > 160) return;
	emu_fbw = w; emu_fbh = h;
	for (unsigned y = 0; y < h; y++) memcpy(emu_fb + y * w, (const uint8_t*) data + y * pitch, w * 2);
}
static size_t cb_audio_batch(const int16_t* d, size_t frames) {
	size_t room = 16384 - emu_audio_frames;
	size_t n = frames < room ? frames : room;
	memcpy(emu_audio + emu_audio_frames * 2, d, n * 4);
	emu_audio_frames += n;
	return frames;
}
static void cb_audio(int16_t l, int16_t r) { int16_t s[2] = { l, r }; cb_audio_batch(s, 1); }
static void cb_poll(void) {}
static int16_t cb_input(unsigned port, unsigned device, unsigned index, unsigned id) {
	(void) index;
	if (port || device != RETRO_DEVICE_JOYPAD) return 0;
	if (id == RETRO_DEVICE_ID_JOYPAD_MASK) return (int16_t) emu_joy;
	return (emu_joy >> id) & 1;
}
static bool cb_env(unsigned cmd, void* data) {
	switch (cmd) {
	case RETRO_ENVIRONMENT_GET_SYSTEM_DIRECTORY: *(const char**) data = P.dataDir; return true;
	case RETRO_ENVIRONMENT_GET_SAVE_DIRECTORY: *(const char**) data = P.savesDir; return true;
	case RETRO_ENVIRONMENT_SET_PIXEL_FORMAT: return *(enum retro_pixel_format*) data == RETRO_PIXEL_FORMAT_RGB565;
	case RETRO_ENVIRONMENT_GET_INPUT_BITMASKS: return true;
	case RETRO_ENVIRONMENT_GET_CAN_DUPE: if (data) *(bool*) data = true; return true;
	default: return false;
	}
}

const char* emu_base(void) { return g_base; }

bool emu_load(const char* romPath) {
	const char* slash = strrchr(romPath, '/');
	snprintf(g_base, sizeof g_base, "%s", slash ? slash + 1 : romPath);
	strip_ext(g_base);
	snprintf(g_savPath, sizeof g_savPath, "%s/%s.sav", P.savesDir, g_base);

	retro_set_environment(cb_env);
	retro_set_video_refresh(cb_video);
	retro_set_audio_sample(cb_audio);
	retro_set_audio_sample_batch(cb_audio_batch);
	retro_set_input_poll(cb_poll);
	retro_set_input_state(cb_input);
	retro_init();
	struct retro_game_info info = { .path = romPath };
	if (!retro_load_game(&info)) { retro_deinit(); return false; }
	g_loaded = true;

	g_lastSavLen = 0;
	uint8_t* d; size_t n;
	if (read_file(g_savPath, &d, &n)) {
		uint8_t* mem = retro_get_memory_data(RETRO_MEMORY_SAVE_RAM);
		size_t m = n > sizeof g_lastSav ? sizeof g_lastSav : n;
		if (mem) memcpy(mem, d, m);
		memcpy(g_lastSav, d, m);
		g_lastSavLen = m;
		free(d);
		log_msg("Save geladen: %s (%zu bytes)", g_savPath, m);
	}
	return true;
}

void emu_unload(void) {
	if (!g_loaded) return;
	retro_unload_game();
	retro_deinit();
	g_loaded = false;
}

void emu_run_frame(void) { retro_run(); }

uint64_t emu_fb_hash(void) {
	uint64_t h = 1469598103934665603ULL;
	const uint8_t* p = (const uint8_t*) emu_fb;
	for (size_t i = 0; i < (size_t) emu_fbw * emu_fbh * 2; i++) { h ^= p[i]; h *= 1099511628211ULL; }
	return h;
}

/* ---------- saves ---------- */
bool emu_write_sav(bool force) {
	size_t n = retro_get_memory_size(RETRO_MEMORY_SAVE_RAM);
	uint8_t* mem = retro_get_memory_data(RETRO_MEMORY_SAVE_RAM);
	if (!mem || n == 0 || n > sizeof g_lastSav) return false; // nog niet bekend: bestaand bestand niet aanraken
	if (!force && n == g_lastSavLen && memcmp(mem, g_lastSav, n) == 0) return false;
	if (!write_file_atomic(g_savPath, mem, n)) return false;
	memcpy(g_lastSav, mem, n);
	g_lastSavLen = n;
	return true;
}

static int cmp_str(const void* a, const void* b) { return strcmp(*(char* const*) a, *(char* const*) b); }

int emu_backup_sav(void) {
	if (file_exists(g_savPath)) {
		struct timespec ts;
		clock_gettime(CLOCK_REALTIME, &ts);
		struct tm tm;
		localtime_r(&ts.tv_sec, &tm);
		char stamp[64], dst[1800];
		strftime(stamp, sizeof stamp, "%Y%m%d-%H%M%S", &tm);
		snprintf(dst, sizeof dst, "%s/%s-%s-%09ld.sav", P.backupsDir, g_base, stamp, ts.tv_nsec);
		copy_file(g_savPath, dst);
	}
	// Alleen de nieuwste BACKUPS_KEEP bewaren (dit zijn onze eigen kopieën).
	char prefix[600];
	snprintf(prefix, sizeof prefix, "%s-", g_base);
	DIR* d = opendir(P.backupsDir);
	if (!d) return 0;
	char* names[4096];
	int n = 0;
	struct dirent* e;
	while ((e = readdir(d)) && n < 4096) {
		if (strncmp(e->d_name, prefix, strlen(prefix)) == 0 && ends_with(e->d_name, ".sav")) names[n++] = strdup(e->d_name);
	}
	closedir(d);
	qsort(names, n, sizeof *names, cmp_str);
	int kept = n;
	for (int i = 0; i < n; i++) {
		if (i < n - BACKUPS_KEEP) {
			char p[1800];
			snprintf(p, sizeof p, "%s/%s", P.backupsDir, names[i]);
			unlink(p);
			kept--;
		}
		free(names[i]);
	}
	return kept;
}

void emu_slot_path(int slot, char* out, size_t n) {
	if (slot == 0) snprintf(out, n, "%s/%s.hervat", P.statesDir, g_base);
	else snprintf(out, n, "%s/%s.slot%d", P.statesDir, g_base, slot);
}

bool emu_save_state_file(const char* path) {
	size_t n = retro_serialize_size();
	void* buf = malloc(n);
	bool ok = retro_serialize(buf, n) && write_file_atomic(path, buf, n);
	free(buf);
	return ok;
}

bool emu_load_state_file(const char* path) {
	uint8_t* d; size_t n;
	if (!read_file(path, &d, &n)) return false;
	bool ok = retro_unserialize(d, n);
	free(d);
	if (ok) rw_reset();
	return ok;
}

/* ---------- terugspoelen: XOR-verschil + nul-run-compressie ---------- */
typedef struct { uint8_t* data; size_t len; } Delta;
static Delta g_ring[RW_CAPACITY];
static int g_head, g_count;
static uint8_t *g_cur, *g_tmp;
static size_t g_stSize, g_ringBytes;

static void ring_clear(void) {
	for (int i = 0; i < RW_CAPACITY; i++) { free(g_ring[i].data); g_ring[i].data = NULL; g_ring[i].len = 0; }
	g_head = g_count = 0;
	g_ringBytes = 0;
}

void rw_reset(void) {
	ring_clear();
	size_t n = retro_serialize_size();
	if (n != g_stSize) {
		free(g_cur); free(g_tmp);
		g_cur = malloc(n); g_tmp = malloc(n);
		g_stSize = n;
	}
	retro_serialize(g_cur, g_stSize);
}

// Formaat: herhaal [u32 nullen][u32 lengte][bytes]
static size_t delta_encode(const uint8_t* a, const uint8_t* b, size_t n, uint8_t* out) {
	size_t i = 0, o = 0;
	while (i < n) {
		uint32_t z = 0;
		while (i < n && a[i] == b[i]) { z++; i++; }
		size_t start = i;
		while (i < n) {
			if (a[i] == b[i]) {
				size_t j = i; // korte gelijke stukjes horen bij de letterlijke reeks
				while (j < n && j - i < 8 && a[j] == b[j]) j++;
				if (j - i >= 8 || j == n) break;
				i = j;
			} else i++;
		}
		uint32_t len = (uint32_t) (i - start);
		memcpy(out + o, &z, 4); memcpy(out + o + 4, &len, 4); o += 8;
		for (size_t k = 0; k < len; k++) out[o + k] = a[start + k] ^ b[start + k];
		o += len;
	}
	return o;
}

static void delta_apply(uint8_t* cur, const uint8_t* d, size_t len) {
	size_t i = 0, o = 0;
	while (o < len) {
		uint32_t z, l;
		memcpy(&z, d + o, 4); memcpy(&l, d + o + 4, 4); o += 8;
		i += z;
		for (uint32_t k = 0; k < l; k++) cur[i + k] ^= d[o + k];
		i += l; o += l;
	}
}

void rw_push(void) {
	size_t n = retro_serialize_size();
	if (n != g_stSize || !g_cur) { rw_reset(); return; }
	if (!retro_serialize(g_tmp, n)) return;
	static uint8_t* enc;
	static size_t encCap;
	size_t need = n + 8 * (n / 8 + 2);
	if (encCap < need) { free(enc); enc = malloc(need); encCap = need; }
	size_t len = delta_encode(g_tmp, g_cur, n, enc);
	Delta* slot = &g_ring[g_head];
	if (slot->data) { g_ringBytes -= slot->len; free(slot->data); }
	slot->data = malloc(len ? len : 1);
	memcpy(slot->data, enc, len);
	slot->len = len;
	g_ringBytes += len;
	g_head = (g_head + 1) % RW_CAPACITY;
	if (g_count < RW_CAPACITY) g_count++;
	uint8_t* t = g_cur; g_cur = g_tmp; g_tmp = t;
}

bool rw_pop(void) {
	if (!g_count) return false;
	g_head = (g_head - 1 + RW_CAPACITY) % RW_CAPACITY;
	Delta* slot = &g_ring[g_head];
	delta_apply(g_cur, slot->data, slot->len);
	g_ringBytes -= slot->len;
	free(slot->data); slot->data = NULL; slot->len = 0;
	g_count--;
	return retro_unserialize(g_cur, g_stSize);
}

int rw_count(void) { return g_count; }
size_t rw_bytes(void) { return g_ringBytes; }

/* ---------- beeldfilters ---------- */
const char* filt_names[FILT_COUNT] = { "Scherp", "Kleurcorrectie", "LCD-raster", "Glad" };
static uint32_t lutRaw[65536], lutCorr[65536], lutGrid[65536];
static bool lutReady;

static void build_luts(void) {
	for (int c = 0; c < 65536; c++) {
		int r5 = (c >> 11) & 31, g6 = (c >> 5) & 63, b5 = c & 31;
		int r = (r5 << 3) | (r5 >> 2), g = (g6 << 2) | (g6 >> 4), b = (b5 << 3) | (b5 >> 2);
		lutRaw[c] = 0xFF000000u | (r << 16) | (g << 8) | b;
		// GBA-scherm benadering: donkerder gamma en gemengde kleuren
		double lr = pow(r / 255.0, 2.5), lg = pow(g / 255.0, 2.5), lb = pow(b / 255.0, 2.5);
		double R = 0.82 * lr + 0.125 * lg + 0.195 * lb;
		double G = 0.24 * lr + 0.665 * lg + 0.075 * lb;
		double B = -0.06 * lr + 0.21 * lg + 0.73 * lb;
		R = pow(fmin(fmax(R, 0), 1), 1 / 2.2); G = pow(fmin(fmax(G, 0), 1), 1 / 2.2); B = pow(fmin(fmax(B, 0), 1), 1 / 2.2);
		int ri = (int) lround(R * 255), gi = (int) lround(G * 255), bi = (int) lround(B * 255);
		lutCorr[c] = 0xFF000000u | (ri << 16) | (gi << 8) | bi;
		lutGrid[c] = 0xFF000000u | ((ri * 3 / 4) << 16) | ((gi * 3 / 4) << 8) | (bi * 3 / 4);
	}
	lutReady = true;
}

int filt_scale(int mode) { return mode == FILT_LCD ? 3 : mode == FILT_SMOOTH ? 4 : 1; }

static void scale2x(const uint32_t* in, int w, int h, uint32_t* out) {
	for (int y = 0; y < h; y++) {
		for (int x = 0; x < w; x++) {
			uint32_t E = in[y * w + x];
			uint32_t B = in[(y > 0 ? y - 1 : y) * w + x], H = in[(y < h - 1 ? y + 1 : y) * w + x];
			uint32_t D = in[y * w + (x > 0 ? x - 1 : x)], F = in[y * w + (x < w - 1 ? x + 1 : x)];
			uint32_t* o = out + (y * 2) * (w * 2) + x * 2;
			if (B != H && D != F) {
				o[0] = D == B ? D : E;
				o[1] = B == F ? F : E;
				o[w * 2] = D == H ? D : E;
				o[w * 2 + 1] = H == F ? F : E;
			} else {
				o[0] = o[1] = o[w * 2] = o[w * 2 + 1] = E;
			}
		}
	}
}

void filt_apply(int mode, uint32_t* out) {
	if (!lutReady) build_luts();
	const int w = GBA_W, h = GBA_H;
	if (mode == FILT_SHARP || mode == FILT_COLOR) {
		const uint32_t* lut = mode == FILT_SHARP ? lutRaw : lutCorr;
		for (int i = 0; i < w * h; i++) out[i] = lut[emu_fb[i]];
	} else if (mode == FILT_LCD) {
		for (int y = 0; y < h; y++)
			for (int x = 0; x < w; x++) {
				uint16_t c = emu_fb[y * w + x];
				uint32_t a = lutCorr[c], d = lutGrid[c];
				for (int dy = 0; dy < 3; dy++) {
					uint32_t* o = out + (y * 3 + dy) * w * 3 + x * 3;
					o[0] = dy == 2 ? d : a; o[1] = dy == 2 ? d : a; o[2] = d;
				}
			}
	} else {
		static uint32_t a[GBA_W * GBA_H], b[GBA_W * GBA_H * 4];
		for (int i = 0; i < w * h; i++) a[i] = lutCorr[emu_fb[i]];
		scale2x(a, w, h, b);
		scale2x(b, w * 2, h * 2, out);
	}
}

size_t mem_footprint(void) {
	task_vm_info_data_t info;
	mach_msg_type_number_t cnt = TASK_VM_INFO_COUNT;
	if (task_info(mach_task_self(), TASK_VM_INFO, (task_info_t) &info, &cnt) != KERN_SUCCESS) return 0;
	return (size_t) info.phys_footprint;
}
