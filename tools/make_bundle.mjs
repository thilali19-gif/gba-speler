// Maakt een save-pakketje (zelfde formaat als de app) uit een .sav en een stand.
// Gebruik: node tools/make_bundle.mjs <game-id> <save.sav> <stand> <uit.stand> [apparaat] [tijd-ms]
import { readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const [game, savP, stP, out, device = 'Mac (OpenEmu)', at] = process.argv.slice(2);
const sav = readFileSync(savP), state = readFileSync(stP);
const head = Buffer.from(JSON.stringify({ v: 1, savedAt: Number(at) || Date.now(), device, game, savLen: sav.length, stateLen: state.length }));
const hdr = Buffer.alloc(8); hdr.write('GSP1'); hdr.writeUInt32LE(head.length, 4);
writeFileSync(out, gzipSync(Buffer.concat([hdr, head, sav, state])));
console.log(`${out}: ${readFileSync(out).length} bytes`);
