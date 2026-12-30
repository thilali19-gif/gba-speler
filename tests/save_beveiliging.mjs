// Waterdichte test voor save-beveiliging in de ECHTE docs/app.js (via node:vm, geen overgetypte functies).
// Draaien: node tests/save_beveiliging.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname;
const appSource = readFileSync(ROOT + 'docs/app.js', 'utf8');
const fireredSav = new Uint8Array(readFileSync(ROOT + 'test-data/firered.sav'));
const heartgoldDsv = new Uint8Array(readFileSync(ROOT + 'test-data/proef/heartgold.dsv'));

// Bouw een realistische 122-byte DeSmuME-footer met niet-0x00/0xFF metadata-bytes en de exacte 16-byte marker op het einde.
function makeDesmumeFooter() {
  const footer = new Uint8Array(122);
  // Realistische DeSmuME footer-header + binaire velden (meer dan 16 bytes ongelijk aan 0x00/0xFF)
  const head = new TextEncoder().encode('|<--Snip above here to create a raw sav by excluding this DeSmuME savedata footer:');
  footer.set(head.subarray(0, Math.min(head.length, 106)), 0);
  for (let i = head.length; i < 106; i++) footer[i] = 0x41 + (i % 20);
  const marker = new TextEncoder().encode('|-DESMUME SAVE-|'); // exact 16 bytes
  footer.set(marker, 122 - 16);
  return footer;
}

function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

// Maak een minimale geldige GBA-ROM header (0xB2 === 0x96, code 'BPRE')
function makeFakeGbaRom(code = 'BPRE') {
  const rom = new Uint8Array(0x400);
  rom[0xB2] = 0x96;
  const title = new TextEncoder().encode('POKEMON FIRE');
  rom.set(title, 0xA0);
  rom.set(new TextEncoder().encode(code), 0xAC);
  return rom;
}

// Maak een geïsoleerde sandbox die de ECHTE docs/app.js laadt met minimale browser-mocks
async function createAppSandbox() {
  const kvStore = new Map();
  const elements = new Map();
  const toasts = [];
  const cloudLog = [];
  const fetchLog = [];
  let fetchHandler = async (url, opts) => ({ ok: false, status: 404, json: async () => ({}) });

  // Configureerbare mock GBA-emulator state
  const emu = {
    sav: new Uint8Array(131072).fill(0xFF),
    state: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    runs: 0,
  };

  function makeClassList(el) {
    const set = new Set();
    return {
      add(...cs) { cs.forEach(c => set.add(c)); },
      remove(...cs) { cs.forEach(c => set.delete(c)); },
      toggle(c, force) {
        if (force === undefined) { if (set.has(c)) { set.delete(c); return false; } set.add(c); return true; }
        if (force) set.add(c); else set.delete(c);
        return !!force;
      },
      contains(c) { return set.has(c); },
    };
  }

  function getEl(id) {
    if (!elements.has(id)) {
      let _text = '';
      let _cls = '';
      const el = {
        id,
        hidden: id === 'menu',
        innerHTML: '',
        value: '',
        style: {},
        dataset: {},
        width: 240,
        height: 160,
        clientWidth: 800,
        clientHeight: 600,
        classList: null,
        get textContent() { return _text; },
        set textContent(v) {
          _text = String(v);
          if (id === 'toast') toasts.push(_text);
          if (id === 'cloud') cloudLog.push({ className: _cls, text: _text });
        },
        get className() { return _cls; },
        set className(v) { _cls = String(v); },
        addEventListener() {},
        removeEventListener() {},
        appendChild() {},
        click() {},
        setAttribute() {},
        scrollIntoView() {},
        getBoundingClientRect() { return { left: 0, top: 0, width: 256, height: 192 }; },
        getContext() {
          return {
            createImageData(w, h) { return { data: new Uint8ClampedArray(w * h * 4), width: w, height: h }; },
            putImageData() {},
            clearRect() {},
          };
        },
      };
      el.classList = makeClassList(el);
      elements.set(id, el);
    }
    return elements.get(id);
  }

  // Mock IndexedDB op basis van kvStore
  const indexedDB = {
    open() {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      const dbObj = {
        createObjectStore() {},
        transaction(_name, _mode) {
          const tx = {
            oncomplete: null,
            onerror: null,
            objectStore() {
              return {
                get(k) {
                  const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => { r.result = kvStore.get(k); r.onsuccess?.(); });
                  return r;
                },
                put(v, k) {
                  kvStore.set(k, v);
                  queueMicrotask(() => { tx.oncomplete?.(); });
                  return {};
                },
              };
            },
          };
          return tx;
        },
      };
      queueMicrotask(() => {
        req.result = dbObj;
        req.onupgradeneeded?.();
        req.onsuccess?.();
      });
      return req;
    },
  };

  // Mock GbaCore WASM module gebruikt door bootGba() in docs/app.js
  async function GbaCore() {
    const HEAP = new Uint8Array(1024 * 1024);
    const FB_OFF = 0;
    const SAV_OFF = 240 * 160 * 4;
    const STATE_OFF = SAV_OFF + 256 * 1024;
    let allocOff = STATE_OFF + 128 * 1024;
    return {
      HEAPU8: HEAP,
      HEAP16: new Int16Array(HEAP.buffer),
      _gs_alloc(n) { const p = allocOff; allocOff += (n + 15) & ~15; return p; },
      _gs_free() {},
      _gs_load() { return 1; },
      _gs_run() { emu.runs++; },
      _gs_set_joy() {},
      _gs_fb() { return FB_OFF; },
      _gs_audio_frames() { return 0; },
      _gs_audio() { return 0; },
      _gs_sav() {
        HEAP.set(emu.sav, SAV_OFF);
        return SAV_OFF;
      },
      _gs_sav_cap() { return 131072; },
      _gs_sav_size() { return emu.sav.length; },
      _gs_state_save() {
        HEAP.set(emu.state, STATE_OFF);
        return emu.state.length;
      },
      _gs_state_ptr() { return STATE_OFF; },
      _gs_state_load() { return 1; },
    };
  }

  const documentElement = { classList: makeClassList({}), dataset: {} };
  const document = {
    hidden: false,
    documentElement,
    head: { appendChild() {} },
    getElementById: getEl,
    querySelectorAll() { return []; },
    querySelector() { return null; },
    createElement() { return getEl('tmp_' + Math.random()); },
    elementFromPoint() { return null; },
    addEventListener() {},
  };

  const sandbox = {
    console,
    Math, Date, JSON, Array, Object, Map, Set, Uint8Array, Uint32Array, Uint8ClampedArray, Int16Array, DataView, ArrayBuffer, Error, Promise, Number, String, Boolean, RegExp,
    TextEncoder, TextDecoder, Blob, Response, CompressionStream, DecompressionStream, URLSearchParams, AbortSignal,
    atob, btoa, performance, encodeURIComponent, decodeURIComponent,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
    clearTimeout,
    requestAnimationFrame: () => 1,
    location: { hostname: '127.0.0.1', search: '', hash: '', pathname: '/docs/index.html', origin: 'http://127.0.0.1' },
    history: { replaceState() {} },
    navigator: { userAgent: 'Mozilla/5.0 (Macintosh)', maxTouchPoints: 0, getGamepads: () => [] },
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ paddingLeft: '0', paddingRight: '0', paddingTop: '0', paddingBottom: '0' }),
    addEventListener() {},
    removeEventListener() {},
    document,
    indexedDB,
    GbaCore,
    fetch: async (url, opts = {}) => {
      fetchLog.push({ method: (opts.method || 'GET').toUpperCase(), url: String(url), body: opts.body });
      return fetchHandler(String(url), opts);
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(appSource, ctx, { filename: 'docs/app.js' });
  // Wacht kort tot async init() klaar is
  await new Promise(r => setTimeout(r, 30));

  assert.ok(sandbox.window.GS, 'window.GS moet beschikbaar zijn op 127.0.0.1');

  // Helper om een echte gecomprimeerde GSP1-bundle te bouwen (via dezelfde packBundle uit docs/app.js!)
  async function packGsp1(bundle) {
    return vm.runInContext('packBundle', ctx)(bundle);
  }
  function b64Encode(u8) {
    return Buffer.from(u8).toString('base64');
  }

  return {
    GS: sandbox.window.GS,
    ctx,
    emu,
    kvStore,
    getEl,
    toasts,
    cloudLog,
    fetchLog,
    setFetchHandler(fn) { fetchHandler = fn; },
    packGsp1,
    b64Encode,
  };
}

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log('GOED  ' + name);
  } catch (err) {
    failed++;
    console.error('FOUT  ' + name);
    console.error('      ' + (err?.stack || err));
  }
}

/* ========================================================================== */
/* TEST 1, 2, 3: savHasData op lege & echte GBA- en DS-saves                  */
/* ========================================================================== */
await test('1. Lege GBA-saves (128KB 0xFF, 128KB 0x00, Uint8Array(0)) -> savHasData === false', async () => {
  const { GS } = await createAppSandbox();
  assert.equal(GS.savHasData(new Uint8Array(131072).fill(0xFF)), false, '128KB 0xFF moet leeg zijn');
  assert.equal(GS.savHasData(new Uint8Array(131072).fill(0x00)), false, '128KB 0x00 moet leeg zijn');
  assert.equal(GS.savHasData(new Uint8Array(0)), false, 'Uint8Array(0) moet leeg zijn');
  assert.equal(GS.savHasData(null), false, 'null moet leeg zijn');
});

await test('2. Lege DS-saves (512KB 0xFF/0x00 + 122-byte DeSmuME footer) -> savHasData === false', async () => {
  const { GS } = await createAppSandbox();
  const footer = makeDesmumeFooter();
  assert.equal(footer.length, 122, 'DeSmuME footer moet exact 122 bytes zijn');
  const emptyDsFF = concatBytes(new Uint8Array(524288).fill(0xFF), footer);
  const emptyDs00 = concatBytes(new Uint8Array(524288).fill(0x00), footer);
  assert.equal(emptyDsFF.length, 524288 + 122);
  assert.equal(GS.savHasData(emptyDsFF), false, '512KB 0xFF + DeSmuME footer moet als leeg herkend worden');
  assert.equal(GS.savHasData(emptyDs00), false, '512KB 0x00 + DeSmuME footer moet als leeg herkend worden');
});

await test('3. Echte saves (firered.sav, heartgold.dsv, heartgold.dsv + DeSmuME footer) -> savHasData === true', async () => {
  const { GS } = await createAppSandbox();
  const hgWithFooter = concatBytes(heartgoldDsv, makeDesmumeFooter());
  assert.equal(GS.savHasData(fireredSav), true, 'test-data/firered.sav moet als gevuld herkend worden');
  assert.equal(GS.savHasData(heartgoldDsv), true, 'test-data/proef/heartgold.dsv moet als gevuld herkend worden');
  assert.equal(GS.savHasData(hgWithFooter), true, 'heartgold.dsv + 122-byte footer moet als gevuld herkend worden');
});

/* ========================================================================== */
/* TEST 4: saveCloud()                                                        */
/* ========================================================================== */
await test('4a. saveCloud() weigert lege save te pushen wanneer cloud.sha al gezet is', async () => {
  const sb = await createAppSandbox();
  const { GS, emu, toasts, fetchLog, getEl } = sb;

  // Zet spel en start met lege lokale save
  await GS.db.setBig('romfile:BPRE.gba', makeFakeGbaRom('BPRE'));
  await GS.db.set('rommeta', { id: 'BPRE', name: 'Pokémon FireRed', kind: 'gba', key: 'romfile:BPRE.gba' });
  emu.sav = new Uint8Array(131072).fill(0xFF);
  await vm.runInContext('romInfo = { id: "BPRE", name: "Pokémon FireRed", kind: "gba" };', sb.ctx);
  await GS.startGame();

  // Simuleer een vuile lege save en bestaande cloud.sha
  GS.setDirty();
  await GS.saveLocal();
  assert.equal(GS.savHasData(GS.local.sav), false, 'lokale save is leeg');

  GS.cloud.token = 'test-token';
  GS.cloud.sha = 'bestaande-sha-123';
  fetchLog.length = 0;
  toasts.length = 0;

  await GS.saveCloud(true);

  const puts = fetchLog.filter(r => r.method === 'PUT');
  assert.equal(puts.length, 0, 'Er mag GEEN PUT naar GitHub worden gedaan');
  assert.equal(getEl('cloud').className, 'cloud err', 'setCloud("err", ...) moet gezet zijn');
  assert.equal(getEl('cloud').textContent, 'Leeg spel wordt niet over je oude save opgeslagen');
  assert.ok(toasts.includes('Leeg spel wordt niet over je oude save opgeslagen'), 'Toast-melding moet getoond zijn');
});

await test('4b. saveCloud() weigert lege save wanneer cloud.sha null is maar cloud.pull() gevulde online save vindt', async () => {
  const sb = await createAppSandbox();
  const { GS, emu, toasts, fetchLog, getEl, packGsp1, b64Encode } = sb;

  await GS.db.setBig('romfile:BPRE.gba', makeFakeGbaRom('BPRE'));
  await GS.db.set('rommeta', { id: 'BPRE', name: 'Pokémon FireRed', kind: 'gba', key: 'romfile:BPRE.gba' });
  emu.sav = new Uint8Array(131072).fill(0xFF);
  await vm.runInContext('romInfo = { id: "BPRE", name: "Pokémon FireRed", kind: "gba" };', sb.ctx);
  await GS.startGame();

  GS.setDirty();
  await GS.saveLocal();
  assert.equal(GS.savHasData(GS.local.sav), false);

  // Bouw een gevulde online bundle met echte FireRed-save
  const onlinePacked = await packGsp1({
    savedAt: Date.now() - 60000,
    device: 'Mac',
    game: 'BPRE',
    sav: fireredSav,
    state: new Uint8Array([9, 8, 7, 6]),
  });

  sb.setFetchHandler(async (url, opts) => {
    if ((opts.method || 'GET') === 'GET' && url.includes('BPRE.stand')) {
      return { ok: true, status: 200, json: async () => ({ sha: 'online-sha-999', content: b64Encode(onlinePacked) }) };
    }
    throw new Error('Onverwachte fetch: ' + opts.method + ' ' + url);
  });

  GS.cloud.token = 'test-token';
  GS.cloud.sha = null; // nog onbekend!
  fetchLog.length = 0;
  toasts.length = 0;

  await GS.saveCloud(true);

  const gets = fetchLog.filter(r => r.method === 'GET');
  const puts = fetchLog.filter(r => r.method === 'PUT');
  assert.equal(gets.length, 1, 'Moet eerst online controleren via cloud.pull() (GET)');
  assert.equal(puts.length, 0, 'Er mag GEEN PUT worden uitgevoerd');
  assert.equal(getEl('cloud').className, 'cloud err');
  assert.equal(getEl('cloud').textContent, 'Leeg spel wordt niet over je oude save opgeslagen');
  assert.ok(toasts.includes('Leeg spel wordt niet over je oude save opgeslagen'), 'Dezelfde toast-melding moet getoond zijn');
});

await test('4c. saveCloud() pusht een echte gevulde save wél naar de kluis en werkt pushedAt bij', async () => {
  const sb = await createAppSandbox();
  const { GS, emu, fetchLog } = sb;

  await GS.db.setBig('romfile:BPRE.gba', makeFakeGbaRom('BPRE'));
  await GS.db.set('rommeta', { id: 'BPRE', name: 'Pokémon FireRed', kind: 'gba', key: 'romfile:BPRE.gba' });
  emu.sav = fireredSav.slice();
  await vm.runInContext('romInfo = { id: "BPRE", name: "Pokémon FireRed", kind: "gba" };', sb.ctx);
  await GS.startGame();

  GS.setDirty();
  await GS.saveLocal();
  assert.equal(GS.savHasData(GS.local.sav), true, 'lokale save moet gevuld zijn');

  sb.setFetchHandler(async (url, opts) => {
    if (opts.method === 'PUT' && url.includes('BPRE.stand')) {
      return { ok: true, status: 200, json: async () => ({ content: { sha: 'nieuwe-sha-777' } }) };
    }
    throw new Error('Onverwachte fetch: ' + opts.method + ' ' + url);
  });

  GS.cloud.token = 'test-token';
  GS.cloud.sha = 'oude-sha-111';
  fetchLog.length = 0;

  await GS.saveCloud(true);

  const puts = fetchLog.filter(r => r.method === 'PUT');
  assert.equal(puts.length, 1, 'Moet exact 1 PUT naar GitHub uitvoeren');
  assert.equal(GS.cloud.sha, 'nieuwe-sha-777', 'cloud.sha moet bijgewerkt zijn');
  assert.equal(GS.local.pushedAt, GS.local.savedAt, 'pushedAt moet gelijk zijn aan savedAt');
  const inDb = await GS.db.get('bundle:BPRE');
  assert.equal(inDb.pushedAt, GS.local.savedAt, 'pushedAt moet ook in IndexedDB bijgewerkt zijn');
});

/* ========================================================================== */
/* TEST 5: saveLocal()                                                        */
/* ========================================================================== */
await test('5a. saveLocal() weigert gevulde local + IndexedDB save te overschrijven met lege save', async () => {
  const sb = await createAppSandbox();
  const { GS, emu } = sb;

  await GS.db.setBig('romfile:BPRE.gba', makeFakeGbaRom('BPRE'));
  await GS.db.set('rommeta', { id: 'BPRE', name: 'Pokémon FireRed', kind: 'gba', key: 'romfile:BPRE.gba' });
  const oudeBundle = { savedAt: Date.now() - 5000, device: 'Mac', game: 'BPRE', sav: fireredSav.slice(), state: new Uint8Array([10, 20, 30]) };
  await GS.db.set('bundle:BPRE', oudeBundle);

  emu.sav = fireredSav.slice();
  await vm.runInContext('romInfo = { id: "BPRE", name: "Pokémon FireRed", kind: "gba" };', sb.ctx);
  await GS.startGame();
  assert.equal(GS.savHasData(GS.local.sav), true, 'Start met gevulde lokale save');

  // Emulator levert nu plotseling een lege save op
  emu.sav = new Uint8Array(131072).fill(0xFF);
  GS.setDirty();
  await GS.saveLocal();

  assert.equal(GS.savHasData(GS.local.sav), true, 'GS.local.sav moet de oude gevulde save behouden');
  assert.deepEqual(GS.local.sav, fireredSav, 'GS.local.sav bytes moeten ongewijzigd zijn');
  const inDb = await GS.db.get('bundle:BPRE');
  assert.equal(GS.savHasData(inDb.sav), true, 'IndexedDB moet de oude gevulde save behouden');
  assert.deepEqual(inDb.sav, fireredSav, 'IndexedDB bytes moeten ongewijzigd zijn');
});

await test('5b. saveLocal() slaat een echte gevulde nieuwe save wél lokaal + in IndexedDB op', async () => {
  const sb = await createAppSandbox();
  const { GS, emu } = sb;

  await GS.db.setBig('romfile:BPRE.gba', makeFakeGbaRom('BPRE'));
  await GS.db.set('rommeta', { id: 'BPRE', name: 'Pokémon FireRed', kind: 'gba', key: 'romfile:BPRE.gba' });
  const oudeBundle = { savedAt: Date.now() - 5000, device: 'Mac', game: 'BPRE', sav: fireredSav.slice(), state: new Uint8Array([10, 20, 30]) };
  await GS.db.set('bundle:BPRE', oudeBundle);

  await vm.runInContext('romInfo = { id: "BPRE", name: "Pokémon FireRed", kind: "gba" };', sb.ctx);
  await GS.startGame();

  // Maak een gewijzigde, maar nog steeds gevulde save
  const nieuweSav = fireredSav.slice();
  nieuweSav[0] = (nieuweSav[0] ^ 0x5A) || 0x42;
  nieuweSav[1] = (nieuweSav[1] ^ 0xA5) || 0x24;
  emu.sav = nieuweSav;
  emu.state = new Uint8Array([99, 88, 77]);

  GS.setDirty();
  await GS.saveLocal();

  assert.deepEqual(GS.local.sav, nieuweSav, 'GS.local.sav moet de nieuwe gevulde save bevatten');
  const inDb = await GS.db.get('bundle:BPRE');
  assert.deepEqual(inDb.sav, nieuweSav, 'IndexedDB moet de nieuwe gevulde save bevatten');
  assert.deepEqual(inDb.state, new Uint8Array([99, 88, 77]), 'IndexedDB state moet bijgewerkt zijn');
});

/* ========================================================================== */
/* TEST 6: startGame() + syncDown() foutmelding bij ontbrekende/lege local    */
/* ========================================================================== */
await test('6. startGame() toont waarschuwing-toast als cloud.on aan staat, syncDown() mislukt en local afwezig/leeg is', async () => {
  const sb = await createAppSandbox();
  const { GS, emu, toasts } = sb;

  await GS.db.setBig('romfile:BPRE.gba', makeFakeGbaRom('BPRE'));
  await GS.db.set('rommeta', { id: 'BPRE', name: 'Pokémon FireRed', kind: 'gba', key: 'romfile:BPRE.gba' });
  emu.sav = new Uint8Array(131072).fill(0xFF);
  await vm.runInContext('romInfo = { id: "BPRE", name: "Pokémon FireRed", kind: "gba" };', sb.ctx);

  // Netwerkfout tijdens syncDown()
  sb.setFetchHandler(async () => {
    throw new Error('netwerk weg (timeout)');
  });

  GS.cloud.token = 'test-token';
  toasts.length = 0;

  // Geval A: local is afwezig (null)
  await GS.startGame();
  assert.ok(GS.cloud.lastErr, 'cloud.lastErr moet gevuld zijn na netwerkfout');
  assert.ok(
    toasts.includes('Let op: online save kon niet worden opgehaald'),
    'Toast moet waarschuwen als online save niet kon worden opgehaald (local === null), kreeg: ' + JSON.stringify(toasts)
  );

  // Geval B: local bestaat wel maar heeft een lege save
  await GS.db.set('bundle:BPRE', { savedAt: Date.now() - 1000, device: 'Mac', game: 'BPRE', sav: new Uint8Array(131072).fill(0xFF), state: new Uint8Array(0) });
  toasts.length = 0;
  await GS.startGame();
  assert.ok(
    toasts.includes('Let op: online save kon niet worden opgehaald'),
    'Toast moet ook waarschuwen als local een lege save bevat, kreeg: ' + JSON.stringify(toasts)
  );
});

console.log(failed ? `\n${passed} GOED, ${failed} FOUT` : `\nALLE ${passed} TESTS GOED`);
process.exit(failed ? 1 : 0);
