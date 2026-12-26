// Testsuite voor DS Live Team (Gen 4 & Gen 5 decryptie, HUD-weergave, NooDS _ds_read_ram
// en end-to-end verificatie op alle 4 echte DS-ROMs + .dsv saves).
// Draaien: node tests/ds_team.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { performance } from 'node:perf_hooks';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname;
const PROEF_DIR = ROOT + 'test-data/proef/';
const rq = createRequire(import.meta.url);

const extraSource = readFileSync(ROOT + 'docs/extra.js', 'utf8');
const noodsWasm = readFileSync(ROOT + 'docs/noods-core.wasm');

const K = { START: 8, DOWN: 32, A: 256, X: 512 };
const FIXED_CLOCK = Date.parse('2026-12-13T14:00:00');
const realDateNow = Date.now;

const DS_BLOCK_ORDER = [
  'ABCD', 'ABDC', 'ACBD', 'ACDB', 'ADBC', 'ADCB',
  'BACD', 'BADC', 'BCAD', 'BCDA', 'BDAC', 'BDCA',
  'CABD', 'CADB', 'CBAD', 'CBDA', 'CDAB', 'CDBA',
  'DABC', 'DACB', 'DBAC', 'DBCA', 'DCAB', 'DCBA',
];

const GEN4_ENCODE = {
  ' ': 0x01DE, '♂': 0x01BB, '♀': 0x01BC,
  '!': 0x01AB, '?': 0x01AC, ',': 0x01AD, '.': 0x01AE, '…': 0x01AF,
  '/': 0x01B1, "'": 0x01BA, '-': 0x01BE, '+': 0x01BD, ':': 0x01C3,
};
for (let i = 0; i < 10; i++) GEN4_ENCODE[String.fromCharCode(48 + i)] = 0x0121 + i;
for (let i = 0; i < 26; i++) {
  GEN4_ENCODE[String.fromCharCode(65 + i)] = 0x012B + i;
  GEN4_ENCODE[String.fromCharCode(97 + i)] = 0x0145 + i;
}

const GEN5_ENCODE_SPECIAL = { '♂': 0x246D, '♀': 0x246E, '…': 0x246C, '×': 0x2467, '÷': 0x2468 };

function crc16Ccitt(buf, off, len) {
  let crc = 0xFFFF;
  for (let i = 0; i < len; i++) {
    crc ^= buf[off + i] << 8;
    for (let j = 0; j < 8; j++) {
      crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
    }
  }
  return crc;
}

function lcgNext(seed) {
  return (Math.imul(0x41C64E6D, seed) + 0x6073) >>> 0;
}

function encodeGen4Name(name, dv, off) {
  for (let i = 0; i < 11; i++) {
    if (i < name.length) {
      const code = GEN4_ENCODE[name[i]];
      if (code === undefined) throw new Error(`Onbekend Gen4-teken: ${name[i]}`);
      dv.setUint16(off + i * 2, code, true);
    } else {
      dv.setUint16(off + i * 2, 0xFFFF, true);
    }
  }
}

function encodeGen5Name(name, dv, off) {
  for (let i = 0; i < 11; i++) {
    if (i < name.length) {
      const ch = name[i];
      const code = GEN5_ENCODE_SPECIAL[ch] ?? ch.charCodeAt(0);
      dv.setUint16(off + i * 2, code, true);
    } else {
      dv.setUint16(off + i * 2, 0xFFFF, true);
    }
  }
}

/**
 * Bouwt een geldige versleutelde Gen 4 (236 B) of Gen 5 (220 B) party-Pokémon.
 */
function buildDsMon({
  gen = 4,
  sv = 0,
  pid = null,
  sanity = 0,
  species = 25,
  name = 'Pikachu',
  rawNameCodes = null,
  level = 25,
  hp = 60,
  maxhp = 80,
  checksumXor = 0,
} = {}) {
  const stride = gen === 4 ? 236 : 220;
  const mon = new Uint8Array(stride);
  const dv = new DataView(mon.buffer);
  const actualPid = pid !== null ? (pid >>> 0) : (((sv & 31) << 13) | 0x12340005) >>> 0;
  const actualSv = ((actualPid >>> 13) & 31) % 24;
  const order = DS_BLOCK_ORDER[actualSv];

  // Unencrypted 128-byte block area (4 blocks x 32 bytes)
  const plain = new Uint8Array(128);
  const pdv = new DataView(plain.buffer);
  const offA = order.indexOf('A') * 32;
  const offC = order.indexOf('C') * 32;

  pdv.setUint16(offA, species, true);
  if (rawNameCodes) {
    for (let i = 0; i < 11; i++) pdv.setUint16(offC + i * 2, rawNameCodes[i] ?? 0xFFFF, true);
  } else if (gen === 4) {
    encodeGen4Name(name, pdv, offC);
  } else {
    encodeGen5Name(name, pdv, offC);
  }

  let checksum = 0;
  for (let i = 0; i < 64; i++) checksum = (checksum + pdv.getUint16(i * 2, true)) & 0xFFFF;
  const storedChecksum = (checksum ^ checksumXor) & 0xFFFF;

  dv.setUint32(0x00, actualPid, true);
  dv.setUint16(0x04, sanity, true);
  dv.setUint16(0x06, storedChecksum, true);

  let seed = checksum >>> 0;
  for (let i = 0; i < 64; i++) {
    seed = lcgNext(seed);
    const enc = (pdv.getUint16(i * 2, true) ^ (seed >>> 16)) & 0xFFFF;
    dv.setUint16(8 + i * 2, enc, true);
  }

  // Battle stats (0x88.., versleuteld met PID)
  const bat = new Uint8Array(stride - 0x88);
  const bdv = new DataView(bat.buffer);
  bat[4] = level & 0xFF;
  bdv.setUint16(6, hp, true);
  bdv.setUint16(8, maxhp, true);

  seed = actualPid >>> 0;
  const batWords = (stride - 0x88) / 2;
  for (let i = 0; i < batWords; i++) {
    seed = lcgNext(seed);
    const enc = (bdv.getUint16(i * 2, true) ^ (seed >>> 16)) & 0xFFFF;
    dv.setUint16(0x88 + i * 2, enc, true);
  }

  return mon;
}

/* ---------- VM-context voor docs/extra.js + mock DOM ---------- */
function makeMockEl(tag = 'div', id = '') {
  const classes = new Set();
  const children = [];
  const el = {
    tagName: tag.toUpperCase(),
    id,
    type: '',
    hidden: false,
    innerHTML: '',
    textContent: '',
    dataset: {},
    style: {
      props: {},
      setProperty(k, v) { this.props[k] = v; },
    },
    classList: {
      add(c) { classes.add(c); },
      remove(c) { classes.delete(c); },
      toggle(c, force) {
        if (force === undefined) {
          if (classes.has(c)) { classes.delete(c); return false; }
          classes.add(c); return true;
        }
        if (force) classes.add(c); else classes.delete(c);
        return !!force;
      },
      contains(c) { return classes.has(c); },
    },
    get className() { return [...classes].join(' '); },
    set className(v) { classes.clear(); String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c)); },
    appendChild(child) { children.push(child); return child; },
    addEventListener() {},
    querySelectorAll(sel) {
      if (sel === 'button') return children.filter(c => c.tagName === 'BUTTON');
      return [];
    },
  };
  return el;
}

function loadExtraContext() {
  const document = {
    createElement(tag) { return makeMockEl(tag); },
  };
  const sandbox = {
    console, Math, Array, Object, String, Number, Boolean,
    Uint8Array, DataView, ArrayBuffer,
    document,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extraSource, ctx, { filename: 'docs/extra.js' });
  assert.ok(sandbox.window.Extra, 'window.Extra moet geladen zijn');
  return sandbox.window.Extra;
}

function makeHudRoot() {
  const byId = {
    'hud-types': makeMockEl('div', 'hud-types'),
    'hud-match': makeMockEl('div', 'hud-match'),
    'hud-team': makeMockEl('div', 'hud-team'),
    'hud-team-sec': makeMockEl('section', 'hud-team-sec'),
  };
  byId['hud-team-sec'].hidden = true;
  return {
    byId,
    el: {
      querySelector(sel) {
        return sel.startsWith('#') ? (byId[sel.slice(1)] ?? null) : null;
      },
    },
  };
}

function makeFakeRam(entries) {
  const ram = new Uint8Array(0x400000);
  const dv = new DataView(ram.buffer);
  for (const { addr, bytes, u32 } of entries) {
    const off = (addr - 0x02000000) >>> 0;
    if (bytes) ram.set(bytes, off);
    if (u32 !== undefined) dv.setUint32(off, u32 >>> 0, true);
  }
  return (addr, len) => {
    if (addr < 0x02000000 || len <= 0 || addr + len > 0x02400000) return null;
    const off = (addr - 0x02000000) >>> 0;
    return ram.slice(off, off + len);
  };
}

function makeNoodsReadRam(M) {
  return (addr, len) => {
    if (!M._ds_read_ram || len <= 0 || len > 65536) return null;
    const p = M._ds_alloc(len);
    if (!p) return null;
    const n = M._ds_read_ram(addr >>> 0, p, len);
    const out = n === len ? M.HEAPU8.slice(p, p + n) : null;
    M._ds_free(p);
    return out;
  };
}

async function bootNoodsWith(romPath, savBytes) {
  const romU8 = readFileSync(romPath);
  const M = await rq(ROOT + 'docs/noods-core.js')({
    wasmBinary: noodsWasm,
    print() {},
    printErr() {},
  });
  M.FS.mkdir('/g');
  const fd = M.FS.open('/g/spel.nds', 'w');
  M.FS.write(fd, romU8, 0, romU8.length, 0, true);
  M.FS.close(fd);
  M.FS.writeFile('/g/spel.dsv', savBytes);
  return M;
}

function runFrames(M, n, joy = 0) {
  M._ds_set_joy(joy);
  for (let i = 0; i < n; i++) M._ds_run();
}

function tik(M, joy, hold = 6, wait = 20) {
  runFrames(M, hold, joy);
  runFrames(M, wait, 0);
}

const Extra = loadExtraContext();
const toHost = v => (v == null ? v : JSON.parse(JSON.stringify(v)));
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    const detail = await fn();
    passed++;
    console.log('GOED  ' + name + (detail ? ' — ' + detail : ''));
  } catch (err) {
    failed++;
    console.error('FOUT  ' + name);
    console.error('      ' + (err?.stack || err));
  }
}

/* ========================================================================== */
/* 1. Unit-tests op docs/extra.js                                             */
/* ========================================================================== */
await test('1a. Gen 4 decryptDsMon + decodeGen4 voor sv=0, sv=8, sv=23 incl. ♂/♀/spatie/interpunctie', () => {
  const cases = [
    { sv: 0,  species: 155, name: "Cynda ♂!", level: 18, hp: 42, maxhp: 50 },
    { sv: 8,  species: 393, name: "Piplup-♀?", level: 36, hp: 99, maxhp: 112 },
    { sv: 23, species: 493, name: "Mr. 'Ace'", level: 100, hp: 381, maxhp: 381 },
  ];
  for (const c of cases) {
    const mon = buildDsMon({ gen: 4, ...c });
    assert.equal(mon.length, 236);
    const res = Extra.decryptDsMon(mon, 0, 4);
    assert.deepEqual(toHost(res), {
      name: c.name,
      level: c.level,
      hp: c.hp,
      maxhp: c.maxhp,
      species: c.species,
    });
  }
  return `${cases.length} sv-varianten geverifieerd`;
});

await test('1b. Gen 4 fallback-naam "Pokémon" bij lege bijnaam', () => {
  const emptyTerm = buildDsMon({ gen: 4, sv: 5, species: 25, rawNameCodes: [0xFFFF] });
  assert.equal(Extra.decryptDsMon(emptyTerm, 0, 4)?.name, 'Pokémon');

  const onlySpaces = buildDsMon({ gen: 4, sv: 11, species: 25, name: '   ' });
  assert.equal(Extra.decryptDsMon(onlySpaces, 0, 4)?.name, 'Pokémon');

  const rawBuf = new Uint8Array(22);
  assert.equal(Extra.decodeGen4(rawBuf, 0, 11), 'Pokémon');
  return 'leeg / spaties -> "Pokémon"';
});

await test('1c. Gen 4 afwijzing (null) bij corrupte/ongeldige velden', () => {
  // 1-bit checksum fout
  const badCsum = buildDsMon({ gen: 4, sv: 3, species: 25, name: 'Pika', level: 12, hp: 30, maxhp: 35, checksumXor: 1 });
  assert.equal(Extra.decryptDsMon(badCsum, 0, 4), null, '1-bit checksum-fout moet null geven');

  // 1-bit data-flip
  const badData = buildDsMon({ gen: 4, sv: 3, species: 25, name: 'Pika', level: 12, hp: 30, maxhp: 35 });
  badData[20] ^= 0x01;
  assert.equal(Extra.decryptDsMon(badData, 0, 4), null, '1-bit data-flip moet null geven');

  // PRNG(0) nul-slot (volledig 0)
  assert.equal(Extra.decryptDsMon(new Uint8Array(236), 0, 4), null, 'nul-slot moet null geven');

  // sanity !== 0
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 4, sanity: 1 }), 0, 4), null, 'sanity!==0 moet null geven');

  // level = 0 & level = 101
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 4, level: 0 }), 0, 4), null, 'level=0 moet null geven');
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 4, level: 101 }), 0, 4), null, 'level=101 moet null geven');

  // maxhp = 0 & hp > maxhp
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 4, hp: 0, maxhp: 0 }), 0, 4), null, 'maxhp=0 moet null geven');
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 4, hp: 81, maxhp: 80 }), 0, 4), null, 'hp>maxhp moet null geven');

  // species = 0 & species = 494
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 4, species: 0 }), 0, 4), null, 'species=0 moet null geven');
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 4, species: 494 }), 0, 4), null, 'species=494 moet null geven');

  return '10 ongeldige gevallen afgewezen';
});

await test('1d. Gen 5 decryptDsMon + decodeGen5 (Engels, Japans UTF-16LE, ♂/♀)', () => {
  const cases = [
    { sv: 0,  species: 495, name: 'Snivy',     level: 5,  hp: 20, maxhp: 20 },
    { sv: 9,  species: 495, name: 'ツタージャ', level: 14, hp: 38, maxhp: 42 },
    { sv: 17, species: 32,  name: 'Nidoran♂',  level: 22, hp: 50, maxhp: 65 },
    { sv: 23, species: 29,  name: 'Nidoran♀',  level: 21, hp: 10, maxhp: 60 },
  ];
  for (const c of cases) {
    const mon = buildDsMon({ gen: 5, ...c });
    assert.equal(mon.length, 220);
    const res = Extra.decryptDsMon(mon, 0, 5);
    assert.deepEqual(toHost(res), {
      name: c.name,
      level: c.level,
      hp: c.hp,
      maxhp: c.maxhp,
      species: c.species,
    });
  }
  return 'Engels + ツタージャ + ♂/♀ geverifieerd';
});

await test('1e. Gen 5 afwijzing (null) bij checksum-fout, nul-slot, species=650, ongeldige HP/level', () => {
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 5, checksumXor: 1 }), 0, 5), null, 'checksum-fout');
  assert.equal(Extra.decryptDsMon(new Uint8Array(220), 0, 5), null, 'nul-slot');
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 5, species: 650 }), 0, 5), null, 'species=650');
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 5, species: 0 }), 0, 5), null, 'species=0');
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 5, hp: 0, maxhp: 0 }), 0, 5), null, 'maxhp=0');
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 5, hp: 55, maxhp: 50 }), 0, 5), null, 'hp>maxhp');
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 5, level: 0 }), 0, 5), null, 'level=0');
  assert.equal(Extra.decryptDsMon(buildDsMon({ gen: 5, level: 101 }), 0, 5), null, 'level=101');
  return '8 ongeldige Gen 5 gevallen afgewezen';
});

await test('1f. readDsParty + initHud: garbage RAM / ongeldige pointer / maxParty!==6 -> [] en hidden=true', () => {
  const { el, byId } = makeHudRoot();
  const hud = Extra.initHud(el);

  // Garbage RAM
  const garbage = new Uint8Array(0x400000);
  for (let i = 0; i < garbage.length; i++) garbage[i] = (i * 73 + 19) & 0xFF;
  const readGarbage = (addr, len) => garbage.slice((addr - 0x02000000) >>> 0, ((addr - 0x02000000) >>> 0) + len);
  assert.deepEqual(toHost(Extra.readDsParty(readGarbage, 'IPKE')), []);
  hud.updateTeam({ kind: 'ds', readRam: readGarbage }, { id: 'IPKE' });
  assert.equal(byId['hud-team-sec'].hidden, true);

  // Ongeldige pointer (0x00000000 en 0x03000000)
  for (const badPtr of [0x00000000, 0x03000000, 0xDEADBEEF]) {
    const rr = makeFakeRam([{ addr: 0x0211186C, u32: badPtr }]);
    assert.deepEqual(toHost(Extra.readDsParty(rr, 'IPKE')), []);
    hud.updateTeam({ kind: 'ds', readRam: rr }, { id: 'IPKE' });
    assert.equal(byId['hud-team-sec'].hidden, true);
  }

  // maxParty !== 6 (bijv. 5) met geldige pointer
  const base = 0x02200000;
  const rrBadMax = makeFakeRam([
    { addr: 0x0211186C, u32: base },
    { addr: base + 0xD080, u32: 5 },
    { addr: base + 0xD084, u32: 1 },
    { addr: base + 0xD088, bytes: buildDsMon({ gen: 4 }) },
  ]);
  assert.deepEqual(toHost(Extra.readDsParty(rrBadMax, 'IPKE')), []);
  hud.updateTeam({ kind: 'ds', readRam: rrBadMax }, { id: 'IPKE' });
  assert.equal(byId['hud-team-sec'].hidden, true);

  return 'garbage, slechte pointers en maxParty!==6 blijven verborgen';
});

await test('1g. readDsParty + initHud: gevuld team (groen/mid/low HP + <script> XSS-escape)', () => {
  const { el, byId } = makeHudRoot();
  const hud = Extra.initHud(el);

  // Gen 5 (IRAJ, statisch adres) zodat <script> direct in UTF-16LE past
  const m1 = buildDsMon({ gen: 5, sv: 2,  species: 495, name: 'Snivy',    level: 15, hp: 80, maxhp: 100 }); // 80% -> ''
  const m2 = buildDsMon({ gen: 5, sv: 10, species: 498, name: 'Tepig',    level: 16, hp: 35, maxhp: 100 }); // 35% -> ' mid'
  const m3 = buildDsMon({ gen: 5, sv: 19, species: 501, name: '<script>x', level: 17, hp: 10, maxhp: 100 }); // 10% -> ' low'

  const rr = makeFakeRam([
    { addr: 0x0223482C, u32: 6 },
    { addr: 0x02234830, u32: 3 },
    { addr: 0x02234834, bytes: m1 },
    { addr: 0x02234834 + 220, bytes: m2 },
    { addr: 0x02234834 + 440, bytes: m3 },
  ]);

  const list = Extra.readDsParty(rr, 'IRAJ');
  assert.equal(list.length, 3);
  assert.equal(list[2].name, '<script>x');

  hud.updateTeam({ kind: 'ds', readRam: rr }, { id: 'IRAJ' });
  assert.equal(byId['hud-team-sec'].hidden, false, '#hud-team-sec moet zichtbaar zijn');
  const html = byId['hud-team'].innerHTML;
  assert.ok(html.includes('class="hfill" style="width:80%"'), 'HP >50% moet klasse hfill hebben');
  assert.ok(html.includes('class="hfill mid" style="width:35%"'), 'HP 35% moet klasse hfill mid hebben');
  assert.ok(html.includes('class="hfill low" style="width:10%"'), 'HP 10% moet klasse hfill low hebben');
  assert.ok(html.includes('&lt;script&gt;x'), '<script> moet ge-escaped zijn');
  assert.ok(!html.includes('<script>'), 'raw <script> mag nooit in innerHTML voorkomen');

  return '3 Pokémon, HP-balken (80%/35% mid/10% low) & XSS-escape OK';
});

/* ========================================================================== */
/* 2. Echte NooDS WASM integratietest op ALLE 4 echte DS-ROMs + .dsv saves    */
/* ========================================================================== */
await test('2a. _ds_read_ram bounds-checks (vóór ds_load + out-of-range ná ds_load)', async () => {
  Date.now = () => FIXED_CLOCK;
  try {
    const sav = readFileSync(PROEF_DIR + 'heartgold.dsv');
    let M = await bootNoodsWith(ROOT + 'test-data/heartgold.nds', sav);
    const bufPtr = M._ds_alloc(64);
    assert.ok(bufPtr > 0, '_ds_alloc moet een geldig adres geven');

    // Vóór ds_load -> 0
    assert.equal(M._ds_read_ram(0x02000000, bufPtr, 4), 0, 'vóór ds_load moet _ds_read_ram 0 teruggeven');

    // Laad ROM
    assert.equal(M._ds_load(), 1, 'ds_load moet slagen');

    // Out-of-range & ongeldige lengtes -> 0
    assert.equal(M._ds_read_ram(0x01FFFFFF, bufPtr, 4), 0, '0x01FFFFFF moet 0 geven');
    assert.equal(M._ds_read_ram(0x02400000, bufPtr, 4), 0, '0x02400000 moet 0 geven');
    assert.equal(M._ds_read_ram(0x023FFFF0, bufPtr, 32), 0, '0x023FFFF0 + 32 (over grens) moet 0 geven');
    assert.equal(M._ds_read_ram(0x02000000, bufPtr, 0), 0, 'len=0 moet 0 geven');
    assert.equal(M._ds_read_ram(0x02000000, bufPtr, 70000), 0, 'len=70000 moet 0 geven');

    // Geldige read binnen bereik -> len
    assert.equal(M._ds_read_ram(0x02000000, bufPtr, 4), 4, 'geldige read op 0x02000000 moet 4 geven');

    M._ds_free(bufPtr);
    M = null;
    global.gc?.();
    return 'alle 6 bounds-checks + geldige read OK';
  } finally {
    Date.now = realDateNow;
  }
});

const DS_ROMS = [
  { id: 'IPKE', slug: 'heartgold', rom: 'test-data/heartgold.nds', sav: 'test-data/proef/heartgold.dsv' },
  { id: 'CPUE', slug: 'platinum',  rom: 'test-data/platinum.nds',  sav: 'test-data/proef/platinum.dsv' },
  { id: 'IREO', slug: 'black2',    rom: 'test-data/black2.nds',    sav: 'test-data/proef/black2.dsv' },
  { id: 'IRAJ', slug: 'white',     rom: 'test-data/white.nds',     sav: 'test-data/proef/white.dsv' },
];

for (const game of DS_ROMS) {
  await test(`2b. NooDS live RAM: ${game.id} (${game.slug}) titelscherm + in-game`, async () => {
    assert.ok(existsSync(ROOT + game.rom), `ROM ontbreekt: ${game.rom}`);
    assert.ok(existsSync(ROOT + game.sav), `save ontbreekt: ${game.sav}`);

    Date.now = () => FIXED_CLOCK;
    try {
      const sav = readFileSync(ROOT + game.sav);
      let M = await bootNoodsWith(ROOT + game.rom, sav);
      assert.equal(M._ds_load(), 1, `ds_load mislukt voor ${game.slug}`);
      const readRam = makeNoodsReadRam(M);

      // Titelscherm (na 120 frames): mag niet crashen en moet [] geven
      runFrames(M, 120);
      const titleParty = Extra.readDsParty(readRam, game.id);
      assert.deepEqual(toHost(titleParty), [], `${game.id} op titelscherm moet [] teruggeven`);

      // In-game (tot totaal 1934 frames, zelfde sequentie als tests/ds_geheugen.mjs)
      runFrames(M, 480); // totaal 600
      for (let i = 0; i < 8; i++) tik(M, K.START, 6, 60); // +528 = 1128
      runFrames(M, 200); // 1328
      tik(M, K.A, 6, 100); // +106 = 1434
      runFrames(M, 500); // 1934

      // Controleer exact maxParty === 6 en partyCount === 0 in levend RAM
      const cfg = Extra.DS_PARTY[game.id];
      let countAddr;
      if (cfg.ptr) {
        const pb = readRam(cfg.ptr, 4);
        assert.ok(pb && pb.length === 4, `${game.id} pointer uitlezen mislukt`);
        const base = new DataView(pb.buffer, pb.byteOffset, 4).getUint32(0, true);
        assert.ok(base >= 0x02000000 && base < 0x023FF000, `${game.id} ongeldige base pointer 0x${base.toString(16)}`);
        countAddr = (base + cfg.countOff) >>> 0;
      } else {
        countAddr = cfg.count;
      }
      const hdr = readRam(countAddr - 4, 8);
      assert.ok(hdr && hdr.length === 8, `${game.id} party-header uitlezen mislukt`);
      const hdv = new DataView(hdr.buffer, hdr.byteOffset, 8);
      const maxParty = hdv.getUint32(0, true);
      const partyCount = hdv.getUint32(4, true);
      assert.equal(maxParty, 6, `${game.id} maxParty moet 6 zijn, kreeg ${maxParty}`);
      assert.equal(partyCount, 0, `${game.id} partyCount moet 0 zijn, kreeg ${partyCount}`);

      const t0 = performance.now();
      const inGameParty = Extra.readDsParty(readRam, game.id);
      const elapsedMs = performance.now() - t0;
      assert.deepEqual(toHost(inGameParty), [], `${game.id} in-game lege save moet [] teruggeven`);
      assert.ok(elapsedMs < 10, `${game.id} readDsParty duurde ${elapsedMs.toFixed(2)} ms (max 10 ms)`);

      M = null;
      global.gc?.();
      return `maxParty=${maxParty}, count=${partyCount}, readDsParty=${elapsedMs.toFixed(2)} ms`;
    } finally {
      Date.now = realDateNow;
    }
  });
}

/* ========================================================================== */
/* 3. End-to-end gevuld team in echte NooDS RAM (in-memory, test-data intact) */
/* ========================================================================== */
await test('3a. E2E gevuld team in echte NooDS RAM: HeartGold (IPKE, Gen 4)', async () => {
  const savCopy = Uint8Array.from(readFileSync(PROEF_DIR + 'heartgold.dsv'));
  const dv = new DataView(savCopy.buffer);

  // HeartGold actieve slot 1 @ 0x40000, block size 0xF628, CRC16 op +0xF626 over len 0xF618
  const base = 0x40000;
  const blockSize = 0xF628;
  const teamExpected = [
    { species: 155, name: 'Cyndaquil', level: 12, hp: 31, maxhp: 36, sv: 4 },
    { species: 179, name: 'Mareep ♂',  level: 15, hp: 14, maxhp: 45, sv: 19 },
  ];

  dv.setUint32(base + 0x90, 6, true);
  dv.setUint32(base + 0x94, teamExpected.length, true);
  for (let i = 0; i < teamExpected.length; i++) {
    const mon = buildDsMon({ gen: 4, ...teamExpected[i] });
    savCopy.set(mon, base + 0x98 + i * 236);
  }
  const newCrc = crc16Ccitt(savCopy, base, blockSize - 0x10);
  dv.setUint16(base + blockSize - 2, newCrc, true);

  Date.now = () => FIXED_CLOCK;
  try {
    let M = await bootNoodsWith(ROOT + 'test-data/heartgold.nds', savCopy);
    assert.equal(M._ds_load(), 1, 'HeartGold ds_load mislukt');
    const readRam = makeNoodsReadRam(M);

    runFrames(M, 600);
    for (let i = 0; i < 8; i++) tik(M, K.START, 6, 60);
    runFrames(M, 200);
    tik(M, K.A, 6, 100);
    runFrames(M, 500);

    const live = Extra.readDsParty(readRam, 'IPKE');
    assert.deepEqual(toHost(live), teamExpected.map(({ name, level, hp, maxhp, species }) => ({
      name, level, hp, maxhp, species,
    })));

    M = null;
    global.gc?.();
    return live.map(p => `${p.name} Lv${p.level} (${p.hp}/${p.maxhp})`).join(', ');
  } finally {
    Date.now = realDateNow;
  }
});

await test('3b. E2E gevuld team in echte NooDS RAM: Black 2 (IREO, Gen 5)', async () => {
  const savCopy = Uint8Array.from(readFileSync(PROEF_DIR + 'black2.dsv'));
  const dv = new DataView(savCopy.buffer);

  // Black 2 party block @ 0x18E00, len 0x534, CRC16 @ 0x19336 + mirror @ 0x25F34, table CRC16 @ 0x25FA2 over 0x25F00..0x25F93
  const partyOff = 0x18E00;
  const partyLen = 0x534;
  const teamExpected = [
    { species: 495, name: 'Snivy',     level: 14, hp: 38, maxhp: 40, sv: 2 },
    { species: 447, name: 'Riolu ♀',   level: 18, hp: 12, maxhp: 48, sv: 21 },
  ];

  dv.setUint32(partyOff + 0x00, 6, true);
  dv.setUint32(partyOff + 0x04, teamExpected.length, true);
  for (let i = 0; i < teamExpected.length; i++) {
    const mon = buildDsMon({ gen: 5, ...teamExpected[i] });
    savCopy.set(mon, partyOff + 0x08 + i * 220);
  }
  const partyCrc = crc16Ccitt(savCopy, partyOff, partyLen);
  dv.setUint16(partyOff + partyLen + 2, partyCrc, true);
  dv.setUint16(0x25F34, partyCrc, true);
  const tableCrc = crc16Ccitt(savCopy, 0x25F00, 0x94);
  dv.setUint16(0x25FA2, tableCrc, true);

  Date.now = () => FIXED_CLOCK;
  try {
    let M = await bootNoodsWith(ROOT + 'test-data/black2.nds', savCopy);
    assert.equal(M._ds_load(), 1, 'Black 2 ds_load mislukt');
    const readRam = makeNoodsReadRam(M);

    runFrames(M, 600);
    for (let i = 0; i < 8; i++) tik(M, K.START, 6, 60);
    runFrames(M, 200);
    tik(M, K.A, 6, 100);
    runFrames(M, 500);

    const live = Extra.readDsParty(readRam, 'IREO');
    assert.deepEqual(toHost(live), teamExpected.map(({ name, level, hp, maxhp, species }) => ({
      name, level, hp, maxhp, species,
    })));

    M = null;
    global.gc?.();
    return live.map(p => `${p.name} Lv${p.level} (${p.hp}/${p.maxhp})`).join(', ');
  } finally {
    Date.now = realDateNow;
  }
});

console.log(`\nResultaat: ${passed} geslaagd, ${failed} gefaald`);
process.exit(failed ? 1 : 0);
