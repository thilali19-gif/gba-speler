// GBA Speler - kern: motor, saves, terugspoelen, beeldfilters.
#pragma once
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define GBA_W 240
#define GBA_H 160
// 280896 cycli per frame bij 16.777216 MHz = 59,7275 fps
#define FRAME_NS 16742706ULL
#define GBA_FPS (16777216.0 / 280896.0)
#define AUDIO_RATE 32768
#define BACKUPS_KEEP 5
#define AUTOSAVE_SECONDS 30
#define RW_CAPACITY 1800 /* stappen van 2 frames = 60 s terugspoelen */

typedef struct {
	char dataDir[1024], gamesDir[1024], savesDir[1024], statesDir[1024], backupsDir[1024], openemuDir[1024];
} Paths;
extern Paths P;

extern uint16_t emu_fb[256 * 160];
extern unsigned emu_fbw, emu_fbh;
extern uint32_t emu_joy; // bits = RETRO_DEVICE_ID_JOYPAD_*
extern int16_t emu_audio[];
extern size_t emu_audio_frames; // stereo-frames sinds laatste leegmaken

void paths_init(void);
int import_openemu(void);                 // kopieert spellen/saves/standen uit OpenEmu (alleen lezen daar)
bool find_game(char* out, size_t n);
bool emu_load(const char* romPath);
void emu_unload(void);
void emu_run_frame(void);
const char* emu_base(void);
uint64_t emu_fb_hash(void);

bool emu_write_sav(bool force);
int emu_backup_sav(void); // geeft aantal back-ups terug
bool emu_save_state_file(const char* path);
bool emu_load_state_file(const char* path);
void emu_slot_path(int slot, char* out, size_t n); // slot 0 = automatische hervat-stand

void rw_reset(void);
void rw_push(void);
bool rw_pop(void);
int rw_count(void);
size_t rw_bytes(void);

enum { FILT_SHARP, FILT_COLOR, FILT_LCD, FILT_SMOOTH, FILT_COUNT };
extern const char* filt_names[FILT_COUNT];
int filt_scale(int mode);
void filt_apply(int mode, uint32_t* out);

size_t mem_footprint(void);
void log_msg(const char* fmt, ...);
