// GBA Speler - web-app (Mac + iPhone). Motoren: mGBA (GBA) en NooDS (DS) via WebAssembly.
'use strict';

const FRAME_MS = 1000 * 280896 / 16777216; // 59,7275 fps
const LOCAL_SAVE_MS = 10000;               // lokaal opslaan
const CLOUD_SAVE_MS = 60000;               // online opslaan tijdens spelen
const CLOUD_SAVE_DS_MS = 300000;           // DS-standen zijn groter (1,6 MB): elke 5 minuten, en altijd bij pauze of wegklikken
const SPEEDS = [2, 4, 8];
const KEY = { A: 0, B: 1, SELECT: 2, START: 3, RIGHT: 4, LEFT: 5, UP: 6, DOWN: 7, R: 8, L: 9 };
const bit = k => 1 << { A: 8, B: 0, X: 9, Y: 1, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7, L: 10, R: 11 }[k];
const isLocal = ['localhost', '127.0.0.1'].includes(location.hostname);
const params = new URLSearchParams(location.search);
const $ = id => document.getElementById(id);

/* ---------- opslag op dit apparaat (IndexedDB) ---------- */
const db = {
  _db: null,
  open() {
    return this._db ??= new Promise((ok, err) => {
      const r = indexedDB.open('gba-speler', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('kv');
      r.onsuccess = () => ok(r.result); r.onerror = () => err(r.error);
    });
  },
  async get(k) { const d = await this.open(); return new Promise((ok, err) => { const r = d.transaction('kv').objectStore('kv').get(k); r.onsuccess = () => ok(r.result); r.onerror = () => err(r.error); }); },
  async set(k, v) { const d = await this.open(); return new Promise((ok, err) => { const t = d.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => ok(); t.onerror = () => err(t.error); }); },
  async del(k) { const d = await this.open(); return new Promise((ok, err) => { const t = d.transaction('kv', 'readwrite'); const store = t.objectStore('kv'); if (store.delete) store.delete(k); else store.put(null, k); t.oncomplete = () => ok(); t.onerror = () => err(t.error); }); },
  async keys() { const d = await this.open(); return new Promise((ok, err) => { const r = d.transaction('kv').objectStore('kv').getAllKeys(); r.onsuccess = () => ok(r.result); r.onerror = () => err(r.error); }); },
  // Grote bestanden (DS-spellen tot 512 MB) in stukken van 16 MB: één groot stuk loopt vast.
  async setBig(k, u8) {
    const n = Math.ceil(u8.length / BIG) || 1;
    for (let i = 0; i < n; i++) await this.set(`${k}#${i}`, u8.slice(i * BIG, (i + 1) * BIG));
    await this.set(k, { big: true, n, len: u8.length });
  },
  async getBig(k) {
    const h = await this.get(k);
    if (!h || h instanceof Uint8Array) return h ?? null; // oud formaat: in één stuk
    const out = new Uint8Array(h.len);
    for (let i = 0; i < h.n; i++) out.set(await this.get(`${k}#${i}`), i * BIG);
    return out;
  },
};
const BIG = 16 * 1024 * 1024;

/* ---------- pakketje: save + stand, gecomprimeerd ---------- */
async function gz(data, mode) {
  const s = new Blob([data]).stream().pipeThrough(mode === 'in' ? new CompressionStream('gzip') : new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(s).arrayBuffer());
}
async function packBundle(b) {
  const head = new TextEncoder().encode(JSON.stringify({ v: 1, savedAt: b.savedAt, device: b.device, game: b.game, savLen: b.sav.length, stateLen: b.state.length }));
  const out = new Uint8Array(8 + head.length + b.sav.length + b.state.length);
  out.set([71, 83, 80, 49]); new DataView(out.buffer).setUint32(4, head.length, true);
  out.set(head, 8); out.set(b.sav, 8 + head.length); out.set(b.state, 8 + head.length + b.sav.length);
  return gz(out, 'in');
}
async function unpackBundle(bytes) {
  const raw = await gz(bytes, 'out');
  if (String.fromCharCode(...raw.subarray(0, 4)) !== 'GSP1') throw new Error('onbekend formaat');
  const n = new DataView(raw.buffer).getUint32(4, true);
  const h = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + n)));
  const o = 8 + n;
  return { savedAt: h.savedAt, device: h.device, game: h.game, sav: raw.slice(o, o + h.savLen), state: raw.slice(o + h.savLen, o + h.savLen + h.stateLen) };
}
const b64 = u8 => { let s = ''; for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s.replace(/\s/g, '')), c => c.charCodeAt(0));

/* ---------- online opslag: privé GitHub-repo ---------- */
const cloud = {
  token: null, owner: 'thilali19-gif', repo: 'gba-speler-saves', sha: null, lastErr: null,
  api: isLocal && params.get('api') ? params.get('api') : 'https://api.github.com',
  get on() { return !!this.token; },
  path(game) { return `${game}.stand`; },
  headers() { return { Authorization: `Bearer ${this.token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }; },
  url(game) { return `${this.api}/repos/${this.owner}/${this.repo}/contents/${encodeURIComponent(this.path(game))}`; },
  async check() {
    try {
      const ur = await fetch(`${this.api}/user`, { headers: this.headers(), cache: 'no-store' });
      if (ur.ok) { const u = await ur.json(); if (u?.login) { this.owner = u.login; await db.set('owner', u.login); } }
    } catch {}
    const r = await fetch(`${this.api}/repos/${this.owner}/${this.repo}`, { headers: this.headers(), cache: 'no-store' });
    if (r.status === 401) throw new Error('sleutel klopt niet');
    if (r.status === 404) throw new Error('repo gba-speler-saves niet gevonden of geen toegang');
    if (!r.ok) throw new Error('GitHub antwoordt ' + r.status);
  },
  async pull(game, signal) {
    const r = await fetch(this.url(game), { headers: this.headers(), cache: 'no-store', signal });
    if (r.status === 404) { this.sha = null; return null; }
    if (!r.ok) throw new Error('ophalen mislukt (' + r.status + ')');
    const j = await r.json();
    let bytes;
    if (j.content) bytes = unb64(j.content);
    else { // groter dan 1 MB: los ophalen
      const raw = await fetch(this.url(game), { headers: { ...this.headers(), Accept: 'application/vnd.github.raw' }, cache: 'no-store', signal });
      bytes = new Uint8Array(await raw.arrayBuffer());
    }
    const b = await unpackBundle(bytes);
    this.sha = j.sha; // pas als alles binnen is: anders zou een halve download de nieuwere stand kunnen overschrijven
    return b;
  },
  async pullGame(game, signal) {
    const r = await fetch(this.url(game), { headers: this.headers(), cache: 'no-store', signal });
    if (r.status === 404) return { bundle: null, sha: null };
    if (!r.ok) throw new Error('ophalen mislukt (' + r.status + ')');
    const j = await r.json();
    let bytes;
    if (j.content) bytes = unb64(j.content);
    else {
      const raw = await fetch(this.url(game), { headers: { ...this.headers(), Accept: 'application/vnd.github.raw' }, cache: 'no-store', signal });
      bytes = new Uint8Array(await raw.arrayBuffer());
    }
    const bundle = await unpackBundle(bytes);
    return { bundle, sha: j.sha };
  },
  async listRoms() {
    const r = await fetch(`${this.api}/repos/${this.owner}/${this.repo}/contents/spel`, { headers: this.headers(), cache: 'no-store' });
    if (r.status === 404) return [];
    if (!r.ok) throw new Error('kluis antwoordt ' + r.status);
    // GBA: CODE.gba. DS: CODE.nds.gz (of in stukken). SNES: CODE.sfc / CODE.smc
    const groups = new Map();
    for (const f of await r.json()) {
      if (!/\.(gba|nds|sfc|smc|snes)(\.gz)?(\.\d+)?$/i.test(f.name)) continue;
      const base = f.name.replace(/\.\d+$/, '');
      const part = Number((f.name.match(/\.(\d+)$/) || [0, 0])[1]);
      if (!groups.has(base)) groups.set(base, []);
      groups.get(base).push({ name: f.name, size: f.size, part });
    }
    return [...groups].map(([base, parts]) => {
      parts.sort((a, b) => a.part - b.part);
      return { ...fileInfo(base), parts, size: parts.reduce((t, x) => t + x.size, 0) };
    }).sort((a, b) => (a.kind === b.kind ? a.title.localeCompare(b.title) : a.kind === 'gba' ? -1 : 1));
  },
  async savedGames() {
    const r = await fetch(`${this.api}/repos/${this.owner}/${this.repo}/contents/`, { headers: this.headers(), cache: 'no-store' });
    if (!r.ok) return new Set();
    return new Set((await r.json()).filter(x => /\.stand$/i.test(x.name)).map(x => x.name.replace(/\.stand$/i, '').toUpperCase()));
  },
  async downloadRom(f, onProgress) {
    const base = `${this.api}/repos/${this.owner}/${this.repo}/contents/spel`;
    const total = f.size, out = new Uint8Array(total);
    let got = 0;
    for (const part of f.parts) {
      const res = await fetch(`${base}/${encodeURIComponent(part.name)}`, { headers: { ...this.headers(), Accept: 'application/vnd.github.raw' }, cache: 'no-store' });
      if (!res.ok) throw new Error('downloaden mislukt (' + res.status + ')');
      const rd = res.body.getReader(), end = got + part.size;
      for (;;) {
        const { done, value } = await rd.read();
        if (done) break;
        out.set(value.subarray(0, Math.max(0, Math.min(value.length, end - got))), got);
        got += value.length;
        onProgress?.(Math.min(100, Math.round(got / total * 100)));
      }
      if (got !== end) throw new Error('spel niet compleet binnengekomen');
    }
    return out;
  },
  async downloadRomToDb(f, key, onProgress) {
    const base = `${this.api}/repos/${this.owner}/${this.repo}/contents/spel`;
    const total = f.size;
    await db.set(key, null);
    const buf = new Uint8Array(BIG);
    let idx = 0, fill = 0, got = 0;
    try {
      for (const part of f.parts) {
        const res = await fetch(`${base}/${encodeURIComponent(part.name)}`, { headers: { ...this.headers(), Accept: 'application/vnd.github.raw' }, cache: 'no-store' });
        if (!res.ok) throw new Error('downloaden mislukt (' + res.status + ')');
        const rd = res.body.getReader();
        let partGot = 0;
        for (;;) {
          const { done, value } = await rd.read();
          if (done) break;
          if (!value || !value.length) continue;
          partGot += value.length;
          got += value.length;
          let off = 0;
          while (off < value.length) {
            const take = Math.min(value.length - off, BIG - fill);
            buf.set(value.subarray(off, off + take), fill);
            fill += take;
            off += take;
            if (fill === BIG) {
              await db.set(`${key}#${idx++}`, buf);
              fill = 0;
            }
          }
          onProgress?.(total ? Math.min(100, Math.round(got / total * 100)) : 0);
        }
        if (partGot !== part.size) throw new Error('spel niet compleet binnengekomen');
      }
      if (fill > 0 || idx === 0) {
        await db.set(`${key}#${idx++}`, fill === BIG ? buf : buf.slice(0, fill));
      }
      if (got !== f.size) throw new Error('spel niet compleet binnengekomen');
      const meta = { big: true, n: idx, len: got };
      await db.set(key, meta);
      return meta;
    } catch (e) {
      for (let i = 0; i < idx; i++) { try { await db.del(`${key}#${i}`); } catch {} }
      throw e;
    }
  },
  async push(bundle) {
    const body = { message: `Stand ${bundle.device} ${new Date(bundle.savedAt).toISOString()}`, content: b64(await packBundle(bundle)) };
    if (this.sha) body.sha = this.sha;
    const r = await fetch(this.url(bundle.game), { method: 'PUT', headers: { ...this.headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status === 409 || r.status === 422) return 'conflict';
    if (!r.ok) throw new Error('opslaan mislukt (' + r.status + ')');
    this.sha = (await r.json()).content.sha;
    return 'ok';
  },
  async pushGame(bundle, sha) {
    const body = { message: `Stand ${bundle.device} ${new Date(bundle.savedAt).toISOString()}`, content: b64(await packBundle(bundle)) };
    if (sha) body.sha = sha;
    const r = await fetch(this.url(bundle.game), { method: 'PUT', headers: { ...this.headers(), 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status === 409 || r.status === 422) return { status: 'conflict', sha: null };
    if (!r.ok) throw new Error('opslaan mislukt (' + r.status + ')');
    return { status: 'ok', sha: (await r.json()).content.sha };
  },
};

/* ---------- motor ---------- */
let M = null, romInfo = null, joyKeys = 0, joyTouch = 0, joyPad = 0;
let running = false, fast = false, speedIdx = 1, t0 = 0, ticks = 0, framesRun = 0, dirty = false;
let lastLocal = 0, lastCloud = 0, local = null, pushing = null, audioCtx = null, audioT = 0, imageData = null, ctx2d = null;
let lastInput = 0; // laatste keer dat je echt een knop of het scherm gebruikte
const stats = { frames: 0, start: 0 };

function deviceName() {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(ua))) return 'iPad';
  if (/Macintosh/.test(ua)) return 'Mac';
  return 'Computer';
}

const GAME_NAMES = {
  BPRE: 'Pokémon FireRed', BPGE: 'Pokémon LeafGreen', BPEE: 'Pokémon Emerald', AXVE: 'Pokémon Ruby', AXPE: 'Pokémon Sapphire',
  IPKE: 'Pokémon HeartGold', IPGE: 'Pokémon SoulSilver', CPUE: 'Pokémon Platinum', ADAE: 'Pokémon Diamond', APAE: 'Pokémon Pearl',
  IRBO: 'Pokémon Black', IRAO: 'Pokémon White', IREO: 'Pokémon Black 2', IRDO: 'Pokémon White 2', IRAJ: 'Pokémon White (Japans)', IRBJ: 'Pokémon Black (Japans)',
  HTRK: 'Emerald: Tarik Edition',
  HTFR: 'FireRed: Tarik Edition',
  HTHG: 'HeartGold: Tarik Edition',
  HTB2: 'Black 2: Tarik Edition',
  SMW: 'Super Mario World',
  ALTTP: 'Zelda: A Link to the Past',
};
const GAME_COVERS = {
  HTRK: 'covers/HTRK.jpg',
  HTFR: 'covers/HTFR.jpg',
  HTHG: 'covers/HTHG.jpg',
  HTB2: 'covers/HTB2.jpg',
  SMW: 'covers/SMW.jpg',
  ALTTP: 'covers/ALTTP.jpg',
};
function gameCode(idOrName) {
  const raw = String(idOrName || '').trim().split('/').pop();
  if (!raw) return '';
  const up = raw.toUpperCase();
  if (GAME_NAMES[up] || GAME_COVERS[up]) return up;
  const prefix = up.replace(/\.(GBA|NDS|SFC|SMC|SNES)(\.GZ)?(\.\d+)?$/i, '').split(/[_\-\s]/)[0];
  if (GAME_NAMES[prefix] || GAME_COVERS[prefix]) return prefix;
  if (/MARIO.*WORLD|SMW/.test(up)) return 'SMW';
  if (/ZELDA|LINK.*PAST|ALTTP/.test(up)) return 'ALTTP';
  return up.slice(0, 4);
}
function gameName(idOrName, fallback) {
  const code = gameCode(idOrName);
  return GAME_NAMES[code] || fallback || code;
}
function gameCover(idOrName) {
  const code = gameCode(idOrName);
  return GAME_COVERS[code] || null;
}
// Info uit een bestandsnaam in de kluis, bv. BPRE.gba, IPKE.nds.gz, SMW.sfc
function fileInfo(name) {
  const base = String(name || '').replace(/\.\d+$/, '');
  const kind = /\.nds/i.test(base) ? 'ds' : /\.(sfc|smc|snes)/i.test(base) ? 'snes' : 'gba';
  const id = gameCode(base);
  const stem = base.replace(/\.(gba|nds|sfc|smc|snes)(\.gz)?$/i, '');
  return { name: base, id, kind, gz: /\.gz$/i.test(base), title: gameName(id, stem.replace(/[_-]+/g, ' ')), cover: gameCover(id) };
}
const txtAt = (rom, a, b) => String.fromCharCode(...rom.subarray(a, b)).replace(/\0/g, '').trim();
function readRomInfo(rom) { // GBA-kop
  const title = txtAt(rom, 0xA0, 0xAC), code = txtAt(rom, 0xAC, 0xB0);
  return { id: (code || title || 'spel').replace(/[^A-Za-z0-9_-]/g, '_'), name: GAME_NAMES[code] || title || 'Spel', kind: 'gba' };
}
function readDsInfo(rom) { // DS-kop
  const title = txtAt(rom, 0, 12), code = txtAt(rom, 12, 16);
  return { id: (code || title || 'ds').replace(/[^A-Za-z0-9_-]/g, '_'), name: GAME_NAMES[code] || title || 'DS-spel', kind: 'ds', gz: false };
}
function readSnesInfo(rom, fileName) { // SNES-kop (LoROM 0x7FC0 / HiROM 0xFFC0, optioneel +512B .smc header)
  const off = (rom.length % 1024 === 512) ? 512 : 0;
  let internal = '';
  for (const base of [0x7FC0, 0xFFC0]) {
    if (rom.length >= off + base + 21) {
      const s = txtAt(rom, off + base, off + base + 21).replace(/[^\x20-\x7E]/g, '').trim();
      if (s.length >= 4 && /[A-Z]{3}/i.test(s)) { internal = s; break; }
    }
  }
  const stem = String(fileName || '').replace(/\.(sfc|smc|snes)(\.gz)?$/i, '').replace(/[_-]+/g, ' ').trim();
  const combined = (internal + ' ' + stem).toUpperCase();
  let id = '';
  if (/SUPER\s*MARIO\s*WORLD|\bSMW\b/.test(combined)) id = 'SMW';
  else if (/ZELDA|LINK\s*TO\s*THE\s*PAST|\bALTTP\b/.test(combined)) id = 'ALTTP';
  else id = (stem || internal || 'SNES').replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 16).toUpperCase();
  return { id, name: GAME_NAMES[id] || stem || internal || 'SNES-spel', kind: 'snes', gz: false };
}

/* ---------- motoren: zelfde bediening voor GBA en DS ---------- */
let E = null; // actieve motor
function loadScript(src) { return new Promise((ok, err) => { const el = document.createElement('script'); el.src = src; el.onload = ok; el.onerror = () => err(new Error(src + ' laden mislukt')); document.head.appendChild(el); }); }

async function bootGba(rom) {
  M = await GbaCore();
  const p = M._gs_alloc(rom.length);
  M.HEAPU8.set(rom, p);
  if (!M._gs_load(p, rom.length)) throw new Error('spel laden mislukt');
  const m = M;
  return {
    kind: 'gba', W: 240, H: 160, rate: 32768, frameMs: FRAME_MS, m, rom: new DataView(rom.buffer, rom.byteOffset, rom.length),
    run() { m._gs_run(); }, setJoy(j) { m._gs_set_joy(j); }, touch() {},
    fb() { return new Uint8Array(m.HEAPU8.buffer, m._gs_fb(), 240 * 160 * 4); },
    audio() { const n = m._gs_audio_frames(); return n ? new Int16Array(m.HEAP16.buffer, m._gs_audio(), n * 2) : null; },
    async applySav(sav) { m.HEAPU8.set(sav.subarray(0, m._gs_sav_cap()), m._gs_sav()); },
    getSav() { const sz = m._gs_sav_size(); return sz ? m.HEAPU8.slice(m._gs_sav(), m._gs_sav() + sz) : null; },
    saveState() { const n = m._gs_state_save(); return m.HEAPU8.slice(m._gs_state_ptr(), m._gs_state_ptr() + n); },
    loadState(st) { const p = m._gs_alloc(st.length); m.HEAPU8.set(st, p); const ok = m._gs_state_load(p, st.length) === 1; m._gs_free(p); return ok; },
    applyCheats(list) {
      if (!m._gs_cheat_reset || !m._gs_cheat_set) return;
      m._gs_cheat_reset();
      const enc = new TextEncoder(); let idx = 0;
      for (const ch of list) {
        const joined = ch.codes.map(x => x.trim()).filter(Boolean).join('+');
        if (!joined) continue;
        const b = enc.encode(joined + '\0'), p = m._gs_alloc(b.length);
        m.HEAPU8.set(b, p); m._gs_cheat_set(idx++, 1, p); m._gs_free(p);
      }
    },
  };
}

async function bootDs(data, sav) {
  if (!window.NoodsCore) await loadScript('noods-core.js');
  M = await NoodsCore({ print() {}, printErr() {} });
  M.FS.mkdir('/g');
  const fs = M.FS.open('/g/spel.nds', 'w'); M.FS.write(fs, data, 0, data.length, 0, true); M.FS.close(fs); // geen kopie
  if (sav?.length) M.FS.writeFile('/g/spel.dsv', sav);
  if (!M._ds_load()) throw new Error('DS-spel laden mislukt');
  const m = M;
  let tX = 0, tY = 0, tOn = false, tHold = 0;
  const eng = {
    kind: 'ds', W: 256, H: 384, rate: 32729, frameMs: 1000 / 59.8261, data,
    // Een korte tik valt soms tussen twee beelden: houd hem minstens 4 beelden vast.
    run() { m._ds_run(); if (tOn) lastInput = Date.now(); if (tHold > 0 && --tHold === 0 && !tOn) m._ds_set_touch(tX, tY, 0); }, setJoy(j) { m._ds_set_joy(j); },
    touch(x, y, on) {
      tX = x | 0; tY = y | 0; tOn = on;
      if (on) { if (!tHold) tHold = 4; m._ds_set_touch(tX, tY, 1); } else if (!tHold) m._ds_set_touch(tX, tY, 0);
    },
    setHiRes(on) { m._ds_set_hires?.(on ? 1 : 0); },
    fbW() { return m._ds_fb_w ? m._ds_fb_w() : 256; },
    fbH() { return m._ds_fb_h ? m._ds_fb_h() : 384; },
    fb() { const w = eng.fbW(), h = eng.fbH(); return new Uint8Array(m.HEAPU8.buffer, m._ds_fb(), w * h * 4); },
    audio() { const n = m._ds_audio_frames(); return n ? new Int16Array(m.HEAP16.buffer, m._ds_audio(), n * 2) : null; },
    // Een andere save in een lopend DS-spel: motor opnieuw starten met die save (veiliger dan overschrijven).
    async applySav(s) { const romData = data; E = null; M = null; E = await bootDs(romData, s); if (dsMooi) E.setHiRes(1); return E; },
    getSav() { m._ds_sav_flush(); try { return m.FS.readFile('/g/spel.dsv'); } catch { return null; } },
    saveState() { const n = m._ds_state_save(); if (!n) throw new Error('stand bewaren mislukt'); return m.HEAPU8.slice(m._ds_state_ptr(), m._ds_state_ptr() + n); },
    loadState(st) { const p = m._ds_alloc(st.length); m.HEAPU8.set(st, p); const ok = m._ds_state_load(p, st.length) === 1; m._ds_free(p); return ok; },
    readRam(addr, len) {
      if (!m._ds_read_ram || len <= 0 || len > 65536) return null;
      const p = m._ds_alloc(len);
      if (!p) return null;
      const n = m._ds_read_ram(addr >>> 0, p, len);
      const out = n === len ? m.HEAPU8.slice(p, p + n) : null;
      m._ds_free(p);
      return out;
    },
    applyCheats(list) {
      if (!m._ds_cheats_reload || !window.Extra) return;
      m.FS.writeFile('/g/spel.cht', window.Extra.buildNoodsCht(list));
      m._ds_cheats_reload();
    },
  };
  return eng;
}

const DS_TRIM_MARGIN = 256 * 1024;
const DS_MIN_SIZE = 0x4000;
const DS_MAX_SIZE = 512 * 1024 * 1024;
function dsTrimSize(head, maxLen) {
  if (!head || head.length < 0x84) return 0;
  const used = new DataView(head.buffer, head.byteOffset, head.byteLength).getUint32(0x80, true);
  if (used < DS_MIN_SIZE || used > DS_MAX_SIZE) return 0;
  const cap = Math.min(DS_MAX_SIZE, maxLen || DS_MAX_SIZE);
  return Math.min(cap, used + DS_TRIM_MARGIN);
}

async function streamUnpackDs(key, isGz, onProgress) {
  const k = key || (await db.get('rommeta'))?.key;
  const h = k ? await db.get(k) : await db.get('rom');
  if (!h) throw new Error('DS-spel niet gevonden op dit apparaat');
  const isBig = !(h instanceof Uint8Array) && !!h.big;
  const blockCount = isBig ? h.n : 1;
  let idx = 0, cancelled = false;
  const src = new ReadableStream({
    async pull(controller) {
      if (cancelled) return;
      if (idx >= blockCount) { controller.close(); return; }
      const chunk = isBig ? await db.get(`${k}#${idx++}`) : (idx++, h);
      if (cancelled) return;
      if (!chunk) { controller.error(new Error('DS-spel is incompleet')); return; }
      controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk));
    },
    cancel() { cancelled = true; },
  });
  const stream = isGz ? src.pipeThrough(new DecompressionStream('gzip')) : src;
  const reader = stream.getReader();
  const head = new Uint8Array(0x200);
  let headLen = 0, target = 0, out = null, pos = 0, fallback = null, fallbackLen = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value || !value.length) continue;
    let off = 0;
    if (headLen < 0x200) {
      const take = Math.min(0x200 - headLen, value.length);
      head.set(value.subarray(0, take), headLen);
      headLen += take;
      off = take;
      if (headLen === 0x200) {
        target = dsTrimSize(head, isGz ? DS_MAX_SIZE : (h instanceof Uint8Array ? h.byteLength : h.len));
        if (target > 0) {
          out = new Uint8Array(target);
          out.set(head, 0);
          pos = 0x200;
          onProgress?.(Math.min(100, Math.round(pos / target * 100)));
        } else {
          fallback = [head];
          fallbackLen = 0x200;
        }
      }
    }
    if (headLen === 0x200 && off < value.length) {
      if (target > 0) {
        const take = Math.min(value.length - off, target - pos);
        if (take > 0) {
          out.set(value.subarray(off, off + take), pos);
          pos += take;
          onProgress?.(Math.min(100, Math.round(pos / target * 100)));
        }
      } else {
        const rest = off ? value.subarray(off) : value;
        if (fallbackLen + rest.length > DS_MAX_SIZE) {
          try { await reader.cancel(); } catch {}
          throw new Error('DS-spel is te groot');
        }
        fallback.push(rest);
        fallbackLen += rest.length;
      }
    }
    if (target > 0 && pos >= target) {
      try { await reader.cancel(); } catch {}
      break;
    }
  }
  if (headLen < 0x200) throw new Error('DS-spel is incompleet');
  if (target > 0) {
    if (pos < 0x200) throw new Error('DS-spel is incompleet');
    if (pos === target) return out;
    return pos < target * 0.9 ? out.slice(0, pos) : out.subarray(0, pos);
  }
  const res = new Uint8Array(fallbackLen);
  let p = 0;
  for (const c of fallback) { res.set(c, p); p += c.length; }
  return res;
}

async function bootSnes(data, sav) {
  if (!window.Nostalgist) await loadScript('nostalgist.umd.min.js');
  const snesCanvas = $('snes-lcd');
  snesCanvas.hidden = false;
  $('lcd').hidden = true;
  const nost = await window.Nostalgist.launch({
    core: 'snes9x',
    element: snesCanvas,
    rom: { fileName: 'spel.sfc', fileContent: new Blob([data]) },
    sram: sav?.length ? new Blob([sav]) : undefined,
    style: { width: '100%', height: '100%', display: 'block' },
    retroarchConfig: {
      video_smooth: false,
      input_player1_a: 'x',
      input_player1_b: 'z',
      input_player1_x: 's',
      input_player1_y: 'a',
      input_player1_l: 'q',
      input_player1_r: 'w',
      input_player1_start: 'enter',
      input_player1_select: 'rshift',
      input_player1_analog_dpad_mode: 1,
    },
  });
  const BTN_MAP = [
    [bit('A'), 'a'], [bit('B'), 'b'], [bit('X'), 'x'], [bit('Y'), 'y'],
    [bit('L'), 'l'], [bit('R'), 'r'], [bit('SELECT'), 'select'], [bit('START'), 'start'],
    [bit('UP'), 'up'], [bit('DOWN'), 'down'], [bit('LEFT'), 'left'], [bit('RIGHT'), 'right'],
  ];
  let prevJoy = 0, lastSram = sav?.length ? new Uint8Array(sav) : new Uint8Array(0), lastState = new Uint8Array(0), fastWas = false;
  return {
    kind: 'snes', selfDriven: true, W: 256, H: 224, rate: 32040, frameMs: 1000 / 60,
    run() {}, touch() {}, fb() { return null; }, audio() { return null; },
    setJoy(j) {
      if (j === prevJoy) return;
      const diff = j ^ prevJoy;
      for (const [m, name] of BTN_MAP) {
        if (diff & m) { if (j & m) nost.pressDown(name); else nost.pressUp(name); }
      }
      prevJoy = j;
    },
    setFast(on) {
      if (on === fastWas) return;
      fastWas = on;
      try { nost.sendCommand('FAST_FORWARD'); } catch {}
    },
    pause(on) { try { if (on) nost.pause(); else nost.resume(); } catch {} },
    async syncSave() {
      try {
        const sramBlob = await nost.saveSRAM();
        if (sramBlob) lastSram = new Uint8Array(await sramBlob.arrayBuffer());
      } catch {}
      try {
        const st = await nost.saveState();
        if (st?.state) lastState = new Uint8Array(await st.state.arrayBuffer());
      } catch {}
    },
    async applySav() {},
    getSav() { return lastSram.length ? lastSram : null; },
    saveState() { return lastState; },
    loadState(st) {
      if (!st?.length) return false;
      nost.loadState(new Blob([st])).catch(() => {});
      return true;
    },
    applyCheats() {},
    async stop() {
      try { await nost.exit({ removeCanvas: false }); } catch {}
      snesCanvas.hidden = true;
      $('lcd').hidden = false;
    },
  };
}

// Start de motor voor het huidige spel. sav: save die er meteen in moet (DS/SNES lezen die bij het laden).
async function bootCore(rom, sav) {
  if (romInfo?.kind === 'ds') {
    busy('DS-spel starten…');
    const data = romInfo.gz ? await gz(rom, 'out') : rom;
    E = await bootDs(data, sav);
  } else if (romInfo?.kind === 'snes') {
    busy('SNES-spel starten…');
    const data = romInfo.gz ? await gz(rom, 'out') : rom;
    E = await bootSnes(data, sav);
  } else E = await bootGba(rom);
}

// Zet een save (+ stand) in de motor. fresh: de motor is net met deze save gestart.
async function applyBundle(b, fresh) {
  if (!b || !E) return false;
  if (!(fresh && E.kind === 'ds')) await E.applySav(b.sav);
  if (!b.state.length) return true;
  if (E.loadState(b.state)) return true;
  // Stand van een andere motor: verder vanaf de save in het spel. De oude stand blijft bewaard.
  if (E.kind === 'ds') { await db.set('bundle-oud:' + b.game, b); toast('Gestart vanaf de save in het spel'); }
  return false;
}

function savHasData(sav) {
  if (!sav || !sav.length) return false;
  let end = sav.length;
  if (end >= 122 && String.fromCharCode(...sav.slice(end - 16, end)) === '|-DESMUME SAVE-|') {
    end -= 122;
  }
  let count = 0;
  for (let i = 0; i < end; i++) {
    const b = sav[i];
    if (b !== 0x00 && b !== 0xFF && ++count >= 16) return true;
  }
  return false;
}

function captureBundle() {
  const state = E.saveState();
  const sav = E.getSav() ?? local?.sav ?? new Uint8Array(0);
  return { savedAt: Date.now(), device: deviceName(), game: romInfo.id, sav, state };
}

function captureThumb() {
  try {
    const c = $('lcd');
    if (!c || !c.width || !c.height) return null;
    return c.toDataURL('image/jpeg', 0.82);
  } catch { return null; }
}

async function saveLocal() {
  if (!E || !dirty) return local;
  if (E.syncSave) await E.syncSave();
  const nieuw = captureBundle();
  if (local && savHasData(local.sav) && !savHasData(nieuw.sav)) {
    dirty = false;
    lastLocal = performance.now();
    return local;
  }
  local = nieuw;
  dirty = false;
  await db.set('bundle:' + romInfo.id, local);
  const th = captureThumb();
  if (th) db.set('thumb:' + romInfo.id, th).catch(() => {});
  lastLocal = performance.now();
  return local;
}

async function saveCloud(force) {
  if (!cloud.on || !local) return;
  if (!force && local.savedAt <= (local.pushedAt || 0)) return;
  if (pushing) return pushing;
  pushing = (async () => {
    try {
      const b = local;
      if (!savHasData(b.sav)) {
        let hasRemote = !!cloud.sha;
        let remote = null;
        if (!hasRemote) {
          remote = await cloud.pull(b.game);
          hasRemote = !!(remote && savHasData(remote.sav));
        }
        if (hasRemote) {
          setCloud('err', 'Leeg spel wordt niet over je oude save opgeslagen');
          toast('Leeg spel wordt niet over je oude save opgeslagen');
          return;
        }
      }
      let r = await cloud.push(b);
      if (r === 'conflict') {
        const remote = await cloud.pull(romInfo.id);
        if (remote && ((!savHasData(b.sav) && savHasData(remote.sav)) || remote.savedAt > Math.min(b.savedAt, lastInput + 20000))) { await adoptRemote(remote); return; }
        r = await cloud.push(b);
      }
      if (r === 'ok') { b.pushedAt = b.savedAt; await db.set('bundle:' + romInfo.id, b); setCloud('on', 'Online opgeslagen ' + clock(b.savedAt)); }
    } catch (e) { setCloud('err', 'Online opslaan lukt niet: ' + e.message); }
    finally { lastCloud = performance.now(); pushing = null; }
  })();
  return pushing;
}

async function adoptRemote(remote) {
  if (E) await applyBundle(remote);
  local = { ...remote, pushedAt: remote.savedAt };
  dirty = false;
  await db.set('bundle:' + romInfo.id, local);
  toast(`Verder vanaf ${remote.device} (${clock(remote.savedAt)})`);
}

// Kies de nieuwste stand: van dit apparaat of online.
async function syncDown(signal) {
  if (!cloud.on || !romInfo) return;
  try {
    cloud.lastErr = null;
    const remote = await cloud.pull(romInfo.id, signal);
    setCloud('on', 'Gekoppeld');
    if (remote && remote.game === romInfo.id && (!local || (remote.savedAt > local.savedAt && (savHasData(remote.sav) || !savHasData(local.sav))))) {
      local = { ...remote, pushedAt: remote.savedAt };
      await db.set('bundle:' + romInfo.id, local);
      return true;
    }
  } catch (e) { cloud.lastErr = e.message; setCloud('err', e.message); }
  return false;
}

/* ---------- geluid ---------- */
const APP_VERSIE = 24;
let audioBufs = 0, audioMark = { t: 0, at: 0 }, geluidTestNr = 0;
function startAudio(nieuw) {
  if (window.AudioFix) {
    const prev = audioCtx;
    audioCtx = window.AudioFix.unlock(!!nieuw);
    if (audioCtx !== prev) audioT = 0;
    return;
  }
  // Veilige fallback als AudioFix ontbreekt
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
  if (audioCtx && (nieuw || audioCtx.state === 'closed')) { audioCtx.close?.().catch?.(() => {}); audioCtx = null; }
  if (!audioCtx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) audioCtx = new AC(); audioT = 0; }
  audioCtx?.resume?.()?.catch?.(() => {});
  audioMark = { t: audioCtx?.currentTime ?? 0, at: performance.now() };
}
// Op iPhone kan het geluid "aan" zeggen terwijl de klok stilstaat. Dan helpt alleen opnieuw beginnen.
function audioVast() {
  if (window.AudioFix) return window.AudioFix.isStuck();
  if (!audioCtx || audioCtx.state !== 'running') return true;
  const now = performance.now();
  if (audioCtx.currentTime > audioMark.t + 0.05) { audioMark = { t: audioCtx.currentTime, at: now }; return false; }
  return now - audioMark.at > 1000;
}
// Geluidstest: 1 lage piep via de spel-route, daarna 2 hoge piepen via de video-route.
function testGeluid() {
  startAudio(true);
  const ctx = audioCtx;
  if (!ctx) { $('m-status').textContent = 'Geluid starten lukt niet in deze browser.'; return; }
  const nr = ++geluidTestNr;
  const t = ctx.currentTime + 0.15, o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = 440; g.gain.value = 0.4; o.connect(g); g.connect(ctx.destination); o.start(t); o.stop(t + 0.7);
  const hz = 22050, n = hz * 2.2 | 0, w = new DataView(new ArrayBuffer(44 + n * 2)), tekst = (p, x) => [...x].forEach((c, k) => w.setUint8(p + k, c.charCodeAt(0)));
  tekst(0, 'RIFF'); w.setUint32(4, 36 + n * 2, true); tekst(8, 'WAVEfmt '); w.setUint32(16, 16, true); w.setUint16(20, 1, true); w.setUint16(22, 1, true); w.setUint32(24, hz, true); w.setUint32(28, hz * 2, true); w.setUint16(32, 2, true); w.setUint16(34, 16, true); tekst(36, 'data'); w.setUint32(40, n * 2, true);
  for (let k = 0; k < n; k++) { const s = k / hz, aan = (s > 1.3 && s < 1.6) || (s > 1.8 && s < 2.1); w.setInt16(44 + k * 2, aan ? Math.sin(s * 880 * 6.2832) * 12000 : 0, true); }
  const url = URL.createObjectURL(new Blob([w.buffer], { type: 'audio/wav' })), a = new Audio(url);
  a.playsInline = true; a.setAttribute('playsinline', '');
  let video = 'bezig';
  a.play().then(() => { video = 'goed'; }, e => { video = e.name; }); a.onended = () => URL.revokeObjectURL(url);
  $('m-status').textContent = 'Luister: 1 lage piep, dan 2 hoge piepen…';
  const c0 = ctx.currentTime;
  setTimeout(() => {
    if (nr !== geluidTestNr || $('menu').hidden) return;
    const st = window.AudioFix?.status?.() ?? { carrier: 'uit', session: navigator.audioSession?.type ?? 'onbekend' };
    const loopt = ctx.currentTime > c0 + 1;
    $('m-status').textContent = `Versie ${APP_VERSIE} · spel-route: ${ctx.state}, ${loopt ? 'klok loopt' : 'klok staat stil'} · iPhone-kanaal: ${st.carrier} · video-route: ${video} · stukjes geluid: ${audioBufs} · snel: ${fast ? 'AAN (dan geen geluid)' : 'uit'} · modus: ${st.session}`;
  }, 2500);
}
function pushAudio(frames) {
  if (window.AudioFix) {
    const nextCtx = window.AudioFix.getContext();
    if (nextCtx !== audioCtx) { audioCtx = nextCtx; audioT = 0; }
  }
  if (!audioCtx || audioCtx.state !== 'running' || frames <= 0) return;
  const now = audioCtx.currentTime;
  if (audioT < now + 0.02 || audioT > now + 0.25) audioT = now + 0.06;
  const s = E.audio(); if (!s) return;
  frames = s.length / 2;
  const buf = audioCtx.createBuffer(2, frames, E.rate);
  const L = buf.getChannelData(0), R = buf.getChannelData(1);
  for (let i = 0; i < frames; i++) { L[i] = s[i * 2] / 32768; R[i] = s[i * 2 + 1] / 32768; }
  const src = audioCtx.createBufferSource();
  src.buffer = buf; src.connect(audioCtx.destination); src.start(audioT); audioBufs++;
  audioT += frames / E.rate;
}

/* ---------- invoer ---------- */
const keymap = { ArrowUp: 'UP', ArrowDown: 'DOWN', ArrowLeft: 'LEFT', ArrowRight: 'RIGHT', KeyX: 'A', KeyZ: 'B', KeyD: 'X', KeyC: 'Y', Enter: 'START', Backspace: 'SELECT', ShiftRight: 'SELECT', KeyA: 'L', KeyS: 'R' };
addEventListener('keydown', e => {
  if (!running) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target?.tagName) || !!e.target?.isContentEditable;
  if (!typing && e.code === 'KeyT' && !e.metaKey && !e.ctrlKey && !e.altKey && $('menu').hidden && $('cheats').hidden && gidsBeschikbaar()) {
    gidsToggle();
    e.preventDefault();
    return;
  }
  if (typing) return;
  if (keymap[e.code]) { joyKeys |= bit(keymap[e.code]); e.preventDefault(); }
  if (e.code === 'Space') { setFast(true); e.preventDefault(); }
  if (e.code === 'KeyR' && E?.kind === 'gba' && $('menu').hidden) { doRewind(2); e.preventDefault(); }
  if (e.code === 'Escape') toggleMenu();
});
addEventListener('keyup', e => {
  if (keymap[e.code]) joyKeys &= ~bit(keymap[e.code]);
  if (e.code === 'Space') setFast(false);
});

let padHomeWas = false, padRwAt = 0;
function readPads() {
  joyPad = 0;
  if (!window.Controller) return false;
  const s = window.Controller.poll(E?.kind === 'ds');
  joyPad = s.mask;
  if (s.home && !padHomeWas) toggleMenu();
  padHomeWas = s.home;
  if (s.rewind && E?.kind === 'gba' && $('menu').hidden) {
    const now = performance.now();
    if (now - padRwAt > 260) { padRwAt = now; doRewind(1); }
  }
  if (E?.kind === 'ds' && $('menu').hidden) padPen(s);
  return s.fast;
}

// Controller-bediening op het startscherm (#home) en in het pauzemenu (#menu)
let padMenuIdx = 0, padMenuAt = 0, padMenuPrevA = false, padMenuPrevB = false;
function padMenuItems() {
  if (!$('ctrl-modal')?.hidden) return [];
  if (!$('home').hidden) return [...document.querySelectorAll('#home #games .game-card, #home #open-ctrl:not([hidden])')];
  if (!$('game').hidden && !$('menu').hidden) return [...document.querySelectorAll('#menu button.btn:not([hidden])')];
  return [];
}
function padMenuFocus(items, idx) {
  document.querySelectorAll('.pad-focus').forEach(el => el.classList.remove('pad-focus'));
  if (!items.length) return;
  padMenuIdx = ((idx % items.length) + items.length) % items.length;
  items[padMenuIdx].classList.add('pad-focus');
  items[padMenuIdx].scrollIntoView?.({ block: 'nearest' });
}
function padMenuTick(now) {
  requestAnimationFrame(padMenuTick);
  if (!window.Controller) return;
  const s = window.Controller.poll(false);
  if (!s.connected) return;
  const items = padMenuItems();
  if (!items.length) { padMenuPrevA = padMenuPrevB = false; return; }
  const m = s.mask;
  if (now - padMenuAt > 190) {
    if (m & (bit('DOWN') | bit('RIGHT'))) { padMenuFocus(items, padMenuIdx + 1); padMenuAt = now; }
    else if (m & (bit('UP') | bit('LEFT'))) { padMenuFocus(items, padMenuIdx - 1); padMenuAt = now; }
  }
  const aNow = !!(m & (bit('A') | bit('START')));
  const bNow = !!(m & bit('B'));
  if (aNow && !padMenuPrevA) {
    if (!document.querySelector('.pad-focus')) padMenuFocus(items, 0);
    items[padMenuIdx]?.click();
    padMenuAt = now + 220;
  } else if (bNow && !padMenuPrevB && !$('menu').hidden) {
    toggleMenu();
    padMenuAt = now + 220;
  }
  padMenuPrevA = aNow; padMenuPrevB = bNow;
}
requestAnimationFrame(padMenuTick);
// DS-aanwijzer met een controller: rechter stick beweegt, stick indrukken tikt.
// Geen rechter stick? Houd L2 (of L+R samen) vast: kruisje beweegt de aanwijzer, A tikt.
const pen = { x: 128, y: 96, on: false, until: 0, layoutWas: false };
function padPen(s) {
  const dz = v => (Math.abs(v) < 0.25 ? 0 : v);
  let dx = dz(s.rx), dy = dz(s.ry), tap = !!s.rClick;
  const hold = !!s.rewind || (joyPad & bit('L') && joyPad & bit('R'));
  if (hold) {
    dx += (joyPad & bit('RIGHT') ? 1 : 0) - (joyPad & bit('LEFT') ? 1 : 0);
    dy += (joyPad & bit('DOWN') ? 1 : 0) - (joyPad & bit('UP') ? 1 : 0);
    tap = tap || !!(joyPad & bit('A'));
    joyPad = 0;
  }
  movePen(dx * 2.4, dy * 2.4, tap, hold);
  const lay = !!s.lClick; // linker stick indrukken: andere schermindeling
  if (lay && !pen.layoutWas) nextLayout();
  pen.layoutWas = lay;
}
function movePen(dx, dy, tap, show) {
  const now = performance.now();
  pen.x = Math.max(1, Math.min(254, pen.x + dx)); pen.y = Math.max(1, Math.min(190, pen.y + dy));
  if (dx || dy || tap || show) pen.until = now + 2500;
  if (tap !== pen.on || (tap && (dx || dy))) { pen.on = tap; E.touch(pen.x, pen.y, tap); }
  const el = $('pen'); el.hidden = now > pen.until;
  if (!el.hidden) { el.style.left = pen.x / 2.56 + '%'; el.style.top = pen.y / 1.92 + '%'; el.classList.toggle('tap', tap); }
}

// Controller in de hand: geen aanraakknoppen nodig, dus de schermen worden groter (ook fijn met AirPlay naar de tv).
function padPresence() {
  const s = window.Controller ? window.Controller.poll(false) : { connected: false, name: '', webhidCount: 0 };
  const has = s.connected;
  document.documentElement.classList.toggle('pad', has);
  const sDot = $('side-pad-dot'), sTxt = $('side-pad-text');
  if (sDot) sDot.classList.toggle('on', has);
  if (sTxt) sTxt.textContent = has ? `${s.name}` : '8BitDo koppelen';
  const b = $('pad-badge');
  if (b) {
    if (has) {
      b.hidden = false; b.className = 'pad-badge on';
      b.textContent = `${s.name}${s.webhidCount ? ' (Rechtstreeks)' : ''} verbonden`;
    } else {
      b.hidden = true;
    }
  }
  layoutDs();
}
addEventListener('gamepadconnected', padPresence);
addEventListener('gamepaddisconnected', padPresence);
addEventListener('gamepadconnected', e => toast(`Controller verbonden: ${e.gamepad.id.replace(/\(.*\)/, '').trim().slice(0, 30)}`));
addEventListener('gamepaddisconnected', () => toast('Controller losgekoppeld'));

// Aanraakknoppen met meerdere vingers tegelijk, schuiven tussen knoppen mag.
const pointers = new Map();
let holdB = false;
function setHoldB(on) {
  holdB = !!on;
  const b = $('btn-hold-b');
  if (b) b.classList.toggle('on', holdB);
  touchUpdate();
}
function touchUpdate() {
  joyTouch = holdB ? bit('B') : 0;
  document.querySelectorAll('.tb.pressed').forEach(el => el.classList.remove('pressed'));
  for (const el of pointers.values()) {
    if (!el) continue;
    el.classList.add('pressed');
    for (const k of el.dataset.k.split(',')) joyTouch |= bit(k);
  }
}
function touchAt(e) { const el = document.elementFromPoint(e.clientX, e.clientY); return el?.closest?.('.tb') ?? null; }
function ensureTouchAudio() {
  if (!running || !$('menu').hidden) return;
  if (window.AudioFix) {
    if (!window.AudioFix.status().wanted) {
      startAudio(false);
    } else {
      window.AudioFix.onGesture();
      const nextCtx = window.AudioFix.getContext();
      if (nextCtx !== audioCtx) { audioCtx = nextCtx; audioT = 0; }
    }
    return;
  }
  if (audioVast()) startAudio(false);
}
const touchRoot = $('touch');
touchRoot.addEventListener('touchstart', ensureTouchAudio, { passive: true });
touchRoot.addEventListener('pointerdown', e => {
  if (e.target.closest?.('#btn-hold-b')) return;
  ensureTouchAudio(); e.preventDefault(); pointers.set(e.pointerId, touchAt(e)); touchUpdate(); navigator.vibrate?.(8);
});
touchRoot.addEventListener('pointermove', e => { if (pointers.has(e.pointerId)) { const el = touchAt(e); if (el !== pointers.get(e.pointerId)) { pointers.set(e.pointerId, el); touchUpdate(); } } });
for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) touchRoot.addEventListener(ev, e => { pointers.delete(e.pointerId); touchUpdate(); });

/* ---------- spellus, SkyEmu Rewind (10s), Filters & 3 Save-Slots ---------- */
function setFast(on) { fast = on; $('btn-fast').classList.toggle('on', on); }

let rwBuf = [], lastRwSnap = 0;
function doRewind(steps = 2) {
  if (!E || E.kind !== 'gba') { toast('Terugspoelen is voor GBA-spellen'); return false; }
  if (!rwBuf.length) { toast('Nog niets om terug te spoelen'); return false; }
  let st = null;
  for (let i = 0; i < steps && rwBuf.length; i++) st = rwBuf.pop();
  if (!st) return false;
  E.loadState(st);
  drawFrame();
  dirty = true;
  toast('⏪ Teruggespoeld');
  return true;
}

const FILTERS = [
  ['crisp', 'Scherp'],
  ['hd', 'HD Smooth (xBRZ)'],
  ['lcd', 'Retro LCD'],
  ['crt', 'Retro CRT'],
  ['warm', 'Warm (GBA)'],
];
let filterIdx = 0;
function applyFilter() {
  const [id, label] = FILTERS[filterIdx % FILTERS.length];
  const l1 = $('lcd'), l2 = $('lcd2'), l3 = $('snes-lcd'), gr = $('lcd-grid');
  for (const el of [l1, l2, l3]) {
    if (!el) continue;
    el.classList.toggle('flt-warm', id === 'warm');
    el.classList.toggle('flt-smooth', id === 'hd');
    el.classList.toggle('flt-hd', id === 'hd');
    el.classList.toggle('flt-crt', id === 'crt');
  }
  if (gr) {
    gr.hidden = id !== 'lcd' && id !== 'crt';
    gr.classList.toggle('crt-grid', id === 'crt');
  }
  const btn = $('m-filter');
  if (btn) btn.textContent = 'Filter: ' + label;
  if (id === 'hd' || id === 'crt') window.TrofeeAlbum?.unlock('shader_hd');
}

async function saveSlot(n) {
  if (!E || !romInfo) return false;
  const state = E.saveState();
  const sav = E.getSav() ?? local?.sav ?? new Uint8Array(0);
  const thumb = captureThumb();
  await db.set(`slot:${romInfo.id}:${n}`, { savedAt: Date.now(), sav, state, thumb });
  toast(`💾 Opgeslagen in Slot ${n}`);
  await renderSlots();
  return true;
}
async function loadSlot(n) {
  if (!E || !romInfo) return false;
  const s = await db.get(`slot:${romInfo.id}:${n}`);
  if (!s) { toast(`Slot ${n} is nog leeg`); return false; }
  await applyBundle({ sav: s.sav, state: s.state }, false);
  drawFrame();
  dirty = true;
  toast(`▶ Slot ${n} geladen`);
  if (!$('menu').hidden) toggleMenu();
  return true;
}
async function renderSlots() {
  const box = $('slot-strip');
  if (!box || !romInfo) return;
  box.innerHTML = '';
  for (let i = 1; i <= 3; i++) {
    const s = await db.get(`slot:${romInfo.id}:${i}`);
    const el = document.createElement('div');
    el.className = 'slot-box';
    const th = s?.thumb ? `<img src="${s.thumb}" alt="Slot ${i}">` : `<span>Slot ${i}</span>`;
    el.innerHTML = `<div class="slot-thumb">${th}</div><div class="slot-btns"><button type="button" class="sv">Sla op</button><button type="button" class="ld"${s ? '' : ' disabled'}>Laad</button></div>`;
    el.querySelector('.sv').addEventListener('click', () => saveSlot(i));
    el.querySelector('.ld').addEventListener('click', () => loadSlot(i));
    box.appendChild(el);
  }
}

function loop(now) {
  if (!running) return;
  requestAnimationFrame(loop);
  const padFast = readPads();
  E.setJoy(joyKeys | joyTouch | joyPad);
  if ($('menu').hidden === false) { t0 = now - ticks * E.frameMs; return; }
  const isFast = fast || padFast;
  if (E.selfDriven) {
    E.setFast?.(isFast);
    if (joyKeys | joyTouch | joyPad) lastInput = Date.now();
    if (Date.now() - lastInput < LOCAL_SAVE_MS * 1.5) dirty = true;
    if (now - lastLocal > LOCAL_SAVE_MS) saveLocal();
    if (now - lastCloud > CLOUD_SAVE_MS) { lastCloud = now; saveLocal().then(() => saveCloud()); }
    return;
  }
  const due = Math.floor((now - t0) / E.frameMs);
  if (due - ticks > 4) ticks = due - 1; // na een hapering niet inhalen
  let ran = 0;
  while (ticks < due) {
    ticks++;
    const n = isFast ? SPEEDS[speedIdx] : 1;
    for (let i = 0; i < n; i++) { E.run(); ran++; if (!isFast) pushAudio(1); }
  }
  if (ran) {
    framesRun += ran; stats.frames += ran;
    if (joyKeys | joyTouch | joyPad) lastInput = Date.now();
    if (Date.now() - lastInput < LOCAL_SAVE_MS * 1.5) dirty = true; // stilstaand apparaat bewaart niets en overschrijft dus nooit een ander
    drawFrame();
    if (E.kind === 'gba' && now - lastRwSnap > 500) {
      lastRwSnap = now;
      try {
        const snap = E.saveState();
        if (snap?.length) { rwBuf.push(snap); if (rwBuf.length > 20) rwBuf.shift(); }
      } catch {}
    }
  }
  if (now - lastLocal > LOCAL_SAVE_MS) saveLocal();
  if (now - lastCloud > (E.kind === 'ds' ? CLOUD_SAVE_DS_MS : CLOUD_SAVE_MS)) { lastCloud = now; saveLocal().then(() => saveCloud()); }
  if (hudAan && hudCtrl && now - lastHud > 1200) { lastHud = now; hudCtrl.updateTeam(E, romInfo); }
  if (now - lastGids >= 500) { lastGids = now; gidsVervers(false); }
  if (gidsLijnAan && lastGidsData) tekenGidsLichtlijn(now);
}

async function startGame() {
  startAudio();
  try {
    // Eerst kijken of er ondertussen op een ander apparaat is gespeeld (maximaal 8 seconden; zonder internet meteen door)
    let syncFailed = false;
    if (cloud.on) {
      busy('Nieuwste stand ophalen…');
      await syncDown(AbortSignal.timeout(8000));
      syncFailed = !!cloud.lastErr;
    }
    lastInput = 0;
    local = (await db.get('bundle:' + romInfo.id)) ?? null;
    let fresh = false;
    if (!E) {
      if (romInfo?.kind === 'ds') {
        busy('DS-spel uitpakken…');
        const data = await streamUnpackDs(romInfo.key, !!romInfo.gz, pct => { $('busy-text').textContent = `DS-spel uitpakken… ${pct}%`; });
        busy('DS-spel starten…');
        E = await bootDs(data, local?.sav);
      } else {
        await bootCore(await currentRom(), local?.sav);
      }
      fresh = true;
    }
    if (local && E.kind !== 'snes') await applyBundle(local, fresh);
    document.documentElement.classList.toggle('ds', E.kind === 'ds');
    document.documentElement.classList.toggle('snes', E.kind === 'snes');
    show('game');
    const lcd = $('lcd');
    const ds = E.kind === 'ds', snes = E.kind === 'snes';
    $('lcd').hidden = snes;
    $('snes-lcd').hidden = !snes;
    $('lcd2-box').hidden = $('btn-layout').hidden = $('m-ds-layout').hidden = !ds;
    $('btn-rewind').hidden = $('m-rewind').hidden = ds || snes;
    rwBuf = []; lastRwSnap = 0; setHoldB(false);
    applyFilter();
    if (!snes) {
      lcd.width = E.W; lcd.height = ds ? 192 : E.H;
      ctx2d = lcd.getContext('2d');
      imageData = ctx2d.createImageData(E.W, lcd.height);
      if (ds) { ctx2b = $('lcd2').getContext('2d'); imageData2 = ctx2b.createImageData(256, 192); }
      else lcd.style.width = lcd.style.height = '';
    }
    layoutDs();
    applySkin();
    applyHud();
    gidsOpenState = false;
    lastGidsSig = '';
    lastGids = 0;
    gidsVervers(true);
    layoutDs();
    lookZet();
    tekenGidsLichtlijn(performance.now());
    await loadAndApplyCheats();
    if (!snes) {
      E.run(); // eerste beeld meteen tonen, ook als het spel gepauzeerd start
      drawFrame();
    }
    hudCtrl?.updateTeam(E, romInfo);
    running = true; dirty = false;
    window.TrofeeAlbum?.checkGameplay({ kind: E.kind, badges: 0, teamCount: 0, cloudOn: cloud.on });
    t0 = performance.now(); ticks = 0; stats.frames = 0; stats.start = t0; lastLocal = lastCloud = t0;
    window.AudioFix?.markClock();
    requestAnimationFrame(loop);
    if (syncFailed && (!local || !savHasData(local.sav))) toast('Let op: online save kon niet worden opgehaald');
    else if (local) toast(`Verder vanaf ${clock(local.savedAt)}`);
    return true;
  } catch (e) {
    running = false; E = null; M = null; imageData = null; imageData2 = null; ctx2d = null; ctx2b = null;
    mooi?.stop(); mooi = null; dsMooi?.stop(); dsMooi = null;
    window.AudioFix?.stop();
    toast('Spel starten lukt niet: ' + (e?.message || e));
    show('home'); renderHome();
    return false;
  }
}

/* ---------- luxe Pokémon-behuizing (iPhone) ---------- */
let skinAan = true;
const SKINS = {
  IPKE: ['heartgold', 'HEARTGOLD EDITION'], IPGE: ['heartgold', 'SOULSILVER EDITION'],
  CPUE: ['platinum', 'PLATINUM EDITION'], BPRE: ['firered', 'FIRERED EDITION'],
  BPEE: ['emerald', 'EMERALD EDITION'], IREO: ['platinum', 'BLACK 2 EDITION'], IRAJ: ['platinum', 'WHITE EDITION'],
  HTRK: ['emerald', 'EMERALD · TARIK EDITION'],
  HTFR: ['firered', 'FIRERED · TARIK EDITION'],
  HTHG: ['heartgold', 'HEARTGOLD · TARIK EDITION'],
  HTB2: ['platinum', 'BLACK 2 · TARIK EDITION'],
};
function applySkin() {
  const [sk, label] = SKINS[romInfo?.id] || ['platinum', 'POKÉMON EDITION'];
  document.documentElement.classList.toggle('skin', skinAan);
  document.documentElement.dataset.skin = sk;
  const b = $('skin-brand'); if (b) b.textContent = label;
  const btn = $('m-skin'); if (btn) { btn.hidden = !isTouch; btn.textContent = 'Behuizing: ' + (skinAan ? 'luxe' : 'simpel'); }
}

/* ---------- zijpaneel: Live Team & Gevechtshulp ---------- */
let hudAan = true, hudCtrl = null, lastHud = 0;
function applyHud() {
  const el = $('hud');
  if (el) el.hidden = !hudAan;
  const btn = $('m-hud'); if (btn) btn.textContent = 'Hulp naast scherm: ' + (hudAan ? 'aan' : 'uit');
  layoutDs();
}

/* ---------- Variant 3: Slimme Mix (Missie-Gids & Auto-Tracker) ---------- */
let gidsOpenState = false, gidsBalkAan = true, gidsLijnAan = false, lastGids = 0, lastGidsSig = '', lastGidsData = null;
try { gidsBalkAan = localStorage.getItem('gba-gids-balk-aan') !== '0'; } catch {}
try { gidsLijnAan = localStorage.getItem('gba-gids-lijn-aan') === '1'; } catch {}

const gidsEsc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const gidsCode = () => gameCode(romInfo?.id);
function gidsBeschikbaar() {
  const code = gidsCode();
  if (!code || !window.Gids || typeof window.Gids.heeftGids !== 'function') return false;
  try { return !!window.Gids.heeftGids(code); } catch { return false; }
}
function clearGidsLichtlijn(inGevecht = false) {
  const c = $('gids-lijn');
  if (!c) return;
  if (c.width > 0 && c.height > 0) c.getContext('2d')?.clearRect(0, 0, c.width, c.height);
  c.classList.toggle('verborgen-gevecht', !!inGevecht);
  c.hidden = true;
}
function positieLichtlijn() {
  const c = $('gids-lijn'), wrap = $('screen-wrap');
  if (!c || !wrap) return false;
  const isDS = E?.kind === 'ds' || document.documentElement.classList.contains('ds');
  let target = null;
  if (isDS) {
    // Bij DS hoort de lichtlijn over het overworld-bovenscherm; niet over het touch-menu op enkel-onder.
    if (wrap.classList.contains('ds-only-bot')) return false;
    const gl = wrap.querySelector('.lcd-box .ds-gl');
    const lcd = $('lcd');
    target = (gl && !gl.hidden && gl.getBoundingClientRect().width > 0) ? gl : lcd;
  } else {
    const mooiCanvas = wrap.querySelector('#mooi:not([hidden]) canvas');
    const lcd = $('lcd');
    target = (mooiCanvas && mooiCanvas.getBoundingClientRect().width > 0) ? mooiCanvas : lcd;
  }
  if (!target) return false;
  const tr = target.getBoundingClientRect();
  const wr = wrap.getBoundingClientRect();
  if (tr.width < 10 || tr.height < 10 || wr.width < 10 || wr.height < 10) return false;
  const left = Math.round(tr.left - wr.left);
  const top = Math.round(tr.top - wr.top);
  const wCss = Math.round(tr.width);
  const hCss = Math.round(tr.height);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const wPx = Math.max(1, Math.round(wCss * dpr));
  const hPx = Math.max(1, Math.round(hCss * dpr));
  if (c.style.left !== `${left}px`) c.style.left = `${left}px`;
  if (c.style.top !== `${top}px`) c.style.top = `${top}px`;
  if (c.style.width !== `${wCss}px`) c.style.width = `${wCss}px`;
  if (c.style.height !== `${hCss}px`) c.style.height = `${hCss}px`;
  if (c.width !== wPx) c.width = wPx;
  if (c.height !== hPx) c.height = hPx;
  return true;
}
function isBlankOrIntroScreen() {
  try {
    const lcd = $('lcd');
    if (!lcd || lcd.width < 16 || lcd.height < 16) return true;
    const ctx = lcd.getContext('2d', { willReadFrequently: true });
    if (!ctx) return false;
    const w = lcd.width, h = lcd.height;
    let dark = 0, bright = 0, total = 0;
    for (let gy = 1; gy <= 4; gy++) {
      for (let gx = 1; gx <= 4; gx++) {
        const px = ctx.getImageData(Math.floor((w * gx) / 5), Math.floor((h * gy) / 5), 1, 1).data;
        total++;
        if (px[0] < 16 && px[1] < 16 && px[2] < 16) dark++;
        else if (px[0] > 240 && px[1] > 240 && px[2] > 240) bright++;
      }
    }
    return (dark / total) >= 0.85 || (bright / total) >= 0.85;
  } catch { return false; }
}
function tekenGidsLichtlijn(now = performance.now()) {
  const c = $('gids-lijn');
  if (!c) return false;
  if (!gidsLijnAan || !gidsBeschikbaar() || !lastGidsData || !lastGidsData.actief) {
    clearGidsLichtlijn(false);
    return false;
  }
  if (lastGidsData.inGevecht || isBlankOrIntroScreen()) {
    clearGidsLichtlijn(true);
    return false;
  }
  if (!positieLichtlijn()) {
    clearGidsLichtlijn(false);
    return false;
  }
  c.hidden = false;
  c.classList.remove('verborgen-gevecht');
  if (typeof window.Gids?.tekenLichtlijn === 'function') {
    return !!window.Gids.tekenLichtlijn(c, lastGidsData, now, { aan: gidsLijnAan });
  }
  return false;
}
function gidsReset() {
  gidsOpenState = false; lastGidsSig = ''; lastGidsData = null; lastGids = 0;
  clearGidsLichtlijn(false);
  const g = $('game'), balk = $('gids-balk'), pan = $('gids-paneel'), btn = $('btn-gids');
  if (g) { g.classList.remove('gids-balk-aan', 'gids-open'); }
  if (balk) { balk.hidden = true; balk.classList.remove('verborgen-gevecht'); balk.removeAttribute?.('aria-hidden'); }
  if (pan) pan.hidden = true;
  if (btn) { btn.hidden = true; btn.classList.remove('on'); }
}
function gidsZetHandmatig(code, missieId, gedaan) {
  if (!window.Gids || typeof window.Gids.zetHandmatig !== 'function') return;
  try { window.Gids.zetHandmatig(code, missieId, !!gedaan); } catch {}
  gidsVervers(true);
}
function gidsVervers(force = false) {
  if (!gidsBeschikbaar() || typeof window.Gids?.leesVoortgang !== 'function') {
    if (lastGidsSig !== 'uit') { gidsReset(); lastGidsSig = 'uit'; }
    return null;
  }
  const code = gidsCode();
  let v = null;
  try {
    v = window.Gids.leesVoortgang({
      code,
      isDS: E?.kind === 'ds' || romInfo?.kind === 'ds',
      emu: E,
      teamData: null,
    });
  } catch { return null; }
  if (!v) return null;

  const isDesk = matchMedia('(min-width: 900px)').matches;
  const sig = JSON.stringify([
    code, v.percentage, v.badges, v.maxBadges, !!v.inGevecht,
    v.kaart?.naam || '', v.actief?.id || '', v.actief?.kortHint || '', v.actief?.uitleg || '',
    v.actief?.pijl?.teken || '', v.actief?.pijl?.stappen ?? '', v.actief?.pijl?.label || '',
    (v.daarna || []).map(x => `${x.id}:${x.status}`).join(','),
    (v.klaar || []).map(x => `${x.id}:${x.label}`).join(','),
    gidsOpenState ? 1 : 0, gidsBalkAan ? 1 : 0, gidsLijnAan ? 1 : 0, isDesk ? 1 : 0,
  ]);
  lastGidsData = v;
  if (!force && sig === lastGidsSig) {
    tekenGidsLichtlijn(performance.now());
    return v;
  }
  lastGidsSig = sig;

  const g = $('game'), balk = $('gids-balk'), pan = $('gids-paneel'), btn = $('btn-gids');
  if (g) {
    g.classList.toggle('gids-balk-aan', gidsBalkAan);
    g.classList.toggle('gids-open', gidsOpenState);
  }
  if (btn) {
    btn.hidden = false;
    btn.classList.toggle('on', gidsOpenState);
    btn.setAttribute('aria-pressed', String(gidsOpenState));
  }
  if (balk) {
    balk.hidden = !gidsBalkAan;
    const inBat = !!v.inGevecht;
    balk.classList.toggle('verborgen-gevecht', inBat);
    if (inBat) balk.setAttribute('aria-hidden', 'true');
    else balk.removeAttribute?.('aria-hidden');

    const pijlEl = $('gids-pijl'), hintEl = $('gids-hint'), stapEl = $('gids-stappen'), ctaEl = $('gids-balk-cta');
    if (pijlEl) pijlEl.textContent = v.actief?.pijl?.teken || (v.actief ? '→' : '✓');
    if (hintEl) hintEl.textContent = v.actief?.kortHint || v.actief?.titel || 'Alle doelen behaald';
    if (stapEl) {
      const st = v.actief?.pijl?.stappen;
      if (typeof st === 'number' && st > 0) { stapEl.textContent = `${st} st.`; stapEl.hidden = false; }
      else { stapEl.hidden = true; }
    }
    if (ctaEl) ctaEl.textContent = isDesk ? 'Toets T' : 'Gids';
  }
  if (pan) {
    pan.hidden = !gidsOpenState;
    if (gidsOpenState || force) {
      const pct = Math.max(0, Math.min(100, Math.round(Number(v.percentage) || 0)));
      const metaEl = $('gids-spel-meta');
      if (metaEl) metaEl.textContent = [v.spelNaam, v.trainerNaam].filter(Boolean).join(' · ');
      const pctEl = $('gids-pct');
      if (pctEl) pctEl.textContent = `${pct}% compleet`;
      const locSub = v.kaart?.naam || v.actief?.locatie || '';
      const badEl = $('gids-badges');
      if (badEl) badEl.textContent = `${v.badges ?? 0}/${v.maxBadges ?? 8} Badges${locSub ? ' · ' + locSub : ''}`;
      const fillEl = $('gids-bar-fill');
      if (fillEl) fillEl.style.width = `${pct}%`;

      const actiefBox = $('gids-actief');
      if (actiefBox) {
        if (v.actief) {
          const a = v.actief;
          const p = a.pijl;
          const pijlInfo = p && (p.label || (typeof p.stappen === 'number' && p.stappen > 0))
            ? `<div class="gids-actief-pijl"><span class="gids-pijl-badge">${gidsEsc(p.teken || '→')}</span><span>${gidsEsc(p.label || '')}${typeof p.stappen === 'number' && p.stappen > 0 ? (p.label ? ' · ' : '') + p.stappen + ' stappen' : ''}</span></div>`
            : '';
          const handBtn = a.automatisch === false
            ? `<button type="button" class="gids-actief-check" data-gids-check="${gidsEsc(a.id)}">✓ Afvinken</button>`
            : '';
          actiefBox.innerHTML = `<div class="gids-actief-card">
            <div class="gids-actief-head">
              <span class="gids-now-tag"><span class="gids-now-dot"></span>Nu bezig</span>
              <span class="gids-step-loc">${gidsEsc(a.locatie || v.kaart?.naam || '')}</span>
            </div>
            <p class="gids-actief-titel">${gidsEsc(a.titel || '')}</p>
            <p class="gids-actief-body">${gidsEsc(a.uitleg || a.kortHint || '')}</p>
            ${pijlInfo}${handBtn}
          </div>`;
          const chk = actiefBox.querySelector('[data-gids-check]');
          if (chk) chk.addEventListener('click', () => gidsZetHandmatig(code, a.id, true));
        } else {
          actiefBox.innerHTML = '<div class="gids-klaar-alles">✓ Alle doelen in deze gids zijn behaald</div>';
        }
      }

      const daarnaSec = $('gids-daarna-sec'), daarnaBox = $('gids-daarna');
      const daarnaList = (v.daarna || []).slice(0, 3);
      if (daarnaSec && daarnaBox) {
        daarnaSec.hidden = !daarnaList.length;
        daarnaBox.innerHTML = '';
        daarnaList.forEach((m, idx) => {
          const hand = m.automatisch === false;
          const el = document.createElement(hand ? 'button' : 'div');
          if (hand) el.type = 'button';
          el.className = 'gids-next-item' + (hand ? ' klikbaar' : '');
          const sub = m.kortHint && m.kortHint !== m.titel ? ` — ${m.kortHint}` : '';
          el.innerHTML = `<span class="gids-next-num">${idx + 1}</span><p class="gids-next-text"><strong>${gidsEsc(m.titel || '')}</strong>${gidsEsc(sub)}</p>${hand ? '<span class="gids-next-chk" aria-hidden="true">✓</span>' : ''}`;
          if (hand) el.addEventListener('click', () => gidsZetHandmatig(code, m.id, true));
          daarnaBox.appendChild(el);
        });
      }

      const klaarSec = $('gids-klaar-sec'), klaarBox = $('gids-klaar');
      const klaarList = v.klaar || [];
      if (klaarSec && klaarBox) {
        klaarSec.hidden = !klaarList.length;
        klaarBox.innerHTML = '';
        const manualById = new Map((v.missies || []).filter(m => m.automatisch === false).map(m => [m.id, m]));
        for (const k of klaarList) {
          const isMan = manualById.has(k.id);
          const chip = document.createElement(isMan ? 'button' : 'span');
          if (isMan) { chip.type = 'button'; chip.title = 'Tik om weer open te zetten'; }
          chip.className = 'gids-done-chip' + (isMan ? ' klikbaar' : '');
          chip.textContent = `✓ ${k.label}`;
          if (isMan) chip.addEventListener('click', () => gidsZetHandmatig(code, k.id, false));
          klaarBox.appendChild(chip);
        }
      }

      const togBtn = $('gids-balk-toggle'), togSt = $('gids-balk-state');
      if (togBtn) togBtn.setAttribute('aria-pressed', String(gidsBalkAan));
      if (togSt) togSt.textContent = gidsBalkAan ? 'Aan' : 'Uit';

      const lijnBtn = $('gids-lijn-toggle'), lijnSt = $('gids-lijn-state');
      if (lijnBtn) lijnBtn.setAttribute('aria-pressed', String(gidsLijnAan));
      if (lijnSt) lijnSt.textContent = gidsLijnAan ? 'Aan' : 'Uit';
    }
  }
  tekenGidsLichtlijn(performance.now());
  return v;
}
function gidsOpen() {
  if (!gidsBeschikbaar()) return false;
  gidsOpenState = true;
  gidsVervers(true);
  layoutDs();
  tekenGidsLichtlijn(performance.now());
  return true;
}
function gidsSluit() {
  gidsOpenState = false;
  gidsVervers(true);
  layoutDs();
  tekenGidsLichtlijn(performance.now());
  return true;
}
function gidsToggle() {
  return gidsOpenState ? gidsSluit() : gidsOpen();
}
function gidsToggleBalk() {
  gidsBalkAan = !gidsBalkAan;
  try { localStorage.setItem('gba-gids-balk-aan', gidsBalkAan ? '1' : '0'); } catch {}
  gidsVervers(true);
  layoutDs();
  tekenGidsLichtlijn(performance.now());
}
function gidsToggleLijn() {
  gidsLijnAan = !gidsLijnAan;
  try { localStorage.setItem('gba-gids-lijn-aan', gidsLijnAan ? '1' : '0'); } catch {}
  gidsVervers(true);
  tekenGidsLichtlijn(performance.now());
}
window.__gidsUI = {
  ververs: () => gidsVervers(true),
  open: gidsOpen,
  sluit: gidsSluit,
  toggle: gidsToggle,
  toggleLijn: gidsToggleLijn,
  tekenLichtlijn: () => tekenGidsLichtlijn(performance.now()),
  staat: () => ({ beschikbaar: gidsBeschikbaar(), open: gidsOpenState, balkAan: gidsBalkAan, lijnAan: gidsLijnAan, code: gidsCode(), voortgang: lastGidsData }),
};

/* ---------- cheats-menu (GBA en DS · voor ALLE spellen, voor én tijdens spelen) ---------- */
let cheatState = { enabled: {}, custom: [] };
function allCheatsForGame() {
  const presets = window.Extra?.getCheats?.(romInfo?.id) || window.Extra?.CHEAT_PRESETS?.[romInfo?.id] || [];
  return [...presets, ...(cheatState.custom || [])];
}
function activeCheatCount() {
  return allCheatsForGame().filter(c => cheatState.enabled?.[c.id]).length;
}
// NumberFlow-stijl rollende cijfers (0 dependencies, vaste Apple-curve)
function setRollNum(el, num, suffix = '') {
  if (!el) return;
  const s = String(Math.max(0, Math.round(Number(num) || 0)));
  const prev = el.dataset.nfVal;
  if (prev === s && el.dataset.nfSuf === suffix) return;
  const first = prev === undefined;
  el.dataset.nfVal = s;
  el.dataset.nfSuf = suffix;
  let wrap = el.querySelector('.nf');
  if (!wrap || wrap.children.length !== s.length) {
    el.innerHTML = `<span class="nf">${[...s].map(() => `<span class="nf-col">${'0123456789'.split('').map(d => `<span>${d}</span>`).join('')}</span>`).join('')}</span>${suffix ? `<span class="nf-suf">${suffix}</span>` : ''}`;
    wrap = el.querySelector('.nf');
  } else {
    const suf = el.querySelector('.nf-suf');
    if (suf) suf.textContent = suffix;
  }
  [...wrap.children].forEach((col, i) => {
    const d = Number(s[i]) || 0;
    if (first) col.style.transition = 'none';
    col.style.transform = `translateY(-${d * 1.25}em)`;
    if (first) { void col.offsetHeight; col.style.transition = ''; }
  });
}
function updateCheatBadges() {
  const n = activeCheatCount();
  const hc = $('hero-cheat-cnt');
  if (hc) { if (n) setRollNum(hc, n, ' actief'); else { hc.textContent = ''; delete hc.dataset.nfVal; } }
  setRollNum($('nav-cheat-count'), n);
  setRollNum($('dc-count'), n, ' actief');
  const dt = $('dc-title'); if (dt) dt.textContent = 'Cheats · ' + (romInfo?.name?.split(':')[0] || 'Spel');
}
async function loadAndApplyCheats() {
  if (!romInfo) return;
  cheatState = (await db.get('cheats:' + romInfo.id)) || { enabled: {}, custom: [] };
  applyCheatsNow();
  updateCheatBadges();
  renderDockCheats();
}
function applyCheatsNow() {
  if (!E?.applyCheats) return;
  const active = allCheatsForGame().filter(c => cheatState.enabled?.[c.id]);
  E.applyCheats(active);
}
async function toggleCheatById(id) {
  if (!romInfo) return;
  cheatState.enabled[id] = !cheatState.enabled?.[id];
  await db.set('cheats:' + romInfo.id, cheatState);
  applyCheatsNow();
  updateCheatBadges();
  renderDockCheats();
  if (!$('cheats').hidden) renderCheats();
}
function renderDockCheats() {
  const box = $('dc-list'); if (!box) return;
  box.innerHTML = '';
  const list = allCheatsForGame().slice(0, 5);
  if (!list.length) {
    box.innerHTML = '<div class="muted small">Nog geen vaste cheats voor dit spel.</div>';
    return;
  }
  for (const ch of list) {
    const on = !!cheatState.enabled?.[ch.id];
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ch-row' + (on ? ' on' : '');
    b.innerHTML = `<span><strong>${ch.label}</strong>${ch.desc ? `<span class="ch-d">${ch.desc}</span>` : ''}</span><span class="ch-sw" aria-hidden="true"></span>`;
    b.addEventListener('click', () => toggleCheatById(ch.id));
    box.appendChild(b);
  }
}
function renderCheats() {
  $('ch-title').textContent = 'Cheats · ' + (romInfo?.name || 'Spel');
  const box = $('cheat-list'); box.innerHTML = '';
  const list = allCheatsForGame();
  if (!list.length) { box.innerHTML = '<p class="muted small">Nog geen standaard cheats voor dit spel. Plak hieronder een eigen code.</p>'; return; }
  let lastCat = '';
  for (const ch of list) {
    const cat = ch.cat || 'Eigen codes';
    if (cat !== lastCat) {
      lastCat = cat;
      const h = document.createElement('div');
      h.className = 'ch-cat'; h.textContent = cat;
      box.appendChild(h);
    }
    const on = !!cheatState.enabled?.[ch.id];
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'ch-row' + (on ? ' on' : '');
    b.innerHTML = `<span><strong>${ch.label}</strong>${ch.desc ? `<span class="ch-d">${ch.desc}</span>` : ''}</span><span class="ch-sw" aria-hidden="true"></span>`;
    b.addEventListener('click', () => toggleCheatById(ch.id));
    box.appendChild(b);
  }
}
function openCheatsDrawer() {
  renderCheats();
  $('cheats').hidden = false;
}

/* ---------- Snelheid: WASM-motoren stil voorverwarmen in achtergrond ---------- */
const wasmWarmed = new Set();
function prewarmEngine(kind) {
  const url = kind === 'ds' ? 'noods-core.wasm' : 'gba-core.wasm';
  if (wasmWarmed.has(url)) return;
  wasmWarmed.add(url);
  if (kind === 'ds' && !window.NoodsCore) loadScript('noods-core.js').catch(() => {});
  fetch(url).then(r => (r.ok && WebAssembly.compileStreaming ? WebAssembly.compileStreaming(r).catch(() => {}) : r.arrayBuffer())).catch(() => {});
}

/* ---------- moderne look (look.js): GBA (FireRed, Emerald) en DS (HD-2D + 2x HD 3D) ---------- */
let mooi = null, dsMooi = null, lookAan = true, lookLicht = 'klok';
const LICHT = [['klok', 'vanzelf'], ['dag', 'dag'], ['avond', 'avond'], ['nacht', 'nacht']];
const lookKan = () => (E?.kind === 'gba' && !!window.ModerneLook?.kan(romInfo?.id)) || (E?.kind === 'ds' && !!window.DsLook);
function lookKnoppen() {
  $('m-look').hidden = !lookKan(); $('m-licht').hidden = E?.kind !== 'gba' || !lookKan() || !lookAan;
  $('m-look').textContent = 'Beeld: ' + (lookAan ? 'modern' : 'klassiek');
  $('m-licht').textContent = 'Licht: ' + LICHT.find(x => x[0] === lookLicht)[1];
}
function lookZet() {
  if (E?.kind === 'ds') {
    mooi?.stop(); mooi = null;
    const aan = !!(lookKan() && lookAan);
    E.setHiRes?.(aan ? 1 : 0);
    if (aan) { dsMooi ??= DsLook($('lcd'), $('lcd2')); layoutDs(); } else { dsMooi?.stop(); dsMooi = null; }
  } else {
    dsMooi?.stop(); dsMooi = null;
    if (lookKan() && lookAan) { mooi ??= ModerneLook($('lcd')); mooi.licht = lookLicht; } else { mooi?.stop(); mooi = null; }
  }
  lookKnoppen();
}

let imageData2 = null, ctx2b = null;
function drawFrame() {
  const fb = E.fb();
  if (mooi?.teken(E.m, E.rom, new Uint32Array(fb.buffer, fb.byteOffset, 240 * 160))) return;
  if (E.kind !== 'ds') { imageData.data.set(fb); ctx2d.putImageData(imageData, 0, 0); return; }
  if (dsMooi) {
    if (dsMooi.teken(fb, E.fbW(), E.fbH())) return;
    E.setHiRes?.(0); dsMooi = null;
  }
  const half = 256 * 192 * 4;
  if (fb.length !== half * 2) return;
  imageData.data.set(fb.subarray(0, half)); ctx2d.putImageData(imageData, 0, 0);
  imageData2.data.set(fb.subarray(half, half * 2)); ctx2b.putImageData(imageData2, 0, 0);
}

/* ---------- DS: 1 groot scherm (standaard op iPhone & Mac) of 2 schermen onder elkaar (stapel) ---------- */
const LAYOUTS = [
  ['enkel-boven', '1 groot scherm · Boven', '⇄ Scherm'],
  ['enkel-onder', '1 groot scherm · Onder', '⇄ Scherm'],
  ['stapel', '2 schermen · Onder elkaar', '⇄ Scherm'],
];
let layoutIdx = 0;
// Rekent de grootte van één groot scherm of 2 schermen onder elkaar (stapel) uit.
function dsSizes(W, H, mode) {
  const gap = 8, R = 4 / 3;
  if (mode === 'enkel-boven') {
    const w = Math.max(120, Math.min(W, H * R));
    return { row: false, top: w, bottom: 0, only: 'top' };
  }
  if (mode === 'enkel-onder') {
    const w = Math.max(120, Math.min(W, H * R));
    return { row: false, top: 0, bottom: w, only: 'bot' };
  }
  // stapel: 2 schermen onder elkaar (voor lastige baasgevechten)
  const w = Math.max(100, Math.min(W, ((H - gap) / 2) * R));
  return { row: false, top: w, bottom: w, only: null };
}
function layoutDs() {
  if (($('game').hidden) || (E?.kind !== 'ds' && !document.documentElement.classList.contains('ds'))) return;
  const w = $('screen-wrap'), c = getComputedStyle(w);
  const W = Math.max(120, w.clientWidth - parseFloat(c.paddingLeft) - parseFloat(c.paddingRight));
  const H = Math.max(120, w.clientHeight - parseFloat(c.paddingTop) - parseFloat(c.paddingBottom));
  const mode = LAYOUTS[layoutIdx][0];
  const s = dsSizes(W, H, mode);
  w.classList.toggle('row', s.row);
  w.classList.toggle('ds-only-top', s.only === 'top');
  w.classList.toggle('ds-only-bot', s.only === 'bot');
  const btn = $('btn-layout'), lbl = $('layout-lbl'), mBtn = $('m-ds-layout');
  if (btn) btn.dataset.mode = mode;
  if (lbl) lbl.textContent = LAYOUTS[layoutIdx][2];
  if (mBtn) {
    mBtn.textContent = mode === 'stapel'
      ? 'DS-scherm: 2 onder elkaar'
      : mode === 'enkel-onder'
        ? 'DS-scherm: 1 groot (onder)'
        : 'DS-scherm: 1 groot (boven)';
  }
  if (s.only === 'top') E?.touch?.(0, 0, false);
  if (s.top > 0) {
    $('lcd').style.width = Math.floor(s.top) + 'px';
    $('lcd').style.height = Math.floor(s.top * 0.75) + 'px';
    dsMooi?.maat(Math.floor(s.top) + 'px', Math.floor(s.top * 0.75) + 'px');
  }
  if (s.bottom > 0) {
    $('lcd2-box').style.width = Math.floor(s.bottom) + 'px';
    $('lcd2-box').style.height = Math.floor(s.bottom * 0.75) + 'px';
  }
  tekenGidsLichtlijn(performance.now());
}
async function setDsLayout(idx, announce = true) {
  layoutIdx = ((idx % LAYOUTS.length) + LAYOUTS.length) % LAYOUTS.length;
  layoutDs();
  if (announce) toast('Scherm: ' + LAYOUTS[layoutIdx][1]);
  await db.set('layout_v24', layoutIdx);
}
async function nextLayout() {
  // 1 tik / Tab: enkel-boven <-> enkel-onder; vanuit stapel direct terug naar enkel-boven
  const mode = LAYOUTS[layoutIdx][0];
  const next = mode === 'enkel-boven' ? 1 : 0;
  return setDsLayout(next, true);
}
async function toggleDsStapel() {
  const mode = LAYOUTS[layoutIdx][0];
  const next = mode === 'stapel' ? 0 : 2;
  return setDsLayout(next, true);
}
addEventListener('resize', () => { layoutDs(); if (running) { gidsVervers(false); tekenGidsLichtlijn(performance.now()); } });
addEventListener('orientationchange', () => setTimeout(() => { layoutDs(); tekenGidsLichtlijn(performance.now()); }, 250));
addEventListener('keydown', e => { if (running && E?.kind === 'ds' && e.code === 'Tab') { e.preventDefault(); nextLayout(); } });

// DS-aanraakscherm: exacte 0..255 × 0..191 mapping over het hele (vergrote) onderscherm
function mapDsTouch(clientX, clientY, rect) {
  if (!rect || rect.width <= 0 || rect.height <= 0) return null;
  const x = Math.max(0, Math.min(255, Math.floor(((clientX - rect.left) / rect.width) * 256)));
  const y = Math.max(0, Math.min(191, Math.floor(((clientY - rect.top) / rect.height) * 192)));
  return { x, y };
}
{
  const lcd = $('lcd2');
  let down = false;
  const send = (e, on) => {
    if (E?.kind !== 'ds') return;
    const pt = mapDsTouch(e.clientX, e.clientY, lcd.getBoundingClientRect());
    if (!pt) return;
    E.touch(pt.x, pt.y, on);
  };
  lcd.addEventListener('pointerdown', e => { ensureTouchAudio(); e.preventDefault(); down = true; lcd.setPointerCapture?.(e.pointerId); send(e, true); });
  lcd.addEventListener('pointermove', e => { if (down) send(e, true); });
  for (const ev of ['pointerup', 'pointercancel']) lcd.addEventListener(ev, e => { if (down) { down = false; send(e, false); } });
}

async function stopGame() {
  window.AudioFix?.stop();
  await saveLocal();
  running = false;
  gidsReset();
  await E?.stop?.();
  document.documentElement.classList.remove('ds', 'snes');
  E = null; M = null; imageData = null; imageData2 = null; ctx2d = null; ctx2b = null;
  mooi?.stop(); mooi = null; dsMooi?.stop(); dsMooi = null;
  saveCloud();
  await showHome();
}

function toggleMenu() {
  if (!running) return;
  const m = $('menu');
  m.hidden = !m.hidden;
  E?.pause?.(!m.hidden);
  if (!m.hidden) {
    window.AudioFix?.pause(true, false);
    $('m-status').textContent = cloud.on ? $('cloud').textContent : 'Alleen op dit apparaat opgeslagen';
    renderSlots();
    saveLocal().then(() => saveCloud());
  } else {
    startAudio(false);
  }
}

// Wegklikken of app wisselen: pauzeren en meteen opslaan.
// Zo kan een openstaand venster nooit de voortgang van je andere apparaat overschrijven.
let away = false;
async function goAway() {
  if (away || !romInfo) return;
  away = true;
  joyKeys = joyTouch = 0;
  window.AudioFix?.pause(true);
  if (running) {
    if ($('menu').hidden) toggleMenu(); // pauze
    await saveLocal();
    await saveCloud();
  }
}
// Terugkomen: eerst kijken of een ander apparaat verder is.
async function comeBack() {
  if (!away || !romInfo) return;
  away = false;
  if (running && $('menu').hidden) window.AudioFix?.recoverFromForeground();
  if (!cloud.on) return;
  try {
    const remote = await cloud.pull(romInfo.id);
    if (remote && remote.savedAt > (local?.savedAt ?? 0) && (savHasData(remote.sav) || !savHasData(local?.sav))) await adoptRemote(remote);
  } catch {}
  if (!$('home').hidden) renderHome();
  if (running) $('m-status').textContent = 'Gepauzeerd. Druk op Doorspelen.';
}
document.addEventListener('visibilitychange', () => (document.hidden ? goAway() : comeBack()));
addEventListener('blur', goAway);
addEventListener('focus', comeBack);
addEventListener('pagehide', () => { if (running) { saveLocal(); saveCloud(); } });

/* ---------- Collector's Foil (3D kanteling + holo-glans op startscherm) ---------- */
const FOIL_THEMES = {
  HTRK: { accent: '#10b981', accent2: '#34d399' },
  HTFR: { accent: '#f97316', accent2: '#fb923c' },
  HTHG: { accent: '#eab308', accent2: '#fde047' },
  HTB2: { accent: '#38bdf8', accent2: '#818cf8' },
};
const FOIL_FALLBACK = { accent: '#d4af37', accent2: '#f3e2a8' };
const foilThemeFor = id => FOIL_THEMES[gameCode(id)] || FOIL_FALLBACK;

function ensureFoilLayers(el) {
  if (!el || el.querySelector('.foil-holo')) return;
  const frag = document.createDocumentFragment();
  for (const cls of ['foil-holo', 'foil-glare', 'foil-rim']) {
    const d = document.createElement('div');
    d.className = cls;
    d.setAttribute('aria-hidden', 'true');
    frag.appendChild(d);
  }
  el.appendChild(frag);
}

const foilFX = (() => {
  const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
  const FOIL_PROPS = ['--mx', '--my', '--angle', '--rim-angle', '--holo-opacity', '--glare-opacity', '--foil-rx', '--foil-ry', '--foil-scale'];
  const REST = {
    mx: 28,
    my: 30,
    angle: 115 + (28 - 50) * 0.55 - (30 - 50) * 0.25,
    rimAngle: Math.atan2(30 - 50, 28 - 50) * 180 / Math.PI + 135,
    holo: 0.14,
    glare: 0.34,
    rx: 0,
    ry: 0,
    scale: 1,
  };

  const items = new Map();
  let rafId = 0;

  const rmQuery = window.matchMedia?.('(prefers-reduced-motion: reduce)') || null;
  let reduced = !!rmQuery?.matches;

  function cancelRaf() {
    if (rafId) { cancelAnimationFrame(rafId); rafId = 0; }
  }

  function resetElement(el) {
    if (!el || !el.style || typeof el.style.removeProperty !== 'function') return;
    for (const p of FOIL_PROPS) el.style.removeProperty(p);
  }

  function applyProps(el, s) {
    const st = el.style;
    st.setProperty('--mx', s.mx.toFixed(2));
    st.setProperty('--my', s.my.toFixed(2));
    st.setProperty('--angle', s.angle.toFixed(2) + 'deg');
    st.setProperty('--rim-angle', s.rimAngle.toFixed(2) + 'deg');
    st.setProperty('--holo-opacity', s.holo.toFixed(3));
    st.setProperty('--glare-opacity', s.glare.toFixed(3));
    st.setProperty('--foil-rx', s.rx.toFixed(2) + 'deg');
    st.setProperty('--foil-ry', s.ry.toFixed(2) + 'deg');
    st.setProperty('--foil-scale', s.scale.toFixed(4));
  }

  function angleDiff(a, b) {
    return ((b - a + 540) % 360) - 180;
  }

  function onRmChange(e) {
    reduced = !!e.matches;
    if (reduced) {
      cancelRaf();
      for (const st of items.values()) {
        st.active = false;
        st.moving = false;
        Object.assign(st.cur, REST);
        Object.assign(st.tgt, REST);
        resetElement(st.el);
      }
    }
  }
  if (rmQuery) {
    if (rmQuery.addEventListener) rmQuery.addEventListener('change', onRmChange);
    else if (rmQuery.addListener) rmQuery.addListener(onRmChange);
  }

  function tick() {
    rafId = 0;
    if (reduced || !items.size) return;
    let anyMoving = false;
    for (const st of items.values()) {
      if (!st.moving) continue;
      const k = st.active ? 0.18 : 0.10;
      const c = st.cur, t = st.tgt;
      c.mx += (t.mx - c.mx) * k;
      c.my += (t.my - c.my) * k;
      c.angle += (t.angle - c.angle) * k;
      c.rimAngle += angleDiff(c.rimAngle, t.rimAngle) * k;
      c.holo += (t.holo - c.holo) * k;
      c.glare += (t.glare - c.glare) * k;
      c.rx += (t.rx - c.rx) * k;
      c.ry += (t.ry - c.ry) * k;
      c.scale += (t.scale - c.scale) * k;

      const settled =
        Math.abs(c.mx - t.mx) < 0.05 &&
        Math.abs(c.my - t.my) < 0.05 &&
        Math.abs(c.angle - t.angle) < 0.05 &&
        Math.abs(angleDiff(c.rimAngle, t.rimAngle)) < 0.1 &&
        Math.abs(c.holo - t.holo) < 0.002 &&
        Math.abs(c.glare - t.glare) < 0.002 &&
        Math.abs(c.rx - t.rx) < 0.02 &&
        Math.abs(c.ry - t.ry) < 0.02 &&
        Math.abs(c.scale - t.scale) < 0.0005;

      if (settled) {
        Object.assign(c, t);
        st.moving = false;
      } else {
        anyMoving = true;
      }
      applyProps(st.el, c);
    }
    if (anyMoving) rafId = requestAnimationFrame(tick);
  }

  function kick() {
    if (!rafId && !reduced) rafId = requestAnimationFrame(tick);
  }

  function setTargetFromPoint(st, clientX, clientY) {
    if (reduced) return;
    const rect = st.el.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = clamp((clientX - rect.left) / rect.width, 0, 1);
    const ny = clamp((clientY - rect.top) / rect.height, 0, 1);
    const mx = nx * 100;
    const my = ny * 100;
    const dist = Math.min(1, Math.hypot(nx - 0.5, ny - 0.5) * 2);
    const t = st.tgt;
    t.mx = mx;
    t.my = my;
    t.angle = 115 + (mx - 50) * 0.55 - (my - 50) * 0.25;
    t.rimAngle = Math.atan2(my - 50, mx - 50) * 180 / Math.PI + 135;
    t.rx = clamp((0.5 - ny) * 12, -6, 6);
    t.ry = clamp((nx - 0.5) * 14, -7, 7);
    t.scale = 1.02;
    t.holo = clamp(0.26 + dist * 0.14, 0.24, 0.36);
    t.glare = clamp(0.72 + dist * 0.20, 0.65, 0.90);
    st.active = true;
    st.moving = true;
    kick();
  }

  function setRestTarget(st) {
    if (reduced) return;
    st.active = false;
    Object.assign(st.tgt, REST);
    st.moving = true;
    kick();
  }

  function bind(el) {
    if (items.has(el)) return;
    const st = { el, active: false, moving: false, cur: { ...REST }, tgt: { ...REST }, handlers: null };
    const onPointerEnter = e => { if (e.pointerType !== 'touch') setTargetFromPoint(st, e.clientX, e.clientY); };
    const onPointerMove = e => { if (e.pointerType !== 'touch') setTargetFromPoint(st, e.clientX, e.clientY); };
    const onPointerLeave = e => { if (e.pointerType !== 'touch') setRestTarget(st); };
    const onTouchStart = e => { const t = e.touches?.[0]; if (t) setTargetFromPoint(st, t.clientX, t.clientY); };
    const onTouchMove = e => { const t = e.touches?.[0]; if (t) setTargetFromPoint(st, t.clientX, t.clientY); };
    const onTouchEnd = () => { setRestTarget(st); };

    el.addEventListener('pointerenter', onPointerEnter);
    el.addEventListener('pointermove', onPointerMove);
    el.addEventListener('pointerleave', onPointerLeave);
    el.addEventListener('touchstart', onTouchStart, { passive: true });
    el.addEventListener('touchmove', onTouchMove, { passive: true });
    el.addEventListener('touchend', onTouchEnd, { passive: true });
    el.addEventListener('touchcancel', onTouchEnd, { passive: true });

    st.handlers = { onPointerEnter, onPointerMove, onPointerLeave, onTouchStart, onTouchMove, onTouchEnd };
    items.set(el, st);
  }

  function unbind(el) {
    const st = items.get(el);
    if (!st) return;
    const h = st.handlers;
    el.removeEventListener('pointerenter', h.onPointerEnter);
    el.removeEventListener('pointermove', h.onPointerMove);
    el.removeEventListener('pointerleave', h.onPointerLeave);
    el.removeEventListener('touchstart', h.onTouchStart);
    el.removeEventListener('touchmove', h.onTouchMove);
    el.removeEventListener('touchend', h.onTouchEnd);
    el.removeEventListener('touchcancel', h.onTouchEnd);
    resetElement(el);
    items.delete(el);
  }

  function detach() {
    cancelRaf();
    for (const el of [...items.keys()]) unbind(el);
  }

  function refresh() {
    const home = $('home');
    if (!home || home.hidden || typeof home.querySelectorAll !== 'function') { detach(); return; }
    const next = new Set(home.querySelectorAll('.game-card.has-cover, #hero-screen.has-cover'));
    for (const el of [...items.keys()]) {
      if (!next.has(el) || !el.isConnected) unbind(el);
    }
    for (const el of next) bind(el);
  }

  return { refresh, detach, resetElement };
})();

/* ---------- schermen ---------- */
function show(id) {
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  if (id === 'home') foilFX.refresh();
  else foilFX.detach();
}
let toastT;
function toast(msg) { const t = $('toast'); t.textContent = msg; t.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => t.classList.remove('show'), 1200); }
function clock(ts) {
  const d = new Date(ts), today = new Date().toDateString() === d.toDateString();
  return (today ? 'vandaag ' : d.toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }) + ' ') + d.toLocaleTimeString('nl-NL', { hour: '2-digit', minute: '2-digit' });
}
function setCloud(state, text) { const c = $('cloud'); c.className = 'cloud ' + state; c.textContent = text; }

/* ---------- visuele bibliotheek: thema's + SVG emblemen per Pokémon-spel ---------- */
const GAME_THEMES = {
  BPRE: { c1: '#5d1820', c2: '#ff8a7a', btn: '#d63e36', bt: '#ffffff', glow: 'rgba(232,87,74,.24)', sub: 'Kanto · GBA klassieker', icon: 'flame' },
  BPGE: { c1: '#144c2e', c2: '#6ee7a8', btn: '#1f8a4c', bt: '#ffffff', glow: 'rgba(74,222,128,.22)', sub: 'Kanto · GBA klassieker', icon: 'leaf' },
  BPEE: { c1: '#0f4730', c2: '#4ade80', btn: '#1c8549', bt: '#ffffff', glow: 'rgba(52,211,153,.24)', sub: 'Hoenn · GBA avontuur', icon: 'gem' },
  IPKE: { c1: '#5e4110', c2: '#ffd45c', btn: '#f5c23b', bt: '#0b0d12', glow: 'rgba(255,212,92,.22)', sub: 'Johto & Kanto · Nintendo DS', icon: 'wing' },
  IPGE: { c1: '#334155', c2: '#cbd5e1', btn: '#e2e8f0', bt: '#0b0d12', glow: 'rgba(148,163,184,.22)', sub: 'Johto & Kanto · Nintendo DS', icon: 'wing' },
  CPUE: { c1: '#1d344c', c2: '#7dd3fc', btn: '#38bdf8', bt: '#08101c', glow: 'rgba(125,211,252,.22)', sub: 'Sinnoh · Nintendo DS', icon: 'prism' },
  IREO: { c1: '#172546', c2: '#60a5fa', btn: '#2563eb', bt: '#ffffff', glow: 'rgba(96,165,250,.24)', sub: 'Unova · Nintendo DS', icon: 'bolt' },
  IRAO: { c1: '#353945', c2: '#e2e8f0', btn: '#e2e8f0', bt: '#0b0d12', glow: 'rgba(226,232,240,.18)', sub: 'Unova · Nintendo DS', icon: 'star' },
  IRAJ: { c1: '#353945', c2: '#e2e8f0', btn: '#e2e8f0', bt: '#0b0d12', glow: 'rgba(226,232,240,.18)', sub: 'Unova (Japans) · Nintendo DS', icon: 'star' },
  ADAE: { c1: '#1c3557', c2: '#93c5fd', btn: '#3b82f6', bt: '#ffffff', glow: 'rgba(147,197,253,.22)', sub: 'Sinnoh · Nintendo DS', icon: 'gem' },
  APAE: { c1: '#4a2146', c2: '#f0abfc', btn: '#c026d3', bt: '#ffffff', glow: 'rgba(240,171,252,.22)', sub: 'Sinnoh · Nintendo DS', icon: 'prism' },
  HTRK: { c1: '#0f4730', c2: '#4ade80', btn: '#1c8549', bt: '#ffffff', glow: 'rgba(52,211,153,.26)', sub: 'Hoenn · Tarik Edition', icon: 'gem', tarik: true },
  HTFR: { c1: '#5d1820', c2: '#ff8a7a', btn: '#d63e36', bt: '#ffffff', glow: 'rgba(232,87,74,.26)', sub: 'Kanto · Tarik Edition', icon: 'flame', tarik: true },
  HTHG: { c1: '#5e4110', c2: '#ffd45c', btn: '#f5c23b', bt: '#0b0d12', glow: 'rgba(255,212,92,.24)', sub: 'Johto & Kanto · Tarik Edition', icon: 'wing', tarik: true },
  HTB2: { c1: '#172546', c2: '#60a5fa', btn: '#2563eb', bt: '#ffffff', glow: 'rgba(96,165,250,.26)', sub: 'Unova · Tarik Edition', icon: 'bolt', tarik: true },
};
const EMBLEMS = {
  flame: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 2c1.5 3.2 5 5.4 5 10a5 5 0 1 1-10 0c0-2.5 1.3-4.6 2.6-6.2.1 1.7 1 2.7 1.9 3.1C11 6.7 11.4 4.1 12 2Z"/></svg>',
  gem: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 2 4 9l8 13 8-13-8-7Z"/></svg>',
  wing: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 17c4-1 7-4 9-9 2 2 5 3 9 3-2 4-5 7-10 8-3 .6-6 .2-8-2Z"/></svg>',
  prism: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M12 2 3 12l9 10 9-10L12 2Zm0 4.5L16.8 12 12 17.5 7.2 12 12 6.5Z"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M13 2 4 14h6l-1 8 9-12h-6l1-8Z"/></svg>',
  star: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="m12 2 2.9 6.6L22 9.3l-5.4 4.7 1.6 7-6.2-3.7L5.8 21l1.6-7L2 9.3l7.1-.7L12 2Z"/></svg>',
  leaf: '<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M19 4C11 4 5 9 5 18c0 .6.4 1 1 1 9 0 14-6 14-14a1 1 0 0 0-1-1Z"/></svg>',
};
const themeFor = id => GAME_THEMES[gameCode(id)] || { c1: '#262b38', c2: '#ffd45c', glow: 'rgba(255,212,92,.18)', sub: 'Pokémon', icon: 'star' };

async function renderHome() {
  if (!$('home')?.hidden) foilFX.refresh();
  await loadAndApplyCheats();
  prewarmEngine(romInfo?.kind || 'gba');
}

let vaultRoms = [], savedIds = new Set();
let glideRingPrev = null;
function syncGlideRing(instant) {
  const box = $('games');
  if (!box || box.hidden) return;
  const active = box.querySelector('.game-card.active');
  let ring = $('lib-glide-ring');
  if (!active) { if (ring) ring.hidden = true; return; }
  if (!ring) {
    ring = document.createElement('div');
    ring.id = 'lib-glide-ring';
    ring.className = 'lib-glide-ring';
    ring.setAttribute('aria-hidden', 'true');
    box.appendChild(ring);
  }
  ring.hidden = false;
  box.classList.add('has-glide');
  const x = active.offsetLeft, y = active.offsetTop, w = active.offsetWidth, h = active.offsetHeight;
  if (instant || !glideRingPrev) {
    ring.style.transition = 'none';
    ring.style.width = w + 'px'; ring.style.height = h + 'px';
    ring.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    void ring.offsetHeight;
    ring.style.transition = '';
  } else {
    ring.style.transition = 'none';
    ring.style.width = glideRingPrev.w + 'px'; ring.style.height = glideRingPrev.h + 'px';
    ring.style.transform = `translate3d(${glideRingPrev.x}px, ${glideRingPrev.y}px, 0)`;
    void ring.offsetHeight;
    ring.style.transition = '';
    ring.style.width = w + 'px'; ring.style.height = h + 'px';
    ring.style.transform = `translate3d(${x}px, ${y}px, 0)`;
  }
  glideRingPrev = { x, y, w, h };
}
addEventListener('resize', () => syncGlideRing(true));

function renderGames() {
  const box = $('games'); box.innerHTML = '';
  let list = vaultRoms.length ? vaultRoms : [];
  if (!list.length && romInfo) {
    list = [{
      id: romInfo.id,
      title: romInfo.name || gameName(romInfo.id),
      kind: romInfo.kind || 'gba',
      gz: !!romInfo.gz,
      name: romInfo.key?.replace(/^romfile:/, '') || romInfo.id,
      cover: gameCover(romInfo.id),
    }];
  }
  const sec = $('lib-sec');
  if (sec) sec.hidden = !list.length;
  box.hidden = !list.length;
  const cnt = $('lib-count');
  if (cnt) cnt.textContent = list.length ? `${list.length} spellen` : '';
  const navCnt = $('nav-lib-count');
  if (navCnt) navCnt.textContent = list.length ? String(list.length) : '';
  for (const f of list) {
    const hasSave = savedIds.has(f.id) || (f.id === romInfo?.id && !!local);
    const isActive = f.id === romInfo?.id;
    const cover = f.cover || gameCover(f.id) || gameCover(f.name);
    const code = gameCode(f.id);
    const platform = f.kind === 'ds' ? 'Nintendo DS' : f.kind === 'snes' ? 'SNES' : 'GBA';
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'game-card' + (isActive ? ' active' : '') + (cover ? ' has-cover' : '');
    b.dataset.id = f.id;
    b.setAttribute('aria-label', `${f.title} starten`);
    if (cover) {
      const ft = foilThemeFor(f.id);
      b.dataset.game = code;
      b.style.setProperty('--foil-accent', ft.accent);
      b.style.setProperty('--foil-accent2', ft.accent2);
    }
    const artHtml = cover
      ? `<img class="gc-cover" src="${cover}" alt="" loading="eager" decoding="async"><div class="foil-holo" aria-hidden="true"></div><div class="foil-glare" aria-hidden="true"></div><div class="foil-rim" aria-hidden="true"></div>`
      : `<div class="gc-mono"><small>${f.kind === 'ds' ? 'NTR' : 'AGB'} · ${code}</small><strong>${f.title}</strong></div>`;
    const actionTxt = isActive ? 'Laatst' : hasSave ? 'Verder' : 'Start';
    b.innerHTML = `
      <div class="gc-art">${artHtml}<div class="gc-art-scrim" aria-hidden="true"></div></div>
      <div class="gc-body">
        <div class="gc-name">${f.title}</div>
        <div class="gc-sub">
          <span class="gc-plat">${hasSave ? '<span class="gc-save-dot"></span>' : ''}${platform}</span>
          <span class="gc-action">${actionTxt}</span>
        </div>
      </div>`;
    if (cover) {
      const coverImg = b.querySelector('.gc-cover');
      coverImg?.addEventListener('error', () => {
        b.classList.remove('has-cover');
        delete b.dataset.game;
        b.style.removeProperty('--foil-accent');
        b.style.removeProperty('--foil-accent2');
        foilFX.resetElement(b);
        coverImg.parentElement.innerHTML = `<div class="gc-mono"><small>${f.kind === 'ds' ? 'NTR' : 'AGB'} · ${code}</small><strong>${f.title}</strong></div><div class="gc-art-scrim" aria-hidden="true"></div>`;
        if (!$('home')?.hidden) foilFX.refresh();
      });
    }
    b.addEventListener('click', () => playGame(f));
    box.appendChild(b);
  }
  if (!$('home')?.hidden) foilFX.refresh();
  requestAnimationFrame(() => syncGlideRing(false));
}
async function playGame(f) {
  const isSame = f.id === romInfo?.id;
  if (!isSame) {
    try {
      E = null; M = null;
      busy(`${f.title} laden…`);
      const key = 'romfile:' + f.name;
      if (!(await db.get(key))) {
        await cloud.downloadRomToDb(f, key, pct => { $('busy-text').textContent = `${f.title} ophalen… ${pct}%`; });
      }
      await setRomBytes(null, { id: f.id, name: f.title, kind: f.kind, gz: f.gz, key });
      if (cloud.on) {
        try { await syncDown(); } catch {}
      }
    } catch (e) {
      toast('Starten lukt niet: ' + e.message);
      await showHome();
      return;
    }
  }
  await startGame();
}

async function showHome() {
  if (romInfo) local = (await db.get('bundle:' + romInfo.id)) ?? null;
  if (!vaultRoms.length) {
    const cached = await db.get('vaultRoms');
    if (Array.isArray(cached) && cached.length) vaultRoms = cached;
    const cachedSaved = await db.get('savedIds');
    if (Array.isArray(cachedSaved)) savedIds = new Set(cachedSaved);
  }
  show('home');
  renderHome();
  renderGames();
  if (cloud.on) {
    Promise.all([cloud.listRoms(), cloud.savedGames()])
      .then(([l, s]) => {
        vaultRoms = l; savedIds = s;
        db.set('vaultRoms', l).catch(() => {});
        db.set('savedIds', [...s]).catch(() => {});
        renderGames();
      })
      .catch(() => {});
  }
  if (!cloud.on) setCloud('', 'Alleen op dit apparaat');
  else { setCloud('', 'Bezig met controleren…'); await syncDown(); renderHome(); renderGames(); }
}

// meta: { id, name, kind: 'gba'|'ds', gz } (uit de kluis). Zonder meta: uit het bestand zelf lezen.
async function setRomBytes(rom, meta) {
  if (!meta) {
    if (rom.length >= 0x200 && rom[0xB2] === 0x96) meta = readRomInfo(rom);
    else throw new Error('Dit lijkt geen GBA-spel');
  }
  if (!meta.key) { meta.key = 'romfile:eigen-' + meta.id; await db.setBig(meta.key, rom); }
  await db.set('rommeta', meta);
  await db.set('rom', null); // oud formaat opruimen
  M = null; E = null; romInfo = { ...meta };
  local = (await db.get('bundle:' + romInfo.id)) ?? null;
}
// Het huidige spel: nieuw formaat via rommeta.key, oud formaat in 'rom'.
async function currentRom() { const m = await db.get('rommeta'); return m?.key ? db.getBig(m.key) : db.get('rom'); }
async function hasRom() { const m = await db.get('rommeta'); return m?.key ? !!(await db.get(m.key)) : !!(await db.get('rom')); }
async function setRom(file) {
  if (/\.nds$/i.test(file.name)) {
    const head = new Uint8Array(await file.slice(0, 0x200).arrayBuffer());
    const meta = readDsInfo(head);
    const key = 'romfile:eigen-' + meta.id;
    await db.set(key, null);
    const n = Math.ceil(file.size / BIG) || 1;
    for (let i = 0; i < n; i++) {
      const chunk = new Uint8Array(await file.slice(i * BIG, (i + 1) * BIG).arrayBuffer());
      await db.set(`${key}#${i}`, chunk);
    }
    await db.set(key, { big: true, n, len: file.size });
    await setRomBytes(null, { ...meta, key });
    return;
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (/\.(sfc|smc|snes)$/i.test(file.name)) {
    const meta = readSnesInfo(bytes, file.name);
    await setRomBytes(bytes, meta);
    return;
  }
  await setRomBytes(bytes);
}

function keepTokenInUrl(tok) {
  try {
    const u = new URL(location.href);
    u.searchParams.delete('k');
    const clean = u.pathname + u.search + (tok ? '#k=' + encodeURIComponent(tok) : '');
    if (location.pathname + location.search + location.hash !== clean) {
      history.replaceState(null, '', clean);
    }
  } catch {}
}

async function setToken(tok) {
  tok = (tok || '').trim();
  cloud.token = tok || null;
  if (!tok) {
    await db.set('token', null);
    try { localStorage.removeItem('gba-token'); } catch {}
    keepTokenInUrl(null);
    return true;
  }
  try {
    await cloud.check();
    await db.set('token', tok);
    try { localStorage.setItem('gba-token', tok); } catch {}
    // Sleutel in het adres houden: dan neemt "Zet op beginscherm" / "Voeg toe aan Dock" hem mee.
    keepTokenInUrl(tok);
    return true;
  } catch { cloud.token = null; return false; }
}

const isTouch = matchMedia('(pointer: coarse)').matches;
function busy(text) { show('busy'); $('busy-text').textContent = text; }

async function fetchRomFromCloud() {
  busy('Spel ophalen…');
  const roms = await cloud.listRoms();
  if (!roms.length) throw new Error('er staat geen spel in je kluis');
  const saved = await cloud.savedGames();   // liefst het spel waar al een save van is
  const f = roms.find(x => saved.has(x.id)) ?? roms[0];
  const key = 'romfile:' + f.name;
  await cloud.downloadRomToDb(f, key, pct => { $('busy-text').textContent = `Spel ophalen… ${pct}%`; });
  await setRomBytes(null, { id: f.id, name: f.title, kind: f.kind, gz: f.gz, key });
}

function showPair() {
  if (!cloud.on) { toast('Plak eerst je sleutel'); return; }
  QR.draw($('qr'), location.origin + location.pathname + '#k=' + encodeURIComponent(cloud.token), 8);
  show('pair');
}

// Alles in één keer: sleutel controleren, spel ophalen, klaar.
async function setup(tok) {
  const st = $('setup-status');
  busy('Sleutel controleren…');
  if (!(await setToken(tok))) { show('setup'); st.textContent = 'Deze sleutel werkt niet. Kopieer hem opnieuw.'; return; }
  try { if (!(await hasRom())) await fetchRomFromCloud(); }
  catch (e) { show('setup'); st.textContent = 'Spel ophalen lukt niet: ' + e.message; return; }
  if (!isTouch && !(await db.get('pair-shown'))) { await db.set('pair-shown', true); showPair(); }
  else await showHome();
}

function wire() {
  $('setup-go').addEventListener('click', () => setup($('token-input').value));
  $('token-input').addEventListener('keydown', e => { if (e.key === 'Enter') setup($('token-input').value); });
  $('rom-input').addEventListener('change', async e => {
    try { await setRom(e.target.files[0]); await showHome(); } catch (err) { $('setup-status').textContent = err.message; }
  });
  $('pair-done').addEventListener('click', showHome);
  $('open-pair').addEventListener('click', showPair);
  $('nav-pair')?.addEventListener('click', showPair);
  $('play')?.addEventListener('click', startGame);
  $('open-cheats')?.addEventListener('click', openCheatsDrawer);
  $('nav-cheats')?.addEventListener('click', openCheatsDrawer);
  $('dc-all')?.addEventListener('click', openCheatsDrawer);
  $('open-kluis').addEventListener('click', () => window.Kluis?.open());
  $('nav-kluis')?.addEventListener('click', () => window.Kluis?.open());
  $('nav-ctrl')?.addEventListener('click', () => window.Controller?.openModal());
  $('side-pad-pill')?.addEventListener('click', () => window.Controller?.openModal());
  $('open-settings').addEventListener('click', () => { $('token-input2').value = cloud.token ?? ''; show('settings'); });
  $('nav-settings')?.addEventListener('click', () => { $('token-input2').value = cloud.token ?? ''; show('settings'); });
  $('mob-ctrl-open')?.addEventListener('click', () => window.Controller?.openModal());
  $('mob-more-trofee')?.addEventListener('click', () => $('open-trofee')?.click());
  $('mob-more-album')?.addEventListener('click', () => $('open-album')?.click());
  $('mob-more-kluis')?.addEventListener('click', () => window.Kluis?.open());
  $('mob-more-settings')?.addEventListener('click', () => { $('token-input2').value = cloud.token ?? ''; show('settings'); });
  initAppleMobileNav();
  $('settings-back').addEventListener('click', showHome);
  $('rom-input2').addEventListener('change', async e => { try { await setRom(e.target.files[0]); toast('Spel gewijzigd: ' + romInfo.name); } catch (err) { toast(err.message); } });
  $('settings-save').addEventListener('click', async () => { if (await setToken($('token-input2').value)) { toast(cloud.on ? 'Gekoppeld' : 'Ontkoppeld'); showHome(); } else toast('Sleutel werkt niet'); });
  $('btn-menu').addEventListener('click', toggleMenu);
  $('btn-cheats')?.addEventListener('click', openCheatsDrawer);
  $('btn-photo')?.addEventListener('click', () => window.TrofeeAlbum?.capturePhoto(romInfo?.name));
  $('btn-fast').addEventListener('click', () => { setFast(!fast); if (fast) window.TrofeeAlbum?.unlock('speed_demon'); });
  $('btn-rewind').addEventListener('click', () => doRewind(2));
  $('btn-gids')?.addEventListener('click', () => { gidsToggle(); window.TrofeeAlbum?.unlock('gids_helper'); });
  addEventListener('keydown', e => {
    if (running && !e.metaKey && !e.ctrlKey && !e.altKey && e.code === 'KeyP' && $('menu').hidden && $('cheats').hidden) {
      e.preventDefault();
      window.TrofeeAlbum?.capturePhoto(romInfo?.name);
    }
  });
  $('gids-balk')?.addEventListener('click', gidsToggle);
  $('gids-sluit')?.addEventListener('click', gidsSluit);
  $('gids-balk-toggle')?.addEventListener('click', gidsToggleBalk);
  $('gids-lijn-toggle')?.addEventListener('click', gidsToggleLijn);
  {
    const btn = $('btn-layout');
    if (btn) {
      let holdTimer = null, longPressHandled = false;
      const clearHold = () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = null; } };
      btn.addEventListener('pointerdown', e => {
        if (e.button && e.button !== 0) return;
        longPressHandled = false;
        clearHold();
        holdTimer = setTimeout(() => {
          holdTimer = null;
          longPressHandled = true;
          navigator.vibrate?.(12);
          setDsLayout(2, true); // 2 schermen onder elkaar (stapel)
        }, 450);
      });
      for (const ev of ['pointerup', 'pointercancel', 'pointerleave']) btn.addEventListener(ev, clearHold);
      btn.addEventListener('contextmenu', e => e.preventDefault());
      btn.addEventListener('click', e => {
        clearHold();
        if (longPressHandled) { longPressHandled = false; e.preventDefault(); return; }
        nextLayout();
      });
    }
  }
  $('m-ds-layout')?.addEventListener('click', toggleDsStapel);
  $('btn-hold-b')?.addEventListener('click', e => { e.stopPropagation(); setHoldB(!holdB); navigator.vibrate?.(10); });
  $('m-resume').addEventListener('click', toggleMenu);
  $('m-save').addEventListener('click', async () => { dirty = true; await saveLocal(); await saveCloud(true); toast(cloud.on ? 'Opgeslagen (ook online)' : 'Opgeslagen'); toggleMenu(); });
  $('m-rewind').addEventListener('click', () => { if (doRewind(4)) toggleMenu(); });
  $('m-filter').addEventListener('click', async () => { filterIdx = (filterIdx + 1) % FILTERS.length; applyFilter(); await db.set('filter', filterIdx); });
  $('m-speed').addEventListener('click', async () => { speedIdx = (speedIdx + 1) % SPEEDS.length; $('m-speed').textContent = `Snelheid: ${SPEEDS[speedIdx]}×`; await db.set('speed', speedIdx); });
  $('m-geluid').addEventListener('click', testGeluid);
  $('m-look').addEventListener('click', async () => { lookAan = !lookAan; lookZet(); if (E?.kind === 'ds') E.run(); drawFrame(); await db.set('look', lookAan); });
  $('m-licht').addEventListener('click', async () => { lookLicht = LICHT[(LICHT.findIndex(x => x[0] === lookLicht) + 1) % LICHT.length][0]; lookZet(); drawFrame(); await db.set('licht', lookLicht); });
  $('m-skin').addEventListener('click', async () => { skinAan = !skinAan; applySkin(); layoutDs(); await db.set('skin', skinAan); });
  $('m-hud').addEventListener('click', async () => { hudAan = !hudAan; applyHud(); await db.set('hud', hudAan); });
  $('m-cheats').addEventListener('click', openCheatsDrawer);
  $('ch-close').addEventListener('click', () => { $('cheats').hidden = true; });
  $('ch-save').addEventListener('click', async () => {
    const name = ($('ch-name').value || '').trim() || 'Eigen cheat';
    const codes = ($('ch-code').value || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    if (!codes.length) { toast('Plak eerst een cheat-code'); return; }
    const id = 'c_' + Date.now();
    cheatState.custom = [...(cheatState.custom || []), { id, cat: 'Eigen codes', label: name, desc: 'Eigen code', codes }];
    cheatState.enabled[id] = true;
    await db.set('cheats:' + romInfo.id, cheatState);
    $('ch-name').value = ''; $('ch-code').value = '';
    applyCheatsNow(); updateCheatBadges(); renderDockCheats(); renderCheats(); toast('Cheat toegevoegd en aangezet');
  });
  $('m-home').addEventListener('click', () => { $('menu').hidden = true; stopGame(); });
}

async function init() {
  if (isTouch) document.documentElement.classList.add('touch');
  await window.Controller?.init({ db, onChange: padPresence, onToast: toast });
  padPresence();
  wire();
  speedIdx = (await db.get('speed')) ?? 1;
  $('m-speed').textContent = `Snelheid: ${SPEEDS[speedIdx]}×`;
  filterIdx = (await db.get('filter')) ?? 0;
  applyFilter();
  lookAan = (await db.get('look')) ?? true;
  lookLicht = (await db.get('licht')) ?? 'klok';
  skinAan = (await db.get('skin')) ?? true;
  hudAan = (await db.get('hud')) ?? true;
  hudCtrl = window.Extra?.initHud($('hud')) ?? null;
  await window.TrofeeAlbum?.init({ db, toast });
  window.Kluis?.init({
    db, cloud, GAME_NAMES, deviceName, savHasData, show, showHome, toast, clock,
    onBundleSaved: (id, b, sha) => {
      if (romInfo?.id === id) {
        local = b;
        dirty = false;
        if (sha !== undefined) cloud.sha = sha;
      }
    },
  });
  const savedLayout = await db.get('layout_v24');
  layoutIdx = savedLayout != null ? (savedLayout % LAYOUTS.length) : 0; // Standaard 1 groot bovenscherm (enkel-boven) op iPhone én Mac
  if (isLocal && params.get('testrom')) { // alleen voor tests op deze computer
    const tr = params.get('testrom');
    const r = await fetch(tr);
    const bytes = new Uint8Array(await r.arrayBuffer());
    if (/\.nds$/i.test(tr)) await setRomBytes(bytes, readDsInfo(bytes));
    else if (/\.(sfc|smc|snes)$/i.test(tr)) await setRomBytes(bytes, readSnesInfo(bytes, tr));
    else await setRomBytes(bytes);
    if (params.get('testtoken')) await setToken(params.get('testtoken'));
  }
  cloud.owner = (await db.get('owner')) || cloud.owner;
  let storedTok = (await db.get('token')) || null;
  if (!storedTok) {
    try { storedTok = localStorage.getItem('gba-token') || null; } catch {}
    if (storedTok) await db.set('token', storedTok);
  } else {
    try { localStorage.setItem('gba-token', storedTok); } catch {}
  }
  cloud.token = storedTok;
  const hashTok = new URLSearchParams(location.hash.slice(1)).get('k') || params.get('k');
  if (hashTok && hashTok !== cloud.token) return setup(hashTok);   // via QR-code of koppeling
  if (cloud.token) keepTokenInUrl(cloud.token);                    // altijd in adres houden voor "Zet op beginscherm"
  if (!(await hasRom())) return cloud.on ? setup(cloud.token) : show('setup');
  romInfo = (await db.get('rommeta')) ?? readRomInfo(await db.get('rom'));
  local = (await db.get('bundle:' + romInfo.id)) ?? null;
  await showHome();
}

/* ---------- v37 Apple Liquid Glass Tab Bar + Drag/Scrub + Horizontale Pager (< 960px) ---------- */
function initAppleMobileNav() {
  const barInner = $('mob-tabs-inner');
  const lens = $('mob-tab-lens');
  const track = $('home-lower');
  const viewport = $('home-pager');
  const titleEl = document.querySelector('#home .mob-brand .brand-title');
  if (!barInner || !lens || !track || !viewport) return;

  const tabs = [...barInner.querySelectorAll('.mob-tab')];
  const TITLES = ['Tarik Games', 'Cheats', '8BitDo', 'Meer'];
  const mq = window.matchMedia('(max-width: 959px)');
  let curTab = 0;

  function syncMobBadges() {
    const tc = $('nav-trofee-count')?.textContent;
    const ac = $('nav-album-count')?.textContent;
    if (tc && $('mob-trofee-cnt')) $('mob-trofee-cnt').textContent = tc;
    if (ac && $('mob-album-cnt')) $('mob-album-cnt').textContent = ac;
    const padOn = document.documentElement.classList.contains('pad');
    if ($('mob-ctrl-state')) $('mob-ctrl-state').textContent = padOn ? 'Verbonden' : 'Klaar';
  }

  function setProgress(progress, animate = true, dragging = false) {
    if (!mq.matches) {
      track.style.transform = '';
      lens.style.transform = '';
      return;
    }
    const clamped = Math.max(0, Math.min(3, progress));
    track.classList.toggle('animate', animate);
    lens.classList.toggle('animate', animate);
    lens.classList.toggle('dragging', dragging);
    const scale = dragging ? ' scale(1.06, 1.08)' : ' scale(1)';
    lens.style.transform = `translate3d(${clamped * 100}%, 0, 0)${scale}`;
    track.style.transform = `translate3d(${-clamped * 25}%, 0, 0)`;

    const nearest = Math.round(clamped);
    tabs.forEach((b, i) => {
      const act = i === nearest;
      b.classList.toggle('active', act);
      b.setAttribute('aria-selected', act ? 'true' : 'false');
    });
  }

  function goToTab(idx, animate = true) {
    const next = Math.max(0, Math.min(3, idx));
    const changed = next !== curTab;
    curTab = next;
    setProgress(next, animate, false);
    if (next === 1) renderDockCheats();
    if (next === 2 || next === 3) syncMobBadges();
    if (titleEl && mq.matches) {
      if (changed) {
        titleEl.classList.add('title-swap');
        setTimeout(() => {
          titleEl.textContent = TITLES[next];
          titleEl.classList.remove('title-swap');
        }, 85);
      } else {
        titleEl.textContent = TITLES[next];
      }
    }
  }

  // 1) Drag / Scrub op de Liquid Glass Tab Bar
  let tabDrag = null;
  barInner.addEventListener('pointerdown', e => {
    if (!mq.matches) return;
    const rect = barInner.getBoundingClientRect();
    try { barInner.setPointerCapture(e.pointerId); } catch {}
    tabDrag = { id: e.pointerId, rect };
    const rawIdx = ((e.clientX - rect.left) / rect.width) * 4 - 0.5;
    setProgress(rawIdx, true, true);
  });
  window.addEventListener('pointermove', e => {
    if (!tabDrag || e.pointerId !== tabDrag.id) return;
    const rawIdx = ((e.clientX - tabDrag.rect.left) / tabDrag.rect.width) * 4 - 0.5;
    setProgress(rawIdx, false, true);
  });
  function endTabDrag(e) {
    if (!tabDrag || e.pointerId !== tabDrag.id) return;
    const rawIdx = ((e.clientX - tabDrag.rect.left) / tabDrag.rect.width) * 4;
    const target = Math.max(0, Math.min(3, Math.floor(rawIdx)));
    tabDrag = null;
    goToTab(target, true);
  }
  window.addEventListener('pointerup', endTabDrag);
  window.addEventListener('pointercancel', () => {
    if (!tabDrag) return;
    tabDrag = null;
    goToTab(curTab, true);
  });

  // Keyboard support op tabs
  tabs.forEach((btn, i) => {
    btn.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); goToTab(i, true); }
      if (e.key === 'ArrowRight') { e.preventDefault(); goToTab(i + 1, true); tabs[Math.min(3, i + 1)]?.focus(); }
      if (e.key === 'ArrowLeft') { e.preventDefault(); goToTab(i - 1, true); tabs[Math.max(0, i - 1)]?.focus(); }
    });
  });

  // 2) Horizontaal vegen (swipe) op de schermen zelf
  let swipe = null;
  viewport.addEventListener('pointerdown', e => {
    if (!mq.matches || e.target.closest('button, a, input, textarea')) return;
    swipe = { id: e.pointerId, x0: e.clientX, y0: e.clientY, locked: null, dx: 0, t0: performance.now() };
  });
  window.addEventListener('pointermove', e => {
    if (!swipe || e.pointerId !== swipe.id) return;
    const dx = e.clientX - swipe.x0;
    const dy = e.clientY - swipe.y0;
    if (!swipe.locked) {
      if (Math.abs(dx) > 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
        swipe.locked = 'x';
        try { viewport.setPointerCapture(e.pointerId); } catch {}
      } else if (Math.abs(dy) > 10) {
        swipe = null;
        return;
      } else return;
    }
    swipe.dx = dx;
    const w = viewport.clientWidth || 390;
    let delta = -dx / w;
    if ((curTab === 0 && delta < 0) || (curTab === 3 && delta > 0)) delta *= 0.25;
    setProgress(curTab + delta, false, true);
  });
  function endSwipe(e) {
    if (!swipe || e.pointerId !== swipe.id) return;
    if (swipe.locked === 'x') {
      const w = viewport.clientWidth || 390;
      const dt = Math.max(1, performance.now() - swipe.t0);
      const vel = swipe.dx / dt;
      let target = curTab;
      if (swipe.dx < -w * 0.22 || vel < -0.35) target = curTab + 1;
      else if (swipe.dx > w * 0.22 || vel > 0.35) target = curTab - 1;
      goToTab(target, true);
    }
    swipe = null;
  }
  window.addEventListener('pointerup', endSwipe);
  window.addEventListener('pointercancel', endSwipe);

  mq.addEventListener('change', () => {
    if (!mq.matches) {
      track.style.transform = '';
      lens.style.transform = '';
      if (titleEl) titleEl.textContent = 'Tarik Games';
    } else {
      goToTab(curTab, false);
    }
  });
  goToTab(0, false);
  syncMobBadges();
}

if ('serviceWorker' in navigator && !isLocal) {
  navigator.serviceWorker.register('sw.js');
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => { if (!reloaded) { reloaded = true; location.reload(); } });
}
init();

// Testhaak (alleen op deze computer)
if (isLocal) window.GS = { get mooi() { return mooi; }, drawFrame, layoutDs, nextLayout, setDsLayout, toggleDsStapel, mapDsTouch, LAYOUTS, get layoutIdx() { return layoutIdx; }, setLayoutIdx(i) { layoutIdx = ((i % LAYOUTS.length) + LAYOUTS.length) % LAYOUTS.length; layoutDs(); }, applyBundle, unpackBundle, savHasData, streamUnpackDs, dsTrimSize, fileInfo, gameCode, gameName, gameCover, GAME_NAMES, GAME_COVERS, get M() { return M; }, get E() { return E; }, stats, cloud, db, saveLocal, saveCloud, syncDown, startGame, stopGame, doRewind, saveSlot, loadSlot, applyFilter, setHoldB, get holdB() { return holdB; }, get rwBuf() { return rwBuf; }, get local() { return local; }, get romInfo() { return romInfo; }, bit, setDirty() { dirty = true; }, get joy() { return joyKeys | joyTouch | joyPad; }, AudioFix: window.AudioFix, startAudio, testGeluid, get audioCtx() { return window.AudioFix ? window.AudioFix.getContext() : audioCtx; } };
