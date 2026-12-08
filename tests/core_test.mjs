// Test de WebAssembly-motor in Node: laden, save, stand, snelheid.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const GbaCore = require('../docs/gba-core.js');
const M = await GbaCore({ locateFile: f => new URL('../docs/' + f, import.meta.url).pathname });
const rom = readFileSync('test-data/firered.gba'), sav = readFileSync('test-data/firered.sav'), st = readFileSync('test-data/firered.state');
const p = M._gs_alloc(rom.length); M.HEAPU8.set(rom, p);
console.log('laden:', M._gs_load(p, rom.length));
M.HEAPU8.set(sav.subarray(0, M._gs_sav_cap()), M._gs_sav());
const sp = M._gs_alloc(st.length); M.HEAPU8.set(st, sp);
console.log('OpenEmu-stand laden:', M._gs_state_load(sp, st.length));
let t = performance.now(); for (let i = 0; i < 3000; i++) M._gs_run();
const fps = 3000 / ((performance.now() - t) / 1000);
const fb = new Uint32Array(M.HEAPU8.buffer, M._gs_fb(), 240 * 160); const colors = new Set(fb).size;
console.log(`ongeremd ${fps.toFixed(0)} fps (${(fps / 59.7275).toFixed(1)}x), ${colors} kleuren, savgrootte ${M._gs_sav_size()}, stand ${M._gs_state_save()} bytes`);
