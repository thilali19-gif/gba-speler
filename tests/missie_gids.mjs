// Testsuite voor de In-game Missie-Gids & Live Auto-Tracker (Variant 3: Slimme Mix)
// Draaien: node tests/missie_gids.mjs
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const Gids = require(path.join(ROOT, 'docs/gids.js'));

let geslaagd = 0;
let gefaald = 0;
let overgeslagen = 0;

async function test(naam, fn) {
  try {
    const res = await fn();
    if (res === 'SKIP') {
      overgeslagen++;
      console.log(`OVER  ${naam}`);
    } else {
      geslaagd++;
      console.log(`GOED  ${naam}`);
    }
  } catch (err) {
    gefaald++;
    console.log(`FOUT  ${naam}`);
    console.log(`      ${err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n      ') : err}`);
  }
}

/* ---------- Helper: GSP1-bundle uitpakken ---------- */
function unpackGsp1(gzBytes) {
  const raw = gunzipSync(gzBytes);
  const magic = raw.subarray(0, 4).toString('ascii');
  assert.equal(magic, 'GSP1', `Verwacht GSP1 header, kreeg ${magic}`);
  const headLen = raw.readUInt32LE(4);
  const head = JSON.parse(raw.subarray(8, 8 + headLen).toString('utf8'));
  const offset = 8 + headLen;
  const sav = raw.subarray(offset, offset + head.savLen);
  const state = raw.subarray(offset + head.savLen, offset + head.savLen + head.stateLen);
  return { head, sav, state };
}

/* ---------- Helper: Gen 3 tekst coderen voor mock GBA RAM ---------- */
function encodeGen3Naam(str) {
  const out = [];
  for (const ch of str) {
    const c = ch.charCodeAt(0);
    if (c >= 65 && c <= 90) out.push(0xBB + (c - 65));
    else if (c >= 97 && c <= 122) out.push(0xD5 + (c - 97));
    else if (c >= 48 && c <= 57) out.push(0xA1 + (c - 48));
    else out.push(0x00);
  }
  out.push(0xFF);
  return out;
}

function maakMockGbaEmu({ inBattle = 0, battleFlags = 0, trainerNaam = 'TAKKIE', groep = 37, nummer = 5, x = 20, y = 15 } = {}) {
  const ewram = new Uint8Array(0x40000);
  const iwram = new Uint8Array(0x8000);
  const writeU32 = (buf, off, val) => {
    buf[off] = val & 0xFF;
    buf[off + 1] = (val >>> 8) & 0xFF;
    buf[off + 2] = (val >>> 16) & 0xFF;
    buf[off + 3] = (val >>> 24) & 0xFF;
  };
  const writeS16 = (buf, off, val) => {
    const v = val & 0xFFFF;
    buf[off] = v & 0xFF;
    buf[off + 1] = (v >>> 8) & 0xFF;
  };

  // HTFR-expansion profiel
  const sb2Addr = 0x02020000;
  const sb1Addr = 0x02024000;
  writeU32(iwram, 0x03005158 & 0x7FFF, sb2Addr);
  writeU32(iwram, 0x0300515C & 0x7FFF, sb1Addr);

  const naamBytes = encodeGen3Naam(trainerNaam);
  for (let i = 0; i < naamBytes.length; i++) ewram[(sb2Addr & 0x3FFFF) + i] = naamBytes[i];

  const sb1Off = sb1Addr & 0x3FFFF;
  writeS16(ewram, sb1Off + 0x00, x);
  writeS16(ewram, sb1Off + 0x02, y);
  ewram[sb1Off + 0x04] = groep;
  ewram[sb1Off + 0x05] = nummer;
  ewram[sb1Off + 0x234] = 3; // partyCount

  iwram[(0x03006658 + 0x439) & 0x7FFF] = inBattle ? 1 : 0;
  writeU32(ewram, 0x020000D4 & 0x3FFFF, battleFlags);

  return {
    _gba_read_ewram(off) { return ewram[off & 0x3FFFF]; },
    _gba_read_iwram(off) { return iwram[off & 0x7FFF]; },
  };
}

/* ---------- 1. Live GBA-uitlezing van Tariks echte HTFR.stand ---------- */
await test('1. Live GBA-uitlezing van echte HTFR.stand in docs/gba-core.js', async () => {
  const romPath = path.join(ROOT, 'tv-app/roms/HTFR.gba');
  assert.ok(existsSync(romPath), 'tv-app/roms/HTFR.gba ontbreekt');

  let b64 = null;
  for (const apiPath of [
    'repos/thilali19-gif/gba-speler-saves/contents/HTFR.stand',
    'repos/thilali19-gif/gba-speler-saves/contents/spel/HTFR.stand',
  ]) {
    try {
      b64 = execFileSync(
        'gh',
        ['api', apiPath, '--jq', '.content'],
        { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] }
      );
      if (b64 && b64.trim()) break;
    } catch {
      // probeer volgend pad
    }
  }
  if (!b64 || !b64.trim()) {
    console.warn('      WAARSCHUWING: gh api voor HTFR.stand niet beschikbaar, test overgeslagen.');
    return 'SKIP';
  }

  const gzBytes = Buffer.from(b64.replace(/\s/g, ''), 'base64');
  const { head, sav, state } = unpackGsp1(gzBytes);
  assert.ok(sav.length > 0 && state.length > 0, `Ongeldige GSP1-bundle (${JSON.stringify(head)})`);

  const GbaCore = require(path.join(ROOT, 'docs/gba-core.js'));
  const M = await GbaCore({
    locateFile: f => path.join(ROOT, 'docs', f),
    print() {},
    printErr() {},
  });

  const rom = readFileSync(romPath);
  const rp = M._gs_alloc(rom.length);
  M.HEAPU8.set(rom, rp);
  assert.equal(M._gs_load(rp, rom.length), 1, 'HTFR.gba laden mislukt');
  M._gs_free(rp);

  const savCap = M._gs_sav_cap();
  M.HEAPU8.set(sav.subarray(0, savCap), M._gs_sav());

  const sp = M._gs_alloc(state.length);
  M.HEAPU8.set(state, sp);
  assert.equal(M._gs_state_load(sp, state.length), 1, 'HTFR.stand laden mislukt');
  M._gs_free(sp);

  for (let i = 0; i < 10; i++) M._gs_run();

  const v = Gids.leesVoortgang({ code: 'HTFR', isDS: false, emu: M });
  assert.ok(v, 'leesVoortgang gaf null terug');
  assert.equal(v.liveGba, true, 'liveGba moet true zijn');
  assert.equal(v.trainerNaam, 'TAKKIE', `Verwacht trainerNaam TAKKIE, kreeg ${v.trainerNaam}`);
  assert.equal(v.badges, 8, `Verwacht 8 badges, kreeg ${v.badges}`);
  assert.equal(v.maxBadges, 8, `Verwacht maxBadges 8, kreeg ${v.maxBadges}`);
  assert.ok(v.percentage > 0 && v.percentage <= 100, `Ongeldig percentage: ${v.percentage}`);

  assert.ok(v.kaart && typeof v.kaart === 'object', 'kaart ontbreekt');
  assert.equal(typeof v.kaart.groep, 'number', 'kaart.groep moet een getal zijn');
  assert.equal(typeof v.kaart.nummer, 'number', 'kaart.nummer moet een getal zijn');
  assert.equal(typeof v.kaart.x, 'number', 'kaart.x moet een getal zijn');
  assert.equal(typeof v.kaart.y, 'number', 'kaart.y moet een getal zijn');
  assert.ok(typeof v.kaart.naam === 'string' && v.kaart.naam.length > 0, 'kaart.naam moet een niet-lege string zijn');

  const klaarIds = new Set(v.klaar.map(k => k.id));
  const klaarTekst = v.klaar.map(k => `${k.id} ${k.label}`.toLowerCase()).join(' | ');
  for (let i = 1; i <= 8; i++) {
    assert.ok(klaarIds.has(`htfr_badge${i}`), `Badge ${i} ontbreekt in klaar`);
  }
  assert.ok(/elite four|champion|league/.test(klaarTekst), 'Elite Four/Champion ontbreekt in klaar');
  assert.ok(/mewtwo/.test(klaarTekst), 'Mewtwo ontbreekt in klaar');
  assert.ok(/zapdos/.test(klaarTekst), 'Zapdos ontbreekt in klaar');

  assert.ok(v.actief, 'actief doel ontbreekt');
  assert.equal(v.actief.status, 'bezig', `Verwacht actief.status === 'bezig', kreeg ${v.actief.status}`);
  assert.ok(
    ['postgame', 'legendaries', 'extra'].includes(v.actief.categorie) || /sevii|post/i.test(`${v.actief.titel} ${v.actief.locatie} ${v.actief.uitleg}`),
    `Verwacht open post-game/Sevii-doel, kreeg ${v.actief.id} (${v.actief.categorie}: ${v.actief.titel})`
  );
});

/* ---------- 2. Start-missies & handmatige fallback voor alle 4 Tarik Editions ---------- */
await test('2a. heeftGids voor alle 4 Tarik Editions en onbekende codes', () => {
  for (const code of ['HTFR', 'HTRK', 'HTHG', 'HTB2']) {
    assert.equal(Gids.heeftGids(code), true, `heeftGids(${code}) moet true zijn`);
  }
  assert.equal(Gids.heeftGids('XXXX'), false, 'Onbekende code moet false geven');
  assert.equal(Gids.heeftGids(''), false, 'Lege code moet false geven');
  assert.equal(Gids.heeftGids(null), false, 'null moet false geven');
});

await test('2b. Start-missies zonder live emulator voor HTRK, HTHG, HTB2', () => {
  for (const [code, isDS] of [['HTRK', false], ['HTHG', true], ['HTB2', true]]) {
    const v = Gids.leesVoortgang({ code, isDS, emu: null });
    assert.ok(v, `leesVoortgang(${code}) gaf null`);
    assert.ok(v.actief !== null, `${code}: actief mag niet null zijn`);
    assert.equal(v.actief.status, 'bezig', `${code}: actief.status moet bezig zijn`);
    assert.ok(Array.isArray(v.daarna) && v.daarna.length >= 1, `${code}: daarna moet >= 1 item bevatten`);
    assert.equal(v.percentage, 0, `${code}: start-percentage moet 0 zijn`);
  }
});

await test('2c. zetHandmatig op HTHG verhoogt percentage en schuift actief door', () => {
  const voor = Gids.leesVoortgang({ code: 'HTHG', isDS: true, emu: null });
  const eersteId = voor.actief.id;
  const tweedeId = voor.daarna[0].id;
  assert.equal(voor.percentage, 0);

  try {
    Gids.zetHandmatig('HTHG', eersteId, true);
    const na = Gids.leesVoortgang({ code: 'HTHG', isDS: true, emu: null });
    assert.ok(na.percentage > voor.percentage, `Percentage moet stijgen (${voor.percentage} -> ${na.percentage})`);
    assert.ok(na.klaar.some(k => k.id === eersteId), `${eersteId} moet in klaar staan`);
    assert.equal(na.actief.id, tweedeId, `actief moet doorschuiven naar ${tweedeId}, kreeg ${na.actief?.id}`);
  } finally {
    Gids.zetHandmatig('HTHG', eersteId, null);
  }
});

/* ---------- 3. Richtingpijl-berekening + auto-verbergen tijdens gevecht ---------- */
await test('3a. berekenPijl: alle hoofdrichtingen, diagonaal, doel bereikt & Manhattan stapteller', () => {
  const basis = { groep: 37, nummer: 5, x: 10, y: 10 };
  const cases = [
    { doel: { groep: 37, nummer: 5, x: 10, y: 0 }, teken: '↑', graden: 0, stappen: 10 },
    { doel: { groep: 37, nummer: 5, x: 20, y: 10 }, teken: '→', graden: 90, stappen: 10 },
    { doel: { groep: 37, nummer: 5, x: 10, y: 20 }, teken: '↓', graden: 180, stappen: 10 },
    { doel: { groep: 37, nummer: 5, x: 0, y: 10 }, teken: '←', graden: 270, stappen: 10 },
    { doel: { groep: 37, nummer: 5, x: 15, y: 5 }, teken: '↗', graden: 45, stappen: 10 },
    { doel: { groep: 37, nummer: 5, x: 10, y: 10 }, teken: '★', graden: 0, stappen: 0 },
  ];

  for (const c of cases) {
    const p = Gids.berekenPijl(basis, c.doel);
    assert.equal(p.teken, c.teken, `dx=${c.doel.x - basis.x}, dy=${c.doel.y - basis.y}: verwacht ${c.teken}, kreeg ${p.teken}`);
    assert.equal(p.graden, c.graden, `dx=${c.doel.x - basis.x}, dy=${c.doel.y - basis.y}: verwacht ${c.graden}°, kreeg ${p.graden}°`);
    assert.equal(p.stappen, c.stappen, `stappen verwacht ${c.stappen}, kreeg ${p.stappen}`);
  }

  // Extra Manhattan-check met asymmetrische afstand
  const asym = Gids.berekenPijl(basis, { groep: 37, nummer: 5, x: 13, y: 3 }); // dx=3, dy=-7
  assert.equal(asym.stappen, Math.abs(3) + Math.abs(-7), 'Manhattan-afstand |dx| + |dy| moet kloppen');
});

await test('3b. Mock GBA emu met inBattle=1 leidt tot inGevecht === true', () => {
  const emuGevecht = maakMockGbaEmu({ inBattle: 1, battleFlags: 0 });
  const vGevecht = Gids.leesVoortgang({ code: 'HTFR', isDS: false, emu: emuGevecht });
  assert.equal(vGevecht.liveGba, true);
  assert.equal(vGevecht.inGevecht, true, 'inGevecht moet true zijn bij inBattle=1');

  const emuRust = maakMockGbaEmu({ inBattle: 0, battleFlags: 0 });
  const vRust = Gids.leesVoortgang({ code: 'HTFR', isDS: false, emu: emuRust });
  assert.equal(vRust.inGevecht, false, 'inGevecht moet false zijn buiten gevecht');
});

/* ---------- 4. Headless Chrome UI-check (Mac, iPhone, Samsung TV) ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.wasm': 'application/wasm',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.gba': 'application/octet-stream',
  '.nds': 'application/octet-stream',
};

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
      if (urlPath === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
      }
      const rel = urlPath.replace(/^\/+/, '');
      const full = path.resolve(ROOT, rel);
      if (!full.startsWith(ROOT + path.sep) && full !== ROOT) {
        res.writeHead(403);
        res.end('Forbidden');
        return;
      }
      try {
        const st = statSync(full);
        const filePath = st.isDirectory() ? path.join(full, 'index.html') : full;
        const data = readFileSync(filePath);
        const ext = path.extname(filePath).toLowerCase();
        res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
        res.end(data);
      } catch {
        res.writeHead(404);
        res.end('Not found');
      }
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

function findChromeBinary() {
  const candidates = [
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
  ];
  return candidates.find(p => existsSync(p)) || null;
}

class CdpClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
    this.listeners = new Map();
  }
  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.addEventListener('open', () => resolve());
      ws.addEventListener('error', err => reject(err));
      ws.addEventListener('message', ev => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && this.pending.has(msg.id)) {
          const { res, rej } = this.pending.get(msg.id);
          this.pending.delete(msg.id);
          if (msg.error) rej(new Error(msg.error.message || JSON.stringify(msg.error)));
          else res(msg.result);
        } else if (msg.method && this.listeners.has(msg.method)) {
          for (const fn of this.listeners.get(msg.method)) fn(msg.params);
        }
      });
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((res, rej) => {
      this.pending.set(id, { res, rej });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const r = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (r.exceptionDetails) {
      const txt = r.exceptionDetails.exception?.description || r.exceptionDetails.text || 'JS error';
      throw new Error(txt);
    }
    return r.result ? r.result.value : undefined;
  }
  close() {
    try { this.ws?.close(); } catch {}
  }
}

async function launchChrome() {
  const bin = findChromeBinary();
  assert.ok(bin, 'Geen Google Chrome / Chromium gevonden op dit systeem');
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'gba-gids-chrome-'));
  const proc = spawn(bin, [
    '--headless=new',
    '--remote-debugging-port=0',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-background-networking',
    '--autoplay-policy=no-user-gesture-required',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const port = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome startup timeout')), 15000);
    proc.stderr.on('data', chunk => {
      buf += chunk.toString('utf8');
      const m = buf.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
      if (m) {
        clearTimeout(timer);
        resolve(Number(m[1]));
      }
    });
    proc.on('exit', code => {
      clearTimeout(timer);
      reject(new Error(`Chrome vroegtijdig gestopt met code ${code}\n${buf}`));
    });
  });

  return {
    port,
    async newPage() {
      const resp = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT' });
      const target = await resp.json();
      const cdp = new CdpClient(target.webSocketDebuggerUrl);
      await cdp.connect();
      await cdp.send('Page.enable');
      await cdp.send('Runtime.enable');
      await cdp.send('Log.enable');
      const errors = [];
      cdp.on('Runtime.consoleAPICalled', p => {
        if (p.type === 'error') {
          const text = (p.args || []).map(a => a.value ?? a.description ?? '').join(' ');
          errors.push(`console.error: ${text}`);
        }
      });
      cdp.on('Runtime.exceptionThrown', p => {
        const text = p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'pageerror';
        errors.push(`pageerror: ${text}`);
      });
      cdp.on('Log.entryAdded', p => {
        if (p.entry?.level === 'error') errors.push(`log.error: ${p.entry.text}`);
      });
      return {
        cdp,
        errors,
        async close() {
          cdp.close();
          try { await fetch(`http://127.0.0.1:${port}/json/close/${target.id}`); } catch {}
        },
      };
    },
    async close() {
      try { proc.kill('SIGTERM'); } catch {}
      await new Promise(r => setTimeout(r, 200));
      try { proc.kill('SIGKILL'); } catch {}
      rmSync(userDataDir, { recursive: true, force: true });
    },
  };
}

async function waitForExpr(cdp, expr, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cdp.eval(`Boolean(${expr})`)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Timeout wachten op: ${expr}`);
}

await test('4. Headless Chrome UI-check (Mac 1280x800, iPhone 390x844, Samsung TV 1920x1080)', async () => {
  const { server, baseUrl } = await startStaticServer();
  const chrome = await launchChrome();
  try {
    // --- 4a. Mac 1280x800 ---
    {
      const page = await chrome.newPage();
      try {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
        });
        await page.cdp.send('Page.navigate', { url: `${baseUrl}/docs/index.html?testrom=/tv-app/roms/HTFR.gba` });
        await waitForExpr(page.cdp, 'window.GS && window.GS.romInfo && window.__gidsUI');
        await page.cdp.eval('window.GS.startGame()');
        await waitForExpr(page.cdp, 'window.__gidsUI.staat().beschikbaar && !document.getElementById("gids-balk").hidden');
        await new Promise(r => setTimeout(r, 150));

        const check1 = await page.cdp.eval(`(() => {
          const de = document.documentElement;
          const balk = document.getElementById('gids-balk');
          const pan = document.getElementById('gids-paneel');
          const br = balk.getBoundingClientRect();
          return {
            overflow: de.scrollWidth > de.clientWidth,
            scrollW: de.scrollWidth, clientW: de.clientWidth,
            balkAanwezig: !!balk && !balk.hidden && br.width > 0 && br.height > 0,
            panHidden: pan.hidden,
          };
        })()`);
        assert.equal(check1.overflow, false, `Mac overflow voor open: ${check1.scrollW} > ${check1.clientW}`);
        assert.equal(check1.balkAanwezig, true, 'Mac: #gids-balk niet zichtbaar');
        assert.equal(check1.panHidden, true, 'Mac: #gids-paneel hoort initieel verborgen te zijn');

        const openOk = await page.cdp.eval('window.__gidsUI.open()');
        assert.equal(openOk, true, 'Mac: __gidsUI.open() moet true geven');
        await new Promise(r => setTimeout(r, 100));

        const check2 = await page.cdp.eval(`(() => {
          const de = document.documentElement;
          const pan = document.getElementById('gids-paneel');
          const r = pan.getBoundingClientRect();
          return {
            overflow: de.scrollWidth > de.clientWidth,
            scrollW: de.scrollWidth, clientW: de.clientWidth,
            panZichtbaar: !pan.hidden && r.width > 200 && r.height > 200,
          };
        })()`);
        assert.equal(check2.panZichtbaar, true, 'Mac: #gids-paneel niet zichtbaar na open()');
        assert.equal(check2.overflow, false, `Mac overflow na open: ${check2.scrollW} > ${check2.clientW}`);

        await page.cdp.eval('window.__gidsUI.sluit()');
        await new Promise(r => setTimeout(r, 50));
        const closedHidden = await page.cdp.eval('document.getElementById("gids-paneel").hidden');
        assert.equal(closedHidden, true, 'Mac: #gids-paneel niet gesloten na sluit()');
        assert.deepEqual(page.errors, [], `Mac console/page errors: ${page.errors.join(' | ')}`);
      } finally {
        await page.close();
      }
    }

    // --- 4b. iPhone 390x844 ---
    {
      const page = await chrome.newPage();
      try {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 390, height: 844, deviceScaleFactor: 2, mobile: true,
        });
        await page.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
        await page.cdp.send('Page.navigate', { url: `${baseUrl}/docs/index.html?testrom=/tv-app/roms/HTFR.gba` });
        await waitForExpr(page.cdp, 'window.GS && window.GS.romInfo && window.__gidsUI');
        await page.cdp.eval('window.GS.startGame()');
        await waitForExpr(page.cdp, 'window.__gidsUI.staat().beschikbaar && !document.getElementById("gids-balk").hidden');
        await new Promise(r => setTimeout(r, 150));

        const openOk = await page.cdp.eval('window.__gidsUI.open()');
        assert.equal(openOk, true, 'iPhone: __gidsUI.open() moet true geven');
        await new Promise(r => setTimeout(r, 150));

        const check = await page.cdp.eval(`(() => {
          const de = document.documentElement;
          const pan = document.getElementById('gids-paneel');
          const r = pan.getBoundingClientRect();
          const cs = getComputedStyle(pan);
          return {
            overflow: de.scrollWidth > de.clientWidth,
            scrollW: de.scrollWidth, clientW: de.clientWidth,
            panZichtbaar: !pan.hidden && r.width > 300 && r.height > 150,
            isBottomSheet: cs.position === 'fixed' && r.bottom >= window.innerHeight - 20 && r.top > 0,
            rect: { top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) },
          };
        })()`);
        assert.equal(check.overflow, false, `iPhone overflow: ${check.scrollW} > ${check.clientW}`);
        assert.equal(check.panZichtbaar, true, `iPhone: #gids-paneel niet zichtbaar (${JSON.stringify(check.rect)})`);
        assert.equal(check.isBottomSheet, true, `iPhone: #gids-paneel niet als bottom-sheet gepositioneerd (${JSON.stringify(check.rect)})`);

        await page.cdp.eval('window.__gidsUI.sluit()');
        await new Promise(r => setTimeout(r, 50));
        const closedHidden = await page.cdp.eval('document.getElementById("gids-paneel").hidden');
        assert.equal(closedHidden, true, 'iPhone: #gids-paneel niet gesloten na sluit()');
        assert.deepEqual(page.errors, [], `iPhone console/page errors: ${page.errors.join(' | ')}`);
      } finally {
        await page.close();
      }
    }

    // --- 4c. Samsung TV 1920x1080 ---
    {
      const page = await chrome.newPage();
      try {
        await page.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false,
        });
        await page.cdp.send('Page.navigate', { url: `${baseUrl}/tv-app/index.html` });
        await waitForExpr(page.cdp, 'window.__tvGids && typeof window.__tvGids.open === "function"');
        await page.cdp.eval('window.__tvGids.zetDemoStaat({ spel: "HTFR", toonSpel: true })');
        await new Promise(r => setTimeout(r, 100));

        const before = await page.cdp.eval(`(() => {
          const de = document.documentElement;
          return { overflow: de.scrollWidth > de.clientWidth, scrollW: de.scrollWidth, clientW: de.clientWidth };
        })()`);
        assert.equal(before.overflow, false, `TV overflow voor open: ${before.scrollW} > ${before.clientW}`);

        await page.cdp.eval('window.__tvGids.open()');
        await new Promise(r => setTimeout(r, 100));

        const opened = await page.cdp.eval(`(() => {
          const de = document.documentElement;
          const pan = document.getElementById('tv-gids-paneel');
          const r = pan.getBoundingClientRect();
          const cs = getComputedStyle(pan);
          const foc = pan.querySelector('.is-focused');
          const fcs = foc ? getComputedStyle(foc) : null;
          return {
            overflow: de.scrollWidth > de.clientWidth,
            scrollW: de.scrollWidth, clientW: de.clientWidth,
            zichtbaar: cs.display !== 'none' && r.width > 400 && r.height > 400,
            heeftGoudenFocus: !!fcs && (fcs.borderColor.includes('245, 197, 66') || fcs.borderTopColor.includes('245, 197, 66')),
            borderColor: fcs ? fcs.borderColor : null,
          };
        })()`);
        assert.equal(opened.overflow, false, `TV overflow na open: ${opened.scrollW} > ${opened.clientW}`);
        assert.equal(opened.zichtbaar, true, 'TV: #tv-gids-paneel niet zichtbaar na open()');
        assert.equal(opened.heeftGoudenFocus, true, `TV: gouden focus-rand ontbreekt (borderColor=${opened.borderColor})`);

        await page.cdp.eval('window.__tvGids.sluit()');
        await new Promise(r => setTimeout(r, 50));
        const closedDisplay = await page.cdp.eval('getComputedStyle(document.getElementById("tv-gids-paneel")).display');
        assert.equal(closedDisplay, 'none', `TV: #tv-gids-paneel niet gesloten (display=${closedDisplay})`);
        assert.deepEqual(page.errors, [], `TV console/page errors: ${page.errors.join(' | ')}`);
      } finally {
        await page.close();
      }
    }
  } finally {
    await chrome.close();
    server.close();
  }
});

/* ---------- 5. Strikte ES5-check op tv-app/index.html ---------- */
function stripCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  let hasTemplateLiteral = false;
  const n = src.length;
  // Eenvoudige tokenizer die comments, strings en regex-literals stript maar template-backticks detecteert
  let prevNonSpace = '';
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    // Regelcommentaar
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      out += ' ';
      continue;
    }
    // Blokcommentaar
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) {
        if (src[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      out += ' ';
      continue;
    }
    // Strings
    if (ch === '"' || ch === "'") {
      const q = ch;
      i++;
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      out += '""';
      prevNonSpace = '"';
      continue;
    }
    // Template literal
    if (ch === '`') {
      hasTemplateLiteral = true;
      i++;
      while (i < n && src[i] !== '`') {
        if (src[i] === '\\') i++;
        i++;
      }
      i++;
      out += '""';
      prevNonSpace = '"';
      continue;
    }
    // Regex literal na operator / sleutelwoord
    if (ch === '/' && /[=(:,!&|?{};\n\[+\-*~^]/.test(prevNonSpace || '=')) {
      i++;
      let inClass = false;
      while (i < n && (inClass || src[i] !== '/')) {
        if (src[i] === '\\') i++;
        else if (src[i] === '[') inClass = true;
        else if (src[i] === ']') inClass = false;
        if (src[i] === '\n') break;
        i++;
      }
      i++;
      while (i < n && /[gimsuy]/.test(src[i])) i++;
      out += ' /r/ ';
      prevNonSpace = '/';
      continue;
    }

    out += ch;
    if (!/\s/.test(ch)) prevNonSpace = ch;
    i++;
  }
  return { code: out, hasTemplateLiteral };
}

await test('5. Strikte ES5-check op alle inline <script> blokken in tv-app/index.html', () => {
  const html = readFileSync(path.join(ROOT, 'tv-app/index.html'), 'utf8');
  const scriptRe = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  const blocks = [];
  let m;
  while ((m = scriptRe.exec(html)) !== null) blocks.push(m[1]);
  assert.ok(blocks.length >= 1, 'Geen inline <script> blokken gevonden in tv-app/index.html');

  const fouten = [];
  blocks.forEach((raw, idx) => {
    // Syntax-check
    try {
      // eslint-disable-next-line no-new-func
      new Function(raw);
    } catch (e) {
      fouten.push(`script[${idx}] syntaxfout: ${e.message}`);
    }

    const { code, hasTemplateLiteral } = stripCommentsAndStrings(raw);
    if (hasTemplateLiteral) fouten.push(`script[${idx}] bevat template literal (\`)`);

    const checks = [
      ['const/let', /\b(const|let)\b/],
      ['arrow function (=>)', /=>/],
      ['optional chaining (?.)', /\?\./],
      ['nullish coalescing (??)', /\?\?/],
      ['class keyword', /\bclass\b/],
      ['for...of', /\bfor\s*\([^;()]*\bof\b/],
      ['spread/rest (...)', /\.\.\./],
      ['destructuring (var/arg)', /\bvar\s*[\[{]/],
      ['destructuring (param)', /\bfunction\b[^(]*\(\s*[\[{]/],
    ];
    for (const [label, re] of checks) {
      const hit = re.exec(code);
      if (hit) {
        const regel = code.slice(0, hit.index).split('\n').length;
        fouten.push(`script[${idx}] regel ~${regel}: verboden ES6+ constructie: ${label} (${hit[0]})`);
      }
    }
  });

  assert.deepEqual(fouten, [], `ES5-schendingen in tv-app/index.html:\n  - ${fouten.join('\n  - ')}`);
});

console.log(`\nSamenvatting missie_gids: ${geslaagd} geslaagd, ${gefaald} gefaald, ${overgeslagen} overgeslagen`);
process.exit(gefaald ? 1 : 0);
