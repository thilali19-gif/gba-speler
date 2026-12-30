// Testsuite v24: DS 1 Groot Scherm + ⇄ Scherm + Navigatie-Lichtlijn (Web-app & Samsung TV)
// Draaien: node tests/ds_1scherm_en_lijn.mjs
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const Gids = require(path.join(ROOT, 'docs/gids.js'));

let geslaagd = 0;
let gefaald = 0;

async function test(naam, fn) {
  try {
    await fn();
    geslaagd++;
    console.log(`GOED  ${naam}`);
  } catch (err) {
    gefaald++;
    console.log(`FOUT  ${naam}`);
    console.log(`      ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n      ') : err}`);
  }
}

/* ---------- 1. Versie-check (v24) ---------- */
await test('1. Versie-check: APP_VERSIE = 24 in docs/app.js en gba-speler-v24 in docs/sw.js', () => {
  const appJs = readFileSync(path.join(ROOT, 'docs/app.js'), 'utf8');
  const swJs = readFileSync(path.join(ROOT, 'docs/sw.js'), 'utf8');
  assert.match(appJs, /\bconst\s+APP_VERSIE\s*=\s*24\s*;/, 'APP_VERSIE = 24 ontbreekt in docs/app.js');
  assert.match(swJs, /['"]gba-speler-v24['"]/, 'gba-speler-v24 ontbreekt in docs/sw.js');
});

/* ---------- 2. Node unit-tests: Gids.berekenLichtlijn & Gids.tekenLichtlijn ---------- */
await test('2a. Gids.berekenLichtlijn: zichtbaar, doelRing in beeld, gevecht verbergt lijn', () => {
  const inBeeldVoortgang = {
    inGevecht: false,
    kaart: { groep: 37, nummer: 5, x: 10, y: 10 },
    actief: {
      id: 'test_doel',
      locatie: 'Vermilion City',
      doelKaart: { groep: 37, nummer: 5, x: 14, y: 8 },
      pijl: { teken: '↗', graden: 63, opZelfdeKaart: true, dx: 4, dy: -2, stappen: 6 },
    },
  };
  const res = Gids.berekenLichtlijn(inBeeldVoortgang, { breedte: 480, hoogte: 320 });
  assert.equal(res.zichtbaar, true, 'Lijn moet zichtbaar zijn buiten gevecht');
  assert.equal(res.inBeeld, true, 'Doel op (dx=4, dy=-2) moet in beeld liggen');
  assert.equal(res.doelRing, true, 'doelRing moet true zijn wanneer doel in beeld ligt');
  assert.equal(res.startX, 240);
  assert.equal(res.startY, 160);
  assert.ok(res.endX > res.startX && res.endY < res.startY, 'Eindpunt moet rechtsboven liggen');

  const verWegVoortgang = {
    inGevecht: false,
    kaart: { groep: 37, nummer: 5, x: 10, y: 10 },
    actief: {
      id: 'test_ver',
      locatie: 'Cerulean City',
      pijl: { teken: '→', graden: 90, opZelfdeKaart: false },
    },
  };
  const ver = Gids.berekenLichtlijn(verWegVoortgang, { breedte: 480, hoogte: 320 });
  assert.equal(ver.zichtbaar, true, 'Lijn moet zichtbaar zijn richting andere kaart');
  assert.equal(ver.doelRing, false, 'doelRing moet false zijn als doel niet in beeld ligt');
  assert.ok(ver.endX > ver.startX, 'Richting → moet naar rechts wijzen');

  const gevechtRes = Gids.berekenLichtlijn({ ...inBeeldVoortgang, inGevecht: true }, { breedte: 480, hoogte: 320 });
  assert.equal(gevechtRes.zichtbaar, false, 'Lijn moet verborgen zijn bij inGevecht === true');
  assert.equal(gevechtRes.reden, 'gevecht');
});

await test('2b. Gids.tekenLichtlijn: tekent lijn + respecteert prefers-reduced-motion (lineDashOffset === 0)', () => {
  function maakMockCanvas(w = 480, h = 320) {
    const calls = [];
    const ctx = {
      shadowColor: '',
      shadowBlur: 0,
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      lineDashOffset: 99,
      _dashOffsets: [],
      clearRect(...a) { calls.push(['clearRect', ...a]); },
      save() { calls.push(['save']); },
      restore() { calls.push(['restore']); },
      beginPath() { calls.push(['beginPath']); },
      moveTo(x, y) { calls.push(['moveTo', x, y]); },
      lineTo(x, y) { calls.push(['lineTo', x, y]); },
      arc(x, y, r) { calls.push(['arc', x, y, r]); },
      setLineDash(d) { calls.push(['setLineDash', d]); },
      createLinearGradient() { return { addColorStop() {} }; },
      stroke() {
        calls.push(['stroke', this.lineDashOffset]);
        this._dashOffsets.push(this.lineDashOffset);
      },
      fill() { calls.push(['fill']); },
    };
    return { width: w, height: h, getContext: () => ctx, ctx, calls };
  }

  const voortgang = {
    inGevecht: false,
    kaart: { groep: 37, nummer: 5, x: 10, y: 10 },
    actief: {
      id: 'test_doel',
      locatie: 'Vermilion City',
      pijl: { teken: '↗', graden: 63, opZelfdeKaart: true, dx: 4, dy: -2, stappen: 6 },
    },
  };

  // Normale beweging: lineDashOffset beweegt bij t=1500ms
  const cNorm = maakMockCanvas();
  const okNorm = Gids.tekenLichtlijn(cNorm, voortgang, 1500, { aan: true, reducedMotion: false });
  assert.equal(okNorm, true, 'tekenLichtlijn moet true teruggeven');
  assert.ok(cNorm.ctx._dashOffsets[0] !== 0, `Normale modus moet bewegende dashOffset hebben, kreeg ${cNorm.ctx._dashOffsets[0]}`);

  // Reduced motion: lineDashOffset MOET 0 zijn
  const cRed = maakMockCanvas();
  const okRed = Gids.tekenLichtlijn(cRed, voortgang, 1500, { aan: true, reducedMotion: true });
  assert.equal(okRed, true, 'tekenLichtlijn met reducedMotion moet true teruggeven');
  assert.equal(cRed.ctx._dashOffsets[0], 0, `reducedMotion moet lineDashOffset === 0 geven, kreeg ${cRed.ctx._dashOffsets[0]}`);

  // In gevecht: tekent niets en geeft false
  const cGev = maakMockCanvas();
  const okGev = Gids.tekenLichtlijn(cGev, { ...voortgang, inGevecht: true }, 1500, { aan: true });
  assert.equal(okGev, false, 'tekenLichtlijn moet false geven in gevecht');
  assert.equal(cGev.ctx._dashOffsets.length, 0, 'In gevecht mag er geen stroke plaatsvinden');

  // Uitgeschakeld (aan: false): tekent niets
  const cUit = maakMockCanvas();
  const okUit = Gids.tekenLichtlijn(cUit, voortgang, 1500, { aan: false });
  assert.equal(okUit, false, 'tekenLichtlijn moet false geven wanneer aan === false');
});

/* ---------- 3. Strikte ES5-check op alle inline <script>-blokken in tv-app/index.html ---------- */
function stripCommentsAndStrings(src) {
  let out = '';
  let i = 0;
  let hasTemplateLiteral = false;
  const n = src.length;
  let prevNonSpace = '';
  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && src[i] !== '\n') i++;
      out += ' ';
      continue;
    }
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

await test('3. Strikte ES5-check op alle inline <script> blokken in tv-app/index.html', () => {
  const html = readFileSync(path.join(ROOT, 'tv-app/index.html'), 'utf8');
  const scriptRe = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/gi;
  const blocks = [];
  let m;
  while ((m = scriptRe.exec(html)) !== null) blocks.push(m[1]);
  assert.ok(blocks.length >= 1, 'Geen inline <script> blokken gevonden in tv-app/index.html');

  const fouten = [];
  blocks.forEach((raw, idx) => {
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

/* ---------- Headless Chrome & HTTP-server helpers ---------- */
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
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'gba-v24-chrome-'));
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

async function waitForExpr(cdp, expr, timeoutMs = 25000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cdp.eval(`Boolean(${expr})`)) return;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Timeout wachten op: ${expr}`);
}

const { server, baseUrl } = await startStaticServer();
const chrome = await launchChrome();

try {
  /* ---------- 4. Web-app DS 1 Groot Scherm + ⇄ Scherm (iPhone 390×844 & Mac 1280×800) ---------- */
  await test('4. Web-app DS 1 Groot Scherm + ⇄ Scherm op iPhone (390×844) en Mac (1280×800)', async () => {
    const viewports = [
      { naam: 'iPhone', width: 390, height: 844, dpr: 2, mobile: true },
      { naam: 'Mac', width: 1280, height: 800, dpr: 1, mobile: false },
    ];

    const hthgPath = path.join(ROOT, 'tv-app/roms/HTHG.nds');
    assert.ok(existsSync(hthgPath), 'tv-app/roms/HTHG.nds ontbreekt');

    for (let vi = 0; vi < viewports.length; vi++) {
      const vp = viewports[vi];
      const page = await chrome.newPage();
      try {
        await page.cdp.send('DOM.enable');
        await page.cdp.send('Emulation.setDeviceMetricsOverride', {
          width: vp.width, height: vp.height, deviceScaleFactor: vp.dpr, mobile: vp.mobile,
        });
        if (vp.mobile) await page.cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });

        await page.cdp.send('Page.navigate', { url: `${baseUrl}/docs/index.html` });
        await waitForExpr(page.cdp, 'window.GS && window.GS.db');
        // Wis opgeslagen layout zodat default (enkel-boven) altijd schoon getest wordt
        await page.cdp.eval('window.GS.db.del("layout_v24").catch(() => {})');

        if (vi === 0) {
          // Laad echte HTHG.nds via het normale #rom-input file-veld (wordt in IndexedDB bewaard voor volgende viewport)
          const doc = await page.cdp.send('DOM.getDocument', { depth: 1 });
          const inp = await page.cdp.send('DOM.querySelector', { nodeId: doc.root.nodeId, selector: '#rom-input' });
          assert.ok(inp && inp.nodeId, '#rom-input niet gevonden');
          await page.cdp.send('DOM.setFileInputFiles', { nodeId: inp.nodeId, files: [hthgPath] });
        } else {
          // Herlaad pagina zodat layout_v24=null opnieuw als default (0 = enkel-boven) ingelezen wordt
          await page.cdp.send('Page.reload');
        }

        await waitForExpr(page.cdp, 'window.GS && window.GS.romInfo && window.GS.romInfo.kind === "ds"', 30000);
        await page.cdp.eval('window.GS.startGame()');
        await waitForExpr(page.cdp, '!document.getElementById("game").hidden && !document.getElementById("btn-layout").hidden', 30000);
        await new Promise(r => setTimeout(r, 250));

        // 1) Default is enkel-boven + knop toont ⇄ Scherm
        const initState = await page.cdp.eval(`(() => {
          const btn = document.getElementById('btn-layout');
          const lbl = document.getElementById('layout-lbl');
          const wrap = document.getElementById('screen-wrap');
          return {
            mode: btn.dataset.mode,
            label: lbl.textContent.trim(),
            onlyTop: wrap.classList.contains('ds-only-top'),
            onlyBot: wrap.classList.contains('ds-only-bot'),
            layoutIdx: window.GS.layoutIdx,
          };
        })()`);
        assert.equal(initState.mode, 'enkel-boven', `${vp.naam}: default DS layout moet enkel-boven zijn, kreeg ${initState.mode}`);
        assert.equal(initState.label, '⇄ Scherm', `${vp.naam}: #btn-layout moet ⇄ Scherm tonen, kreeg ${initState.label}`);
        assert.equal(initState.onlyTop, true, `${vp.naam}: #screen-wrap mist ds-only-top`);
        assert.equal(initState.onlyBot, false, `${vp.naam}: #screen-wrap mag geen ds-only-bot hebben`);

        // 2) 1 tik op #btn-layout wisselt direct naar enkel-onder
        await page.cdp.eval('document.getElementById("btn-layout").click()');
        await new Promise(r => setTimeout(r, 80));
        const naTik1 = await page.cdp.eval(`(() => {
          const btn = document.getElementById('btn-layout');
          const wrap = document.getElementById('screen-wrap');
          const lcd2 = document.getElementById('lcd2');
          const r = lcd2.getBoundingClientRect();
          const tl = window.GS.mapDsTouch(r.left, r.top, r);
          const mid = window.GS.mapDsTouch(r.left + r.width / 2, r.top + r.height / 2, r);
          const br = window.GS.mapDsTouch(r.right - 0.1, r.bottom - 0.1, r);
          return {
            mode: btn.dataset.mode,
            onlyBot: wrap.classList.contains('ds-only-bot'),
            onlyTop: wrap.classList.contains('ds-only-top'),
            w: Math.round(r.width),
            h: Math.round(r.height),
            tl, mid, br,
          };
        })()`);
        assert.equal(naTik1.mode, 'enkel-onder', `${vp.naam}: 1 tik moet naar enkel-onder wisselen`);
        assert.equal(naTik1.onlyBot, true, `${vp.naam}: #screen-wrap mist ds-only-bot`);
        assert.ok(naTik1.w >= 256 && naTik1.h >= 192, `${vp.naam}: #lcd2 op enkel-onder te klein (${naTik1.w}x${naTik1.h})`);
        assert.deepEqual(naTik1.tl, { x: 0, y: 0 }, `${vp.naam}: touch-mapping linksboven moet (0,0) zijn`);
        assert.deepEqual(naTik1.mid, { x: 128, y: 96 }, `${vp.naam}: touch-mapping midden moet (128,96) zijn`);
        assert.deepEqual(naTik1.br, { x: 255, y: 191 }, `${vp.naam}: touch-mapping rechtsonder moet (255,191) zijn`);

        // 3) 1 tik op #btn-layout wisselt terug naar enkel-boven
        await page.cdp.eval('document.getElementById("btn-layout").click()');
        await new Promise(r => setTimeout(r, 80));
        const naTik2 = await page.cdp.eval('document.getElementById("btn-layout").dataset.mode');
        assert.equal(naTik2, 'enkel-boven', `${vp.naam}: 2e tik moet terug naar enkel-boven`);

        // 4) Op Mac: Tab-toets wisselt ook enkel-boven <-> enkel-onder
        if (vp.naam === 'Mac') {
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
          });
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
          });
          await new Promise(r => setTimeout(r, 80));
          const naTab1 = await page.cdp.eval('document.getElementById("btn-layout").dataset.mode');
          assert.equal(naTab1, 'enkel-onder', 'Mac: Tab moet wisselen naar enkel-onder');

          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
          });
          await page.cdp.send('Input.dispatchKeyEvent', {
            type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
          });
          await new Promise(r => setTimeout(r, 80));
          const naTab2 = await page.cdp.eval('document.getElementById("btn-layout").dataset.mode');
          assert.equal(naTab2, 'enkel-boven', 'Mac: 2e Tab moet terug naar enkel-boven');
        }

        // 5) Ingedrukt houden (~500ms) via echte pointerdown/pointerup (CDP mousePressed/mouseReleased) op #btn-layout schakelt naar stapel
        const btnBox = await page.cdp.eval(`(() => {
          const r = document.getElementById('btn-layout').getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
        })()`);
        await page.cdp.send('Input.dispatchMouseEvent', {
          type: 'mousePressed', x: btnBox.x, y: btnBox.y, button: 'left', clickCount: 1,
        });
        await new Promise(r => setTimeout(r, 520));
        await page.cdp.send('Input.dispatchMouseEvent', {
          type: 'mouseReleased', x: btnBox.x, y: btnBox.y, button: 'left', clickCount: 1,
        });
        await new Promise(r => setTimeout(r, 100));
        const naHold = await page.cdp.eval(`(() => {
          const btn = document.getElementById('btn-layout');
          const wrap = document.getElementById('screen-wrap');
          return {
            mode: btn.dataset.mode,
            onlyTop: wrap.classList.contains('ds-only-top'),
            onlyBot: wrap.classList.contains('ds-only-bot'),
          };
        })()`);
        assert.equal(naHold.mode, 'stapel', `${vp.naam}: ~500ms ingedrukt houden moet naar stapel schakelen, kreeg ${naHold.mode}`);
        assert.equal(naHold.onlyTop, false, `${vp.naam}: stapel mag geen ds-only-top hebben`);
        assert.equal(naHold.onlyBot, false, `${vp.naam}: stapel mag geen ds-only-bot hebben`);

        // 6) 1 tik daarna brengt direct terug naar enkel-boven
        await page.cdp.eval('document.getElementById("btn-layout").click()');
        await new Promise(r => setTimeout(r, 80));
        const naStapelTik = await page.cdp.eval('document.getElementById("btn-layout").dataset.mode');
        assert.equal(naStapelTik, 'enkel-boven', `${vp.naam}: 1 tik vanuit stapel moet direct terug naar enkel-boven`);

        assert.deepEqual(page.errors, [], `${vp.naam} DS errors: ${page.errors.join(' | ')}`);
      } finally {
        await page.close();
      }
    }
  });

  /* ---------- 5. Web-app Navigatie-Lichtlijn in Headless Chrome ---------- */
  await test('5. Web-app Navigatie-Lichtlijn: pixels, gevecht-verbergen, #gids-lijn-toggle & reduced-motion', async () => {
    const page = await chrome.newPage();
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1280, height: 800, deviceScaleFactor: 1, mobile: false,
      });
      await page.cdp.send('Page.navigate', { url: `${baseUrl}/docs/index.html?testrom=/tv-app/roms/HTFR.gba` });
      await waitForExpr(page.cdp, 'window.GS && window.GS.romInfo && window.__gidsUI');
      await page.cdp.eval('localStorage.removeItem("gba-gids-lijn-aan")');
      await page.cdp.eval('window.GS.startGame()');
      await waitForExpr(page.cdp, 'window.__gidsUI.staat().beschikbaar && !document.getElementById("gids-balk").hidden');
      await new Promise(r => setTimeout(r, 200));

      // Helper om non-zero alpha pixels op #gids-lijn te tellen
      const telLijnPixels = () => page.cdp.eval(`(() => {
        const c = document.getElementById('gids-lijn');
        if (!c || c.width === 0 || c.height === 0) return { hidden: !c || c.hidden, gevecht: c?.classList.contains('verborgen-gevecht') || false, pixels: 0 };
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 10) n++;
        return { hidden: c.hidden, gevecht: c.classList.contains('verborgen-gevecht'), pixels: n, w: c.width, h: c.height };
      })()`);

      await page.cdp.eval('window.__gidsUI.tekenLichtlijn()');
      const aan = await telLijnPixels();
      assert.equal(aan.hidden, false, 'Web lichtlijn moet zichtbaar zijn (hidden === false)');
      assert.ok(aan.pixels > 50, `Web lichtlijn moet non-zero pixels tekenen op #gids-lijn, kreeg ${aan.pixels}`);

      // Verdwijnt automatisch wanneer inGevecht === true
      await page.cdp.eval(`(() => {
        const orig = window.Gids.leesVoortgang;
        window.__origLees = orig;
        window.Gids.leesVoortgang = (opts) => {
          const v = orig(opts);
          return v ? { ...v, inGevecht: true } : v;
        };
        window.__gidsUI.ververs();
        window.__gidsUI.tekenLichtlijn();
      })()`);
      const gevecht = await telLijnPixels();
      assert.equal(gevecht.hidden, true, 'Lichtlijn moet hidden=true zijn tijdens gevecht');
      assert.equal(gevecht.gevecht, true, 'Lichtlijn moet .verborgen-gevecht class krijgen');
      assert.equal(gevecht.pixels, 0, `Lichtlijn moet 0 zichtbare pixels hebben in gevecht, kreeg ${gevecht.pixels}`);

      // Herstel naar buiten gevecht
      await page.cdp.eval(`(() => {
        window.Gids.leesVoortgang = window.__origLees;
        window.__gidsUI.ververs();
        window.__gidsUI.tekenLichtlijn();
      })()`);
      const hersteld = await telLijnPixels();
      assert.ok(hersteld.pixels > 50, 'Lichtlijn moet na gevecht weer verschijnen');

      // Schakelaar #gids-lijn-toggle zet lichtlijn 1-tik uit/aan + localStorage['gba-gids-lijn-aan']
      await page.cdp.eval('window.__gidsUI.open()');
      await new Promise(r => setTimeout(r, 80));
      await page.cdp.eval('document.getElementById("gids-lijn-toggle").click()');
      await new Promise(r => setTimeout(r, 80));
      const naUit = await page.cdp.eval(`(() => ({
        ls: localStorage.getItem('gba-gids-lijn-aan'),
        pressed: document.getElementById('gids-lijn-toggle').getAttribute('aria-pressed'),
        state: document.getElementById('gids-lijn-state').textContent.trim(),
        lijnAan: window.__gidsUI.staat().lijnAan,
      }))()`);
      const pixUit = await telLijnPixels();
      assert.equal(naUit.ls, '0', 'localStorage[gba-gids-lijn-aan] moet "0" zijn na uitzetten');
      assert.equal(naUit.pressed, 'false', 'aria-pressed moet false zijn');
      assert.equal(naUit.lijnAan, false, 'lijnAan moet false zijn');
      assert.equal(pixUit.pixels, 0, 'Na uitzetten moeten er 0 pixels op #gids-lijn staan');

      // 1 tik weer aan
      await page.cdp.eval('document.getElementById("gids-lijn-toggle").click()');
      await new Promise(r => setTimeout(r, 80));
      const naAan = await page.cdp.eval(`(() => ({
        ls: localStorage.getItem('gba-gids-lijn-aan'),
        pressed: document.getElementById('gids-lijn-toggle').getAttribute('aria-pressed'),
        lijnAan: window.__gidsUI.staat().lijnAan,
      }))()`);
      const pixAan = await telLijnPixels();
      assert.equal(naAan.ls, '1', 'localStorage[gba-gids-lijn-aan] moet "1" zijn na aanzetten');
      assert.equal(naAan.pressed, 'true', 'aria-pressed moet true zijn');
      assert.equal(naAan.lijnAan, true, 'lijnAan moet true zijn');
      assert.ok(pixAan.pixels > 50, 'Na aanzetten moeten er weer pixels op #gids-lijn staan');

      // Reduced-motion check in echte Chrome via Emulation.setEmulatedMedia
      await page.cdp.send('Emulation.setEmulatedMedia', {
        features: [{ name: 'prefers-reduced-motion', value: 'reduce' }],
      });
      const dashReduced = await page.cdp.eval(`(() => {
        const c = document.getElementById('gids-lijn');
        const ctx = c.getContext('2d');
        const origStroke = ctx.stroke.bind(ctx);
        let firstDash = null;
        ctx.stroke = function () {
          if (firstDash === null) firstDash = ctx.lineDashOffset;
          return origStroke();
        };
        const v = window.__gidsUI.staat().voortgang;
        window.Gids.tekenLichtlijn(c, v, 2500, { aan: true });
        ctx.stroke = origStroke;
        return {
          matches: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
          firstDash,
        };
      })()`);
      assert.equal(dashReduced.matches, true, 'prefers-reduced-motion media query niet actief');
      assert.equal(dashReduced.firstDash, 0, `prefers-reduced-motion moet lineDashOffset === 0 geven, kreeg ${dashReduced.firstDash}`);

      assert.deepEqual(page.errors, [], `Web lichtlijn errors: ${page.errors.join(' | ')}`);
    } finally {
      await page.close();
    }
  });

  /* ---------- 6. Samsung TV (1920×1080): DS 1 Groot Scherm + Tab + #tv-ds-wissel + GBA Lichtlijn ---------- */
  await test('6. Samsung TV (1920×1080): DS 1 Groot Scherm + Tab/#tv-ds-wissel + GBA Lichtlijn + schakelaar', async () => {
    const page = await chrome.newPage();
    try {
      await page.cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false,
      });
      await page.cdp.send('Page.navigate', { url: `${baseUrl}/tv-app/index.html` });
      await waitForExpr(page.cdp, 'window.__tvGids && typeof window.__tvGids.zetDemoStaat === "function"');
      await page.cdp.eval('localStorage.removeItem("tarik.tv.dslay2"); localStorage.removeItem("tv-gids-lijn-aan");');

      // --- 6a. DS 1 Groot Scherm ---
      await page.cdp.eval('window.__tvGids.zetDemoStaat({ spel: "HTHG", toonSpel: true })');
      await new Promise(r => setTimeout(r, 120));

      const dsInit = await page.cdp.eval(`(() => {
        const wrap = document.getElementById('dsWrap');
        const btn = document.getElementById('tv-ds-wissel');
        const txt = document.getElementById('tv-ds-wissel-txt');
        return {
          enkelBoven: wrap.classList.contains('enkel-boven'),
          enkelOnder: wrap.classList.contains('enkel-onder'),
          btnOn: btn.classList.contains('on'),
          txt: txt.textContent.trim(),
        };
      })()`);
      assert.equal(dsInit.enkelBoven, true, 'TV DS default layout moet enkel-boven zijn');
      assert.equal(dsInit.enkelOnder, false, 'TV DS default layout mag geen enkel-onder zijn');
      assert.equal(dsInit.btnOn, true, 'TV #tv-ds-wissel moet zichtbaar zijn (.on) bij DS');
      assert.match(dsInit.txt, /Boven/, `TV #tv-ds-wissel-txt verwacht Boven, kreeg ${dsInit.txt}`);

      // Tab wisselt naar enkel-onder
      await page.cdp.send('Input.dispatchKeyEvent', {
        type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
      });
      await page.cdp.send('Input.dispatchKeyEvent', {
        type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, nativeVirtualKeyCode: 9,
      });
      await new Promise(r => setTimeout(r, 80));
      const dsNaTab = await page.cdp.eval(`(() => ({
        enkelBoven: document.getElementById('dsWrap').classList.contains('enkel-boven'),
        enkelOnder: document.getElementById('dsWrap').classList.contains('enkel-onder'),
        txt: document.getElementById('tv-ds-wissel-txt').textContent.trim(),
      }))()`);
      assert.equal(dsNaTab.enkelOnder, true, 'TV: Tab moet wisselen naar enkel-onder');
      assert.equal(dsNaTab.enkelBoven, false, 'TV: enkel-boven moet weg zijn na Tab');
      assert.match(dsNaTab.txt, /Onder/, `TV #tv-ds-wissel-txt verwacht Onder, kreeg ${dsNaTab.txt}`);

      // Klik op #tv-ds-wissel wisselt terug naar enkel-boven
      await page.cdp.eval('document.getElementById("tv-ds-wissel").click()');
      await new Promise(r => setTimeout(r, 80));
      const dsNaKlik = await page.cdp.eval(`(() => ({
        enkelBoven: document.getElementById('dsWrap').classList.contains('enkel-boven'),
        enkelOnder: document.getElementById('dsWrap').classList.contains('enkel-onder'),
        txt: document.getElementById('tv-ds-wissel-txt').textContent.trim(),
      }))()`);
      assert.equal(dsNaKlik.enkelBoven, true, 'TV: klik #tv-ds-wissel moet terug naar enkel-boven');
      assert.match(dsNaKlik.txt, /Boven/, `TV #tv-ds-wissel-txt verwacht Boven, kreeg ${dsNaKlik.txt}`);

      // --- 6b. GBA Lichtlijn op Samsung TV ---
      const telTvPixels = () => page.cdp.eval(`(() => {
        const c = document.getElementById('tv-gids-lijn');
        if (!c || c.width === 0 || c.height === 0) return { on: !!(c && c.classList.contains('on')), pixels: 0 };
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 3; i < d.length; i += 4) if (d[i] > 10) n++;
        return { on: c.classList.contains('on'), pixels: n, w: c.width, h: c.height };
      })()`);

      await page.cdp.eval('window.__tvGids.zetDemoStaat({ spel: "HTFR", toonSpel: true, inGevecht: false })');
      await new Promise(r => setTimeout(r, 120));
      const tvAan = await telTvPixels();
      assert.equal(tvAan.on, true, 'TV GBA lichtlijn moet .on hebben');
      assert.ok(tvAan.pixels > 100, `TV GBA lichtlijn moet non-zero pixels tekenen, kreeg ${tvAan.pixels}`);

      // Verdwijnt bij inGevecht: true
      await page.cdp.eval('window.__tvGids.zetDemoStaat({ spel: "HTFR", toonSpel: true, inGevecht: true })');
      await new Promise(r => setTimeout(r, 100));
      const tvGev = await telTvPixels();
      assert.equal(tvGev.on, false, 'TV lichtlijn moet .on verliezen bij inGevecht: true');
      assert.equal(tvGev.pixels, 0, `TV lichtlijn moet 0 pixels hebben in gevecht, kreeg ${tvGev.pixels}`);

      // Terug naar buiten gevecht en schakelaar #tv-gids-lijn-btn testen
      await page.cdp.eval('window.__tvGids.zetDemoStaat({ spel: "HTFR", toonSpel: true, inGevecht: false })');
      await page.cdp.eval('window.__tvGids.open()');
      await new Promise(r => setTimeout(r, 100));

      // Klik uit
      await page.cdp.eval('document.getElementById("tv-gids-lijn-btn").click()');
      await new Promise(r => setTimeout(r, 80));
      const tvUitState = await page.cdp.eval(`(() => ({
        ls: localStorage.getItem('tv-gids-lijn-aan'),
        staat: document.getElementById('tv-gids-lijn-staat').textContent.trim(),
        isAan: document.getElementById('tv-gids-lijn-btn').classList.contains('is-aan'),
      }))()`);
      const tvUitPix = await telTvPixels();
      assert.equal(tvUitState.ls, '0', 'TV localStorage[tv-gids-lijn-aan] moet "0" zijn');
      assert.equal(tvUitState.staat, 'UIT', 'TV schakelaar tekst moet UIT zijn');
      assert.equal(tvUitState.isAan, false, 'TV schakelaar mag geen is-aan hebben');
      assert.equal(tvUitPix.pixels, 0, 'TV lichtlijn moet 0 pixels hebben na uitzetten');

      // Klik weer aan
      await page.cdp.eval('document.getElementById("tv-gids-lijn-btn").click()');
      await new Promise(r => setTimeout(r, 80));
      const tvWeerAan = await page.cdp.eval(`(() => ({
        ls: localStorage.getItem('tv-gids-lijn-aan'),
        staat: document.getElementById('tv-gids-lijn-staat').textContent.trim(),
        isAan: document.getElementById('tv-gids-lijn-btn').classList.contains('is-aan'),
      }))()`);
      const tvWeerPix = await telTvPixels();
      assert.equal(tvWeerAan.ls, '1', 'TV localStorage[tv-gids-lijn-aan] moet "1" zijn');
      assert.equal(tvWeerAan.staat, 'AAN', 'TV schakelaar tekst moet AAN zijn');
      assert.equal(tvWeerAan.isAan, true, 'TV schakelaar moet is-aan hebben');
      assert.ok(tvWeerPix.pixels > 100, 'TV lichtlijn moet weer pixels tekenen na aanzetten');

      assert.deepEqual(page.errors, [], `TV errors: ${page.errors.join(' | ')}`);
    } finally {
      await page.close();
    }
  });
} finally {
  await chrome.close();
  server.close();
}

console.log(`\nSamenvatting ds_1scherm_en_lijn: ${geslaagd} geslaagd, ${gefaald} gefaald`);
process.exit(gefaald ? 1 : 0);
