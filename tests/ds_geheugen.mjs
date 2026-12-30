// Gerichte test voor DS geheugen-optimalisatie (streaming download, chunk-opslag,
// streaming unpack + trim, NooDS-verificatie, foutafhandeling & cleanup).
// Draaien: node tests/ds_geheugen.mjs
import assert from 'node:assert/strict';
import { createReadStream, existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { Readable } from 'node:stream';
import vm from 'node:vm';

const ROOT = new URL('..', import.meta.url).pathname;
const DS_GZ_DIR = ROOT + 'test-data/ds-gz/';
const PROEF_DIR = ROOT + 'test-data/proef/';
const rq = createRequire(import.meta.url);

const appSource = readFileSync(ROOT + 'docs/app.js', 'utf8');
const swSource = readFileSync(ROOT + 'docs/sw.js', 'utf8');
const noodsWasm = readFileSync(ROOT + 'docs/noods-core.wasm');

const BIG = 16 * 1024 * 1024;
const K = { START: 8, DOWN: 32, A: 256, X: 512 };
const FIXED_CLOCK = Date.parse('2026-12-13T14:00:00');
const realDateNow = Date.now;

const DS_GAMES = [
  {
    id: 'CPUE',
    slug: 'platinum',
    title: 'Pokémon Platinum',
    name: 'CPUE.nds.gz',
    partNames: ['CPUE.nds.gz'],
    maxBytes: 128 * 1024 * 1024,
    minBytes: 80 * 1024 * 1024,
  },
  {
    id: 'IPKE',
    slug: 'heartgold',
    title: 'Pokémon HeartGold',
    name: 'IPKE.nds.gz',
    partNames: ['IPKE.nds.gz'],
    maxBytes: 128 * 1024 * 1024,
    minBytes: 80 * 1024 * 1024,
  },
  {
    id: 'IRAJ',
    slug: 'white',
    title: 'Pokémon White (Japans)',
    name: 'IRAJ.nds.gz',
    partNames: ['IRAJ.nds.gz.1', 'IRAJ.nds.gz.2'],
    maxBytes: 220 * 1024 * 1024,
    minBytes: 150 * 1024 * 1024,
  },
  {
    id: 'IREO',
    slug: 'black2',
    title: 'Pokémon Black 2',
    name: 'IREO.nds.gz',
    partNames: ['IREO.nds.gz.1', 'IREO.nds.gz.2'],
    maxBytes: 320 * 1024 * 1024,
    minBytes: 200 * 1024 * 1024,
  },
];

function buildVaultFile(game) {
  const parts = game.partNames.map((name, idx) => {
    const filePath = DS_GZ_DIR + name;
    const size = statSync(filePath).size;
    return { name, size, part: game.partNames.length > 1 ? idx + 1 : 0 };
  });
  const size = parts.reduce((sum, p) => sum + p.size, 0);
  return {
    name: game.name,
    id: game.id,
    kind: 'ds',
    gz: true,
    title: game.title,
    parts,
    size,
  };
}

function fileWebStream(filePath, { failAfterBytes = null } = {}) {
  if (failAfterBytes === null) {
    return Readable.toWeb(createReadStream(filePath, { highWaterMark: 1024 * 1024 }));
  }
  const nodeStream = createReadStream(filePath, { highWaterMark: 512 * 1024 });
  const iter = nodeStream[Symbol.asyncIterator]();
  let sent = 0;
  return new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await iter.next();
        if (done) {
          controller.close();
          return;
        }
        const chunk = value instanceof Uint8Array
          ? new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
          : new Uint8Array(value);
        sent += chunk.length;
        if (sent >= failAfterBytes) {
          nodeStream.destroy();
          controller.error(new Error('gesimuleerde netwerkfout halverwege stream'));
          return;
        }
        controller.enqueue(chunk);
      } catch (err) {
        controller.error(err);
      }
    },
    cancel() {
      nodeStream.destroy();
    },
  });
}

function makeFakeGbaRom(code = 'BPRE') {
  const rom = new Uint8Array(0x400);
  rom[0xB2] = 0x96;
  rom.set(new TextEncoder().encode('POKEMON FIRE'), 0xA0);
  rom.set(new TextEncoder().encode(code), 0xAC);
  return rom;
}

function makeSyntheticDsRom(usedBytes = 0x100000, totalBytes = 0x200000) {
  const rom = new Uint8Array(totalBytes);
  rom.fill(0xFF);
  // Minimale geldige NDS-header: titel (0..12), gamecode (12..16), gebruikte grootte op 0x80 (uint32 LE)
  rom.set(new TextEncoder().encode('TEST DS ROM '), 0);
  rom.set(new TextEncoder().encode('TEST'), 12);
  new DataView(rom.buffer).setUint32(0x80, usedBytes, true);
  // Vul bruikbare ROM-inhoud tot aan usedBytes met niet-FF patroon
  for (let i = 0x200; i < usedBytes; i++) rom[i] = (i * 31 + 7) & 0xFE;
  rom[usedBytes - 1] = 0x42;
  return rom;
}

async function createAppSandbox(initialKv = {}) {
  const kvStore = new Map(Object.entries(initialKv));
  const putLog = [];
  const elements = new Map();
  const toasts = [];
  let fetchHandler = async () => ({ ok: false, status: 404, json: async () => ({}) });

  const SCREEN_IDS = ['setup', 'pair', 'home', 'game', 'busy', 'settings'];

  function makeClassList() {
    const set = new Set();
    return {
      add(...cs) { cs.forEach(c => set.add(c)); },
      remove(...cs) { cs.forEach(c => set.delete(c)); },
      toggle(c, force) {
        if (force === undefined) {
          if (set.has(c)) { set.delete(c); return false; }
          set.add(c); return true;
        }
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
        hidden: id === 'menu' || id === 'busy' || id === 'game' || id === 'pair' || id === 'settings',
        innerHTML: '',
        value: '',
        style: {},
        dataset: {},
        width: 240,
        height: 160,
        clientWidth: 800,
        clientHeight: 600,
        classList: makeClassList(),
        get textContent() { return _text; },
        set textContent(v) {
          _text = String(v);
          if (id === 'toast') toasts.push(_text);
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
      elements.set(id, el);
    }
    return elements.get(id);
  }

  // Zorg dat alle schermen bestaan voor querySelectorAll('.screen')
  for (const id of SCREEN_IDS) getEl(id);

  // Mock IndexedDB met echte kopie bij put(Uint8Array) (zoals structured clone in browser)
  const indexedDB = {
    open() {
      const req = { result: null, error: null, onupgradeneeded: null, onsuccess: null, onerror: null };
      const dbObj = {
        createObjectStore() {},
        transaction(_name, _mode) {
          let scheduled = false;
          const tx = {
            oncomplete: null,
            onerror: null,
            objectStore() {
              const scheduleComplete = () => {
                if (!scheduled) {
                  scheduled = true;
                  queueMicrotask(() => { tx.oncomplete?.(); });
                }
              };
              return {
                get(k) {
                  const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => { r.result = kvStore.get(k); r.onsuccess?.(); });
                  return r;
                },
                put(v, k) {
                  const stored = v instanceof Uint8Array ? v.slice() : v;
                  kvStore.set(k, stored);
                  putLog.push({
                    op: 'put',
                    key: k,
                    isBytes: stored instanceof Uint8Array,
                    len: stored instanceof Uint8Array ? stored.length : null,
                    meta: stored && typeof stored === 'object' && !(stored instanceof Uint8Array)
                      ? { ...stored }
                      : null,
                    val: stored === null || stored === undefined ? stored : undefined,
                  });
                  const r = { result: k, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => { r.onsuccess?.(); });
                  scheduleComplete();
                  return r;
                },
                delete(k) {
                  kvStore.delete(k);
                  putLog.push({ op: 'delete', key: k, isBytes: false, len: null, meta: null, val: undefined });
                  const r = { result: undefined, error: null, onsuccess: null, onerror: null };
                  queueMicrotask(() => { r.onsuccess?.(); });
                  scheduleComplete();
                  return r;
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
      _gs_run() {},
      _gs_set_joy() {},
      _gs_fb() { return FB_OFF; },
      _gs_audio_frames() { return 0; },
      _gs_audio() { return 0; },
      _gs_sav() { return SAV_OFF; },
      _gs_sav_cap() { return 131072; },
      _gs_sav_size() { return 131072; },
      _gs_state_save() { return 16; },
      _gs_state_ptr() { return STATE_OFF; },
      _gs_state_load() { return 1; },
    };
  }

  const documentElement = { classList: makeClassList(), dataset: {} };
  const document = {
    hidden: false,
    documentElement,
    head: { appendChild() {} },
    getElementById: getEl,
    querySelectorAll(sel) {
      if (sel === '.screen') return SCREEN_IDS.map(getEl);
      return [];
    },
    querySelector() { return null; },
    createElement() { return getEl('tmp_' + Math.random()); },
    elementFromPoint() { return null; },
    addEventListener() {},
  };

  const sandbox = {
    console,
    Math, Date, JSON, Array, Object, Map, Set,
    Uint8Array, Uint32Array, Uint8ClampedArray, Int16Array, DataView, ArrayBuffer,
    Error, TypeError, RangeError, Promise, Number, String, Boolean, RegExp,
    TextEncoder, TextDecoder, Blob, Response,
    ReadableStream, WritableStream, TransformStream,
    CompressionStream, DecompressionStream,
    URLSearchParams, AbortSignal,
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
    fetch: async (url, opts = {}) => fetchHandler(String(url), opts),
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;

  const ctx = vm.createContext(sandbox);
  vm.runInContext(appSource, ctx, { filename: 'docs/app.js' });
  await new Promise(r => setTimeout(r, 30));

  assert.ok(sandbox.window.GS, 'window.GS moet beschikbaar zijn op 127.0.0.1');

  return {
    GS: sandbox.window.GS,
    ctx,
    kvStore,
    putLog,
    getEl,
    toasts,
    setFetchHandler(fn) { fetchHandler = fn; },
  };
}

const pixelDiff = (a, b) => {
  let s = 0;
  for (let i = 0; i < a.length; i++) if (i % 4 !== 3) s += Math.abs(a[i] - b[i]);
  return s / (a.length * 0.75);
};

async function verifyInNoods(romU8, slug) {
  const savPath = PROEF_DIR + slug + '.dsv';
  const refPath = PROEF_DIR + slug + '.ref';
  assert.ok(existsSync(savPath), 'save ontbreekt: ' + savPath);
  assert.ok(existsSync(refPath), 'ref-beeld ontbreekt: ' + refPath);

  const sav = readFileSync(savPath);
  const ref = readFileSync(refPath);

  Date.now = () => FIXED_CLOCK;
  try {
    let M = await rq(ROOT + 'docs/noods-core.js')({
      wasmBinary: noodsWasm,
      print() {},
      printErr() {},
    });
    M.FS.mkdir('/g');
    const fd = M.FS.open('/g/spel.nds', 'w');
    M.FS.write(fd, romU8, 0, romU8.length, 0, true); // canOwn: geen extra kopie
    M.FS.close(fd);
    M.FS.writeFile('/g/spel.dsv', sav);
    if (!M._ds_load()) throw new Error('NooDS laden mislukt: ' + slug);

    let audio = 0;
    let beelden = 0;
    const run = (n = 1, j = 0) => {
      M._ds_set_joy(j);
      for (let i = 0; i < n; i++) {
        M._ds_run();
        audio += M._ds_audio_frames();
        beelden++;
      }
    };
    const tik = (j, h = 6, w = 20) => { run(h, j); run(w); };

    // Zelfde reeks als tests/alles.mjs
    run(600);
    for (let i = 0; i < 8; i++) tik(K.START, 6, 60);
    run(200);
    tik(K.A, 6, 100);
    run(500);

    const beeld = Buffer.from(M.HEAPU8.slice(M._ds_fb(), M._ds_fb() + 256 * 384 * 4));
    const afwijking = pixelDiff(beeld, ref);
    const geluid = audio / beelden;
    M._ds_sav_flush();
    const outSavLen = M.FS.readFile('/g/spel.dsv').length;

    M = null;
    return { afwijking, geluid, outSavLen };
  } finally {
    Date.now = realDateNow;
  }
}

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
/* 1, 2 & 3. Per DS-spel: streaming download -> unpack+trim -> NooDS check    */
/* ========================================================================== */
for (const game of DS_GAMES) {
  const f = buildVaultFile(game);
  const key = 'romfile:' + f.name;
  let unpackedRom = null;

  const sb = await createAppSandbox();
  sb.GS.cloud.token = 'test-token';
  sb.setFetchHandler(async (url) => {
    const partName = decodeURIComponent(url.split('/').pop());
    const filePath = DS_GZ_DIR + partName;
    if (!existsSync(filePath)) return { ok: false, status: 404 };
    return {
      ok: true,
      status: 200,
      body: fileWebStream(filePath),
    };
  });

  await test(`1. Streaming download + IndexedDB chunks (${game.id} / ${game.slug})`, async () => {
    assert.equal(typeof sb.GS.cloud.downloadRomToDb, 'function', 'GS.cloud.downloadRomToDb moet bestaan');
    sb.putLog.length = 0;
    const progress = [];

    await sb.GS.cloud.downloadRomToDb(f, key, pct => progress.push(pct));

    assert.ok(progress.length > 0, 'onProgress moet worden aangeroepen');
    assert.equal(progress.at(-1), 100, 'onProgress moet eindigen op 100%');
    for (let i = 1; i < progress.length; i++) {
      assert.ok(progress[i] >= progress[i - 1], `onProgress mag niet teruglopen (${progress[i - 1]} -> ${progress[i]})`);
    }

    const meta = sb.kvStore.get(key);
    assert.ok(meta && meta.big === true, 'metadata moet { big: true, n, len } zijn');
    assert.equal(meta.len, f.size, `metadata len (${meta.len}) moet gelijk zijn aan f.size (${f.size})`);
    assert.ok(Number.isInteger(meta.n) && meta.n >= 1, 'metadata n moet >= 1 zijn');

    let totalChunkBytes = 0;
    for (let i = 0; i < meta.n; i++) {
      const chunk = sb.kvStore.get(`${key}#${i}`);
      assert.ok(chunk instanceof Uint8Array, `chunk ${key}#${i} moet Uint8Array zijn`);
      assert.ok(chunk.length > 0 && chunk.length <= BIG, `chunk ${i} is ${chunk.length} bytes (max ${BIG})`);
      totalChunkBytes += chunk.length;
    }
    assert.equal(totalChunkBytes, f.size, 'som van alle chunks moet gelijk zijn aan f.size');

    // Verifieer dat { big: true, n, len } pas NA alle blokken is gezet
    const chunkPutIndices = [];
    let metaPutIdx = -1;
    for (let i = 0; i < sb.putLog.length; i++) {
      const entry = sb.putLog[i];
      if (entry.op === 'put' && entry.key.startsWith(key + '#')) chunkPutIndices.push(i);
      if (entry.op === 'put' && entry.key === key && entry.meta?.big === true) metaPutIdx = i;
    }
    assert.equal(chunkPutIndices.length, meta.n, `verwacht ${meta.n} chunk-writes, kreeg ${chunkPutIndices.length}`);
    assert.ok(metaPutIdx > Math.max(...chunkPutIndices), 'metadata { big: true } moet pas ná alle blokken worden gezet');

    return `${(f.size / 1048576).toFixed(1)} MB in ${meta.n} blokken ≤ 16 MB`;
  });

  await test(`2. Streaming unpack + trim (${game.id} / ${game.slug})`, async () => {
    assert.equal(typeof sb.GS.streamUnpackDs, 'function', 'GS.streamUnpackDs moet bestaan');
    const progress = [];
    unpackedRom = await sb.GS.streamUnpackDs(key, true, pct => progress.push(pct));

    assert.ok(unpackedRom instanceof Uint8Array, 'streamUnpackDs moet Uint8Array retourneren');
    assert.ok(
      unpackedRom.length <= game.maxBytes,
      `${game.id} getrimde grootte ${(unpackedRom.length / 1048576).toFixed(1)} MB overschrijdt limiet ${(game.maxBytes / 1048576).toFixed(0)} MB`
    );
    assert.ok(
      unpackedRom.length >= game.minBytes,
      `${game.id} getrimde grootte ${(unpackedRom.length / 1048576).toFixed(1)} MB is onverwacht klein`
    );
    assert.ok(progress.length > 0, 'unpack onProgress moet worden aangeroepen');
    assert.equal(progress.at(-1), 100, 'unpack onProgress moet oplopen tot 100%');
    for (let i = 1; i < progress.length; i++) {
      assert.ok(progress[i] >= progress[i - 1], `unpack onProgress mag niet teruglopen (${progress[i - 1]} -> ${progress[i]})`);
    }

    // Geef .gz-chunks direct vrij voordat NooDS start
    sb.kvStore.clear();
    return `${(unpackedRom.length / 1048576).toFixed(1)} MB (max ${(game.maxBytes / 1048576).toFixed(0)} MB)`;
  });

  await test(`3. Echte NooDS-verificatie op getrimde ROM (${game.id} / ${game.slug})`, async () => {
    assert.ok(unpackedRom instanceof Uint8Array, 'uitgepakte ROM ontbreekt');
    const { afwijking, geluid, outSavLen } = await verifyInNoods(unpackedRom, game.slug);

    assert.ok(afwijking < 3, `beeldafwijking ${afwijking.toFixed(2)} moet < 3 zijn`);
    assert.ok(geluid > 546 && geluid < 549, `geluid ${geluid.toFixed(2)} moet tussen 546 en 549 liggen`);
    assert.ok(outSavLen >= 524288, `save-bestand ${outSavLen} bytes moet >= 524288 bytes zijn`);

    return `afwijking ${afwijking.toFixed(2)}, geluid ${geluid.toFixed(1)}, save ${outSavLen} B`;
  });

  // Geef ROM-buffer vrij tussen spellen door voor laag geheugenverbruik
  unpackedRom = null;
  sb.kvStore.clear();
  global.gc?.();
}

/* ========================================================================== */
/* 1b. Netwerkfout halverwege download -> key blijft null, geen corrupte meta */
/* ========================================================================== */
await test('1b. Gesimuleerde netwerkfout halverwege download laat geen corrupte metadata achter', async () => {
  const game = DS_GAMES.find(g => g.id === 'CPUE');
  const f = buildVaultFile(game);
  const key = 'romfile:' + f.name;
  const sb = await createAppSandbox();
  sb.GS.cloud.token = 'test-token';

  // Stream faalt na 20 MB (dus nádat minstens 1 blok van 16 MB al geschreven is)
  sb.setFetchHandler(async (url) => {
    const partName = decodeURIComponent(url.split('/').pop());
    const filePath = DS_GZ_DIR + partName;
    return {
      ok: true,
      status: 200,
      body: fileWebStream(filePath, { failAfterBytes: 20 * 1024 * 1024 }),
    };
  });

  await assert.rejects(
    () => sb.GS.cloud.downloadRomToDb(f, key),
    /netwerkfout|mislukt|compleet|abort|error/i,
    'downloadRomToDb moet falen bij netwerkfout halverwege'
  );

  const meta = sb.kvStore.get(key) ?? null;
  assert.equal(meta, null, `key moet null blijven na afgebroken download, kreeg: ${JSON.stringify(meta)}`);
  sb.kvStore.clear();
  return 'key === null na fout op 20 MB';
});

/* ========================================================================== */
/* 2b. Achterwaartse compatibiliteit & foutafhandeling van GS.streamUnpackDs  */
/* ========================================================================== */
await test('2b. GS.streamUnpackDs: oud formaat (ongecomprimeerde Uint8Array, isGz=false) trimt netjes', async () => {
  const usedBytes = 0x100000; // 1 MB
  const totalBytes = 0x200000; // 2 MB (1 MB trailing 0xFF)
  const rawRom = makeSyntheticDsRom(usedBytes, totalBytes);
  const key = 'romfile:oud-formaat.nds';

  const sb = await createAppSandbox({ [key]: rawRom });
  const progress = [];
  const trimmed = await sb.GS.streamUnpackDs(key, false, pct => progress.push(pct));

  assert.ok(trimmed instanceof Uint8Array, 'resultaat moet Uint8Array zijn');
  assert.ok(trimmed.length >= usedBytes, `getrimde ROM (${trimmed.length}) mag niet kleiner zijn dan gebruikte grootte (${usedBytes})`);
  assert.ok(trimmed.length < totalBytes, `getrimde ROM (${trimmed.length}) moet kleiner zijn dan originele ${totalBytes} bytes`);
  assert.equal(trimmed[usedBytes - 1], 0x42, 'laatste gebruikte byte moet intact blijven');
  assert.equal(progress.at(-1), 100, 'onProgress moet tot 100% lopen');
  return `${(totalBytes / 1048576).toFixed(1)} MB -> ${(trimmed.length / 1048576).toFixed(2)} MB`;
});

await test('2c. GS.streamUnpackDs: ongeldige/corrupte bron geeft nette foutmelding', async () => {
  const sb = await createAppSandbox();

  // Ontbrekende sleutel
  await assert.rejects(
    () => sb.GS.streamUnpackDs('romfile:bestaat-niet.nds.gz', true),
    err => err instanceof Error && err.message.length > 0,
    'ontbrekende bron moet een Error met melding geven'
  );

  // Corrupte gzip-data
  const corruptKey = 'romfile:corrupt.nds.gz';
  const garbage = new Uint8Array([0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77, 0x88, 0x99]);
  sb.kvStore.set(`${corruptKey}#0`, garbage);
  sb.kvStore.set(corruptKey, { big: true, n: 1, len: garbage.length });

  await assert.rejects(
    () => sb.GS.streamUnpackDs(corruptKey, true),
    err => err instanceof Error && (err.message.length > 0 || err.code === 'Z_DATA_ERROR' || !!err.cause?.message),
    'corrupte gzip-bron moet een Error geven'
  );
  return 'ontbrekend & corrupt beide netjes afgehandeld';
});

/* ========================================================================== */
/* 4. Foutafhandeling in GS.startGame(), cleanup in GS.stopGame(), versie v15 */
/* ========================================================================== */
await test('4a. GS.startGame() bij ontbrekende ROM: geen crash, retourneert false, toast + #home zichtbaar, E/M null', async () => {
  const romKey = 'romfile:IREO.nds.gz';
  // Vul key tijdens init zodat romInfo wordt geladen, verwijder daarna om ontbrekende ROM bij startGame te simuleren
  const sb = await createAppSandbox({
    rommeta: { id: 'IREO', name: 'Pokémon Black 2', kind: 'ds', gz: true, key: romKey },
    [romKey]: { big: true, n: 1, len: 1024 },
  });
  sb.kvStore.delete(romKey);
  sb.toasts.length = 0;

  let rejected = false;
  let result;
  try {
    result = await sb.GS.startGame();
  } catch {
    rejected = true;
  }

  assert.equal(rejected, false, 'startGame() mag niet crashen met een unhandled rejection');
  assert.equal(result, false, 'startGame() moet false retourneren bij fout');
  assert.ok(sb.toasts.length > 0, 'startGame() moet een toast tonen bij fout');
  assert.equal(sb.getEl('home').hidden, false, '#home moet zichtbaar zijn na mislukte startGame()');
  assert.equal(sb.getEl('busy').hidden, true, '#busy moet verborgen zijn na mislukte startGame()');
  assert.equal(sb.GS.E, null, 'E moet null zijn na mislukte startGame()');
  assert.equal(sb.GS.M, null, 'M moet null zijn na mislukte startGame()');
  return `toast="${sb.toasts.at(-1)}"`;
});

await test('4b. GS.stopGame() ruimt E en M op naar null en toont #home', async () => {
  const gbaRom = makeFakeGbaRom('BPRE');
  const romKey = 'romfile:eigen-BPRE';
  const sb = await createAppSandbox({
    rommeta: { id: 'BPRE', name: 'Pokémon FireRed', kind: 'gba', gz: false, key: romKey },
    [romKey]: gbaRom,
  });

  await sb.GS.startGame();
  assert.notEqual(sb.GS.E, null, 'E moet actief zijn na startGame()');
  assert.notEqual(sb.GS.M, null, 'M moet actief zijn na startGame()');

  await sb.GS.stopGame();
  assert.equal(sb.GS.E, null, 'E moet null zijn na stopGame()');
  assert.equal(sb.GS.M, null, 'M moet null zijn na stopGame()');
  assert.equal(sb.getEl('home').hidden, false, '#home moet zichtbaar zijn na stopGame()');
  return 'E === null && M === null';
});

await test('4c. Versienummer: APP_VERSIE >= 15 en gelijk aan docs/sw.js', async () => {
  const sb = await createAppSandbox();
  const appVersie = vm.runInContext('APP_VERSIE', sb.ctx);
  assert.ok(appVersie >= 15, `APP_VERSIE moet >= 15 zijn, kreeg ${appVersie}`);
  assert.ok(swSource.includes(`'gba-speler-v${appVersie}'`), `docs/sw.js moet 'gba-speler-v${appVersie}' bevatten`);
  return `APP_VERSIE=${appVersie}, sw=gba-speler-v${appVersie}`;
});

console.log(`\nResultaat: ${passed} geslaagd, ${failed} gefaald`);
process.exit(failed ? 1 : 0);
