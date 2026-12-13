// Eén test voor alles: node tests/alles.mjs   (duurt ± 1 minuut; "--ref" maakt nieuwe vergelijkbeelden, bekijk die dan zelf)
// Nodig: test-data/ met de zes spellen en test-data/proef/ (staat niet in git).
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';

const R = new URL('..', import.meta.url).pathname, D = R + 'test-data/', rq = createRequire(import.meta.url);
const REF = process.argv.includes('--ref');
const K = { START: 8, DOWN: 32, A: 256, X: 512 };
let fout = 0;
const meld = (ok, doel, uitslag) => { if (!ok) fout++; console.log((ok ? 'GOED  ' : 'FOUT  ') + doel.padEnd(52) + uitslag); };

// Vaste klok, zodat elk beeld herhaalbaar is
let klok = Date.parse('2026-12-13T14:00:00'); Date.now = () => klok;

const BOUW = { web: 'docs/noods-core.js', tv: 'tv-app/ds-core.js' };
async function ds(bouw, rom, sav) {
  const js = R + BOUW[bouw], M = await rq(js)({ wasmBinary: readFileSync(js.replace('.js', '.wasm')), print() {}, printErr() {} });
  M.FS.mkdir('/g'); M.FS.writeFile('/g/spel.nds', readFileSync(D + rom + '.nds'));
  if (sav) M.FS.writeFile('/g/spel.dsv', sav);
  if (!M._ds_load()) throw Error('laden mislukt: ' + rom);
  const e = {
    audio: 0, beelden: 0,
    run(n = 1, j = 0) { M._ds_set_joy(j); for (let i = 0; i < n; i++) { M._ds_run(); e.audio += M._ds_audio_frames(); e.beelden++; } },
    tik(j, h = 6, w = 20) { e.run(h, j); e.run(w); },
    beeld: () => Buffer.from(M.HEAPU8.slice(M._ds_fb(), M._ds_fb() + 256 * 384 * 4)),
    hash: () => createHash('sha1').update(e.beeld()).digest('hex'),
    stand() { const n = M._ds_state_save(); return Buffer.from(M.HEAPU8.slice(M._ds_state_ptr(), M._ds_state_ptr() + n)); },
    laad(s) { const p = M._ds_alloc(s.length); M.HEAPU8.set(s, p); const ok = M._ds_state_load(p, s.length); M._ds_free(p); return ok; },
    save() { M._ds_sav_flush(); return Buffer.from(M.FS.readFile('/g/spel.dsv')); },
  };
  return e;
}
const verschil = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) if (i % 4 !== 3) s += Math.abs(a[i] - b[i]); return s / (a.length * 0.75); };

// 1. GBA-spellen (motor voor Mac, iPhone en tv)
try { const u = execFileSync('node', [R + 'tests/core_test.mjs'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); meld(true, 'GBA-motor: starten, opslaan, laden', u.trim().split('\n').at(-1)); }
catch (e) { meld(false, 'GBA-motor: starten, opslaan, laden', String(e.stdout || e).trim().split('\n').at(-1)); }

// 2. DS-spellen
for (const rom of ['platinum', 'heartgold', 'black2', 'white']) {
  const refBestand = D + 'proef/' + rom + '.ref';
  for (const bouw of ['web', 'tv']) {
    const naam = rom + ' (' + bouw + ') ';
    const sav = readFileSync(D + 'proef/' + rom + '.dsv');
    const e = await ds(bouw, rom, sav);
    const t = performance.now(); e.run(600); for (let i = 0; i < 8; i++) e.tik(K.START, 6, 60); e.run(200);
    e.tik(K.A, 6, 100); e.run(500);
    const fps = e.beelden / (performance.now() - t) * 1000, geluid = e.audio / e.beelden;
    meld(fps >= 120, naam + 'snelheid op deze Mac >= 120 beelden/s', fps.toFixed(0));
    meld(geluid > 546 && geluid < 549, naam + 'geluid 547 per beeld', geluid.toFixed(1));
    if (REF && bouw === 'web') writeFileSync(refBestand, e.beeld());
    const d = existsSync(refBestand) ? verschil(e.beeld(), readFileSync(refBestand)) : 999;
    meld(d < 3, naam + 'save na koude start: zelfde plek', 'afwijking ' + d.toFixed(2));
    meld(e.save().length >= 524288, naam + 'save-bestand compleet', e.save().length + ' bytes');
    // Stand op het ene apparaat bewaren, op het andere verder
    const s = e.stand(), g = await ds(bouw === 'web' ? 'tv' : 'web', rom); g.run(30);
    const ok = g.laad(s); let gelijk = ok;
    for (let i = 0; i < 10 && gelijk; i++) { for (const x of [e, g]) { x.tik(i % 2 ? K.A : K.DOWN, 6, 24); } gelijk = e.hash() === g.hash(); }
    meld(gelijk, naam + 'verder op ander apparaat: beeld gelijk', (s.length / 1e6).toFixed(1) + ' MB');
  }
}

// 3. Bewaren op 40 achtereenvolgende momenten terwijl een menu opent (hier liep het spel eerst vast)
{
  const e = await ds('web', 'black2'); e.run(30); e.laad(readFileSync(D + 'proef/black2-menu.st')); e.run(30); e.run(6, K.X);
  let goed = 0;
  for (let i = 0; i < 40; i++) { const l = await ds(i % 2 ? 'tv' : 'web', 'black2'); l.run(30); l.laad(e.stand()); l.run(60); const a = l.hash(); l.tik(K.DOWN, 6, 40); if (a !== l.hash()) goed++; e.run(1); }
  meld(goed === 40, 'nooit vast na laden: 40 momenten', goed + '/40');
}

// 4. Klok: het spel moet de echte tijd zien
{
  const beeld = async uur => { klok = Date.parse('2026-12-13T' + uur + ':30:00'); const e = await ds('web', 'black2'); e.run(30); e.laad(readFileSync(D + 'proef/black2-menu.st')); e.run(400); e.tik(K.X, 6, 200); return e.beeld(); };
  const a = await beeld('09'), b = await beeld('21'); meld(verschil(a, b) > 0, 'klok loopt mee (9:30 en 21:30 verschillen)', verschil(a, b).toFixed(3));
}
console.log(fout ? `\n${fout} FOUT` : '\nALLES GOED'); process.exit(fout ? 1 : 0);
