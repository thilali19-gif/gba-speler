// Test van de DS-motor in Node: laden, frames draaien, snelheid, beeld, save-bestand.
// Gebruik: node tests/ds_core_test.mjs <spel.nds> [frames]
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const DsCore = require('../docs/ds-core.js');
const [romPath, nArg] = process.argv.slice(2);
const N = Number(nArg) || 900;
const M = await DsCore();
M.FS.mkdir('/g');
M.FS.writeFile('/g/spel.nds', readFileSync(romPath));
if (!M._ds_load()) { console.log('❌ laden mislukt'); process.exit(1); }
console.log('✅ spel geladen');
const t0 = performance.now(); let audio = 0;
const press = (bits, f) => (f % 120 > 100 ? bits : 0);   // af en toe Start/A drukken
for (let f = 0; f < N; f++) { M._ds_set_joy(press((1 << 3) | (1 << 8), f)); M._ds_run(); audio += M._ds_audio_frames(); }
const dt = (performance.now() - t0) / 1000;
console.log(`frames ${N} in ${dt.toFixed(1)} s = ${(N / dt).toFixed(0)} fps (${(N / dt / 60).toFixed(1)}× echte snelheid), audio ${(audio / N).toFixed(0)} samples/frame`);
const fb = new Uint32Array(M.HEAPU32.buffer, M._ds_fb(), 256 * 384);
const colors = new Set(); for (let i = 0; i < fb.length; i += 7) colors.add(fb[i]);
console.log(`beeld: ${colors.size} kleuren`);
// beeld als PPM opslaan om te bekijken
const ppm = Buffer.alloc(256 * 384 * 3); for (let i = 0; i < fb.length; i++) { const c = fb[i]; ppm[i * 3] = c & 255; ppm[i * 3 + 1] = (c >> 8) & 255; ppm[i * 3 + 2] = (c >> 16) & 255; }
writeFileSync('/tmp/ds_frame.ppm', Buffer.concat([Buffer.from('P6 256 384 255\n'), ppm]));
console.log('bestanden in /g:', M.FS.readdir('/g').join(', '));
const n = M._ds_state_save(); console.log('stand:', (n / 1024 / 1024).toFixed(1), 'MB');
const st = M.HEAPU8.slice(M._ds_state_ptr(), M._ds_state_ptr() + n);
const p = M._ds_alloc(n); M.HEAPU8.set(st, p); console.log('stand terugzetten:', M._ds_state_load(p, n) ? '✅' : '❌');
