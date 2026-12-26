// Pokémon Kluis: Gen 3 Pokémon verhuizen tussen FireRed en Emerald + saves downloaden.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Kluis = api;
  if (typeof globalThis !== 'undefined') globalThis.Kluis = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /* ---------- Pure Gen 3 .sav engine ---------- */

  const GAME_OFFSETS = {
    BPRE: { countOff: 0x034, teamOff: 0x038, kind: 'frlg' },
    BPGE: { countOff: 0x034, teamOff: 0x038, kind: 'frlg' },
    BPEE: { countOff: 0x234, teamOff: 0x238, kind: 'em' },
    AXVE: { countOff: 0x234, teamOff: 0x238, kind: 'rs' },
    AXPE: { countOff: 0x234, teamOff: 0x238, kind: 'rs' },
  };

  const SECTION_LENS = {
    frlg: [3876, 3968, 3968, 3968, 3816, 3968, 3968, 3968, 3968, 3968, 3968, 3968, 3968, 2000],
    em:   [3884, 3968, 3968, 3968, 3848, 3968, 3968, 3968, 3968, 3968, 3968, 3968, 3968, 2000],
    rs:   [3884, 3968, 3968, 3968, 3848, 3968, 3968, 3968, 3968, 3968, 3968, 3968, 3968, 2000],
  };

  const ORDE = [
    'GAEM', 'GAME', 'GEAM', 'GEMA', 'GMAE', 'GMEA',
    'AGEM', 'AGME', 'AEGM', 'AEMG', 'AMGE', 'AMEG',
    'EGAM', 'EGMA', 'EAGM', 'EAMG', 'EMGA', 'EMAG',
    'MGAE', 'MGEA', 'MAGE', 'MAEG', 'MEGA', 'MEAG',
  ];

  const SPECIAL_CHARS = {
    0x00: ' ',
    0xAB: '!',
    0xAC: '?',
    0xAD: '.',
    0xAE: '-',
    0xB4: "'",
    0xB5: '♂',
    0xB6: '♀',
  };

  function decodeGen3(bytes, off, len, fallback = 'Pokémon') {
    let out = '';
    const end = Math.min(bytes.length, off + len);
    for (let i = off; i < end; i++) {
      const b = bytes[i];
      if (b === 0xFF) break;
      if (b >= 0xBB && b <= 0xD4) out += String.fromCharCode(65 + (b - 0xBB));
      else if (b >= 0xD5 && b <= 0xEE) out += String.fromCharCode(97 + (b - 0xD5));
      else if (b >= 0xA1 && b <= 0xAA) out += String.fromCharCode(48 + (b - 0xA1));
      else if (SPECIAL_CHARS[b] !== undefined) out += SPECIAL_CHARS[b];
    }
    out = out.trim();
    if (!out) return fallback;
    // Gen 3 standaardnamen zijn VOLLEDIG HOOFDLETTERS: maak ze netjes leesbaar.
    if (/[A-Z]/.test(out) && !/[a-z]/.test(out)) {
      out = out.toLowerCase().replace(/(^|[\s.-])([a-z])/g, (_, pre, ch) => pre + ch.toUpperCase());
    }
    return out;
  }

  function calcSectionChecksum(sav, sectorOff, dataLen) {
    const dv = new DataView(sav.buffer, sav.byteOffset, sav.byteLength);
    let sum = 0;
    for (let i = 0; i < dataLen; i += 4) {
      sum = (sum + dv.getUint32(sectorOff + i, true)) >>> 0;
    }
    return ((sum & 0xFFFF) + (sum >>> 16)) & 0xFFFF;
  }

  function parseGbaMon(bytes, off) {
    const raw = bytes.slice(off, off + 100);
    const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
    const pid = dv.getUint32(0, true);
    const otId = dv.getUint32(4, true);
    const name = decodeGen3(bytes, off + 8, 10);
    const flags = bytes[off + 19];
    const checksum = dv.getUint16(28, true);

    const key = (pid ^ otId) >>> 0;
    const dec = new DataView(new ArrayBuffer(48));
    for (let j = 0; j < 12; j++) {
      dec.setUint32(j * 4, (dv.getUint32(32 + j * 4, true) ^ key) >>> 0, true);
    }

    let calcChecksum = 0;
    for (let j = 0; j < 24; j++) {
      calcChecksum = (calcChecksum + dec.getUint16(j * 2, true)) & 0xFFFF;
    }
    const checksumOk = (calcChecksum === checksum) && (pid !== 0 || otId !== 0);

    const order = ORDE[pid % 24];
    const gOff = order.indexOf('G') * 12;
    const mOff = order.indexOf('M') * 12;
    const species = dec.getUint16(gOff, true);
    const ivEgg = dec.getUint32(mOff + 4, true);

    const isBadEgg = !!(flags & 1);
    const hasSpecies = !!(flags & 2);
    const isEgg = !!(flags & 4) || !!((ivEgg >>> 30) & 1);

    const level = bytes[off + 84];
    const hp = dv.getUint16(86, true);
    const maxHp = dv.getUint16(88, true);

    return {
      pid, otId, name, species, level, hp, maxHp,
      flags, isEgg, isBadEgg, hasSpecies,
      checksum, calcChecksum, checksumOk, raw,
    };
  }

  function parseGbaSav(sav, gameId) {
    if (!(sav instanceof Uint8Array) || sav.length < 0x1C000) {
      throw new Error('Ongeldig save-bestand');
    }
    const cfg = GAME_OFFSETS[gameId];
    if (!cfg) {
      throw new Error('Onbekend GBA-spel: ' + gameId);
    }
    const lens = SECTION_LENS[cfg.kind];
    const dv = new DataView(sav.buffer, sav.byteOffset, sav.byteLength);

    let best = null;
    const slotBases = [0x00000, 0x0E000];
    for (let slot = 0; slot < 2; slot++) {
      const base = slotBases[slot];
      const sectionOffsets = new Array(14).fill(-1);
      let saveIndex = null;
      let valid = true;

      for (let s = 0; s < 14; s++) {
        const secOff = base + s * 0x1000;
        const sectionId = dv.getUint16(secOff + 0xFF4, true);
        const storedCs = dv.getUint16(secOff + 0xFF6, true);
        const sig = dv.getUint32(secOff + 0xFF8, true);
        const idx = dv.getUint32(secOff + 0xFFC, true);

        if (
          sig !== 0x08012025 ||
          sectionId > 13 ||
          sectionOffsets[sectionId] !== -1 ||
          idx === 0xFFFFFFFF ||
          (saveIndex !== null && idx !== saveIndex) ||
          storedCs !== calcSectionChecksum(sav, secOff, lens[sectionId])
        ) {
          valid = false;
          break;
        }
        saveIndex = idx;
        sectionOffsets[sectionId] = secOff;
      }

      if (valid && (best === null || saveIndex > best.saveIndex)) {
        best = { slot, saveIndex, sectionOffsets };
      }
    }

    if (!best) {
      throw new Error('Geen geldige save gevonden');
    }

    const sec0 = best.sectionOffsets[0];
    const sec1 = best.sectionOffsets[1];
    const trainer = decodeGen3(sav, sec0, 7, 'Trainer');
    const rawCount = dv.getUint32(sec1 + cfg.countOff, true);
    const teamCount = Math.min(6, rawCount);
    const team = [];
    for (let i = 0; i < teamCount; i++) {
      team.push(parseGbaMon(sav, sec1 + cfg.teamOff + i * 100));
    }

    return {
      gameId,
      slot: best.slot,
      saveIndex: best.saveIndex,
      trainer,
      sectionOffsets: best.sectionOffsets,
      teamCount,
      team,
    };
  }

  function moveGbaMon(fromSav, fromId, toSav, toId, slotIdx) {
    const from = parseGbaSav(fromSav, fromId);
    const to = parseGbaSav(toSav, toId);

    if (from.team.length <= 1) {
      throw new Error('Je moet minstens 1 Pokémon houden in dit spel');
    }
    if (to.team.length >= 6) {
      throw new Error('Team is vol (max 6), zet er eerst één in de PC');
    }
    if (!Number.isInteger(slotIdx) || slotIdx < 0 || slotIdx >= from.team.length) {
      throw new Error('Ongeldige Pokémon-keuze');
    }
    const mon = from.team[slotIdx];
    if (mon.isEgg || mon.isBadEgg) {
      throw new Error('Een ei kan niet worden verhuisd');
    }
    if (!mon.checksumOk || !mon.hasSpecies || mon.species === 0) {
      throw new Error('Ongeldige Pokémon-controlesom');
    }

    const newFrom = new Uint8Array(fromSav);
    const newTo = new Uint8Array(toSav);

    const fromCfg = GAME_OFFSETS[fromId];
    const fromSec1 = from.sectionOffsets[1];
    const fromTeamOff = fromSec1 + fromCfg.teamOff;
    const fromCountOff = fromSec1 + fromCfg.countOff;
    for (let i = slotIdx; i < from.team.length - 1; i++) {
      newFrom.copyWithin(
        fromTeamOff + i * 100,
        fromTeamOff + (i + 1) * 100,
        fromTeamOff + (i + 2) * 100
      );
    }
    newFrom.fill(0, fromTeamOff + (from.team.length - 1) * 100, fromTeamOff + from.team.length * 100);
    const fromDv = new DataView(newFrom.buffer, newFrom.byteOffset, newFrom.byteLength);
    fromDv.setUint32(fromCountOff, from.team.length - 1, true);
    fromDv.setUint16(fromSec1 + 0xFF6, calcSectionChecksum(newFrom, fromSec1, 3968), true);

    const toCfg = GAME_OFFSETS[toId];
    const toSec1 = to.sectionOffsets[1];
    const toTeamOff = toSec1 + toCfg.teamOff;
    const toCountOff = toSec1 + toCfg.countOff;
    newTo.set(mon.raw, toTeamOff + to.team.length * 100);
    const toDv = new DataView(newTo.buffer, newTo.byteOffset, newTo.byteLength);
    toDv.setUint32(toCountOff, to.team.length + 1, true);
    toDv.setUint16(toSec1 + 0xFF6, calcSectionChecksum(newTo, toSec1, 3968), true);

    // Direct terug-parsen ter verificatie van checksums en structuur
    const parsedFrom = parseGbaSav(newFrom, fromId);
    const parsedTo = parseGbaSav(newTo, toId);

    return {
      fromSav: newFrom,
      toSav: newTo,
      moved: mon,
      fromTeam: parsedFrom.team,
      toTeam: parsedTo.team,
    };
  }

  /* ---------- UI-controller ---------- */

  const PAIR = ['BPRE', 'BPEE'];
  const SHORT_NAME = { BPRE: 'FireRed', BPEE: 'Emerald' };

  let ctx = null;
  let wired = false;
  let busy = false;
  let selected = null; // { gameId, idx }
  let state = {
    BPRE: { bundle: null, parsed: null, sha: null, err: null },
    BPEE: { bundle: null, parsed: null, sha: null, err: null },
  };

  function el(id) {
    return typeof document !== 'undefined' ? document.getElementById(id) : null;
  }

  function setMsg(text, kind) {
    const box = el('kluis-msg');
    if (!box) return;
    box.textContent = text || '';
    box.className = 'kluis-msg' + (kind ? ' ' + kind : '');
    box.hidden = !text;
  }

  function isGbaGame(id, sav) {
    if (GAME_OFFSETS[id]) return true;
    if (sav && sav.length >= 122) {
      const tail = String.fromCharCode(...sav.slice(sav.length - 16));
      if (tail === '|-DESMUME SAVE-|') return false;
    }
    return false;
  }

  async function loadPairGame(id) {
    let local = (await ctx.db.get('bundle:' + id)) ?? null;
    let sha = null;

    if (ctx.cloud.on) {
      try {
        const res = await ctx.cloud.pullGame(id, AbortSignal.timeout(8000));
        sha = res.sha;
        const remote = res.bundle;
        if (
          remote &&
          remote.game === id &&
          (!local || (remote.savedAt > local.savedAt && (ctx.savHasData(remote.sav) || !ctx.savHasData(local.sav))))
        ) {
          local = { ...remote, pushedAt: remote.savedAt };
          await ctx.db.set('bundle:' + id, local);
          ctx.onBundleSaved?.(id, local, sha);
        }
      } catch {
        // Offline of tijdelijke fout: ga door met lokale save
      }
    }

    let parsed = null;
    let err = null;
    if (local && ctx.savHasData(local.sav)) {
      try {
        parsed = parseGbaSav(local.sav, id);
      } catch (e) {
        err = e.message;
      }
    }
    state[id] = { bundle: local, parsed, sha, err };
  }

  function renderGrid() {
    const grid = el('kluis-grid');
    if (!grid) return;
    grid.innerHTML = '';

    for (const id of PAIR) {
      const info = state[id];
      const col = document.createElement('div');
      col.className = 'kluis-col';

      const head = document.createElement('div');
      head.className = 'kluis-col-head';
      const title = document.createElement('div');
      title.className = 'kluis-col-title';
      title.textContent = ctx.GAME_NAMES[id] || id;
      const meta = document.createElement('div');
      meta.className = 'kluis-col-meta';
      if (info.parsed) {
        meta.textContent = `${info.parsed.trainer} · ${info.parsed.team.length} / 6`;
      } else {
        meta.textContent = 'Geen save';
      }
      head.append(title, meta);
      col.appendChild(head);

      const list = document.createElement('div');
      list.className = 'kluis-list';

      if (!info.parsed) {
        const empty = document.createElement('div');
        empty.className = 'kluis-empty';
        empty.textContent = info.err
          ? `Save kon niet worden gelezen (${info.err}).`
          : 'Nog geen opgeslagen spel gevonden. Sla eerst een keer op in het spel zelf.';
        list.appendChild(empty);
      } else if (!info.parsed.team.length) {
        const empty = document.createElement('div');
        empty.className = 'kluis-empty';
        empty.textContent = 'Nog geen Pokémon in het team.';
        list.appendChild(empty);
      } else {
        info.parsed.team.forEach((mon, idx) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          const isSel = selected && selected.gameId === id && selected.idx === idx;
          btn.className = 'kluis-mon' + (isSel ? ' selected' : '') + (mon.isEgg || mon.isBadEgg ? ' egg' : '');

          const top = document.createElement('div');
          top.className = 'kluis-mon-top';
          const nm = document.createElement('span');
          nm.className = 'kluis-mon-name';
          nm.textContent = mon.isEgg || mon.isBadEgg ? 'Ei' : mon.name;
          const lvl = document.createElement('span');
          lvl.className = 'kluis-mon-lvl';
          lvl.textContent = mon.isEgg || mon.isBadEgg ? '—' : `Lv. ${mon.level}`;
          top.append(nm, lvl);

          const bar = document.createElement('div');
          bar.className = 'hbar';
          const fill = document.createElement('div');
          const ratio = mon.maxHp > 0 ? Math.max(0, Math.min(1, mon.hp / mon.maxHp)) : 0;
          fill.className = 'hfill' + (ratio <= 0.25 ? ' low' : ratio <= 0.5 ? ' mid' : '');
          fill.style.width = Math.round(ratio * 100) + '%';
          bar.appendChild(fill);

          const hpTxt = document.createElement('div');
          hpTxt.className = 'kluis-mon-hp';
          hpTxt.textContent = mon.isEgg || mon.isBadEgg ? 'Kan niet verhuizen' : `HP ${mon.hp}/${mon.maxHp}`;

          btn.append(top, bar, hpTxt);
          btn.addEventListener('click', () => {
            if (busy) return;
            if (selected && selected.gameId === id && selected.idx === idx) {
              selected = null;
            } else {
              selected = { gameId: id, idx };
            }
            setMsg('');
            renderGrid();
            renderAction();
          });
          list.appendChild(btn);
        });
      }

      col.appendChild(list);
      grid.appendChild(col);
    }
  }

  function renderAction() {
    const btn = el('kluis-move');
    if (!btn) return;
    if (!selected) {
      btn.disabled = true;
      btn.textContent = 'Kies een Pokémon om te verhuizen';
      return;
    }
    const fromId = selected.gameId;
    const toId = fromId === 'BPRE' ? 'BPEE' : 'BPRE';
    const mon = state[fromId]?.parsed?.team?.[selected.idx];
    if (!mon) {
      btn.disabled = true;
      btn.textContent = 'Kies een Pokémon om te verhuizen';
      return;
    }
    const label = mon.isEgg || mon.isBadEgg ? 'Ei' : mon.name;
    btn.disabled = busy || !state[toId]?.parsed;
    btn.textContent = fromId === 'BPRE'
      ? `Verhuis ${label} naar ${SHORT_NAME[toId]} ➜`
      : `⬅ Verhuis ${label} naar ${SHORT_NAME[toId]}`;
  }

  async function doMove() {
    if (busy || !selected) return;
    const fromId = selected.gameId;
    const toId = fromId === 'BPRE' ? 'BPEE' : 'BPRE';
    const fromState = state[fromId];
    const toState = state[toId];
    if (!fromState?.bundle || !toState?.bundle) {
      const msg = 'Beide spellen moeten eerst een opgeslagen save hebben.';
      setMsg(msg, 'err');
      ctx.toast(msg);
      return;
    }

    busy = true;
    renderAction();
    setMsg('Pokémon verhuizen…');

    try {
      const ts = Date.now();
      // 1. Automatische reservekopieën in IndexedDB
      await ctx.db.set('backup:kluis:' + fromId + ':' + ts, fromState.bundle);
      await ctx.db.set('backup:kluis:' + toId + ':' + ts, toState.bundle);

      // 2. Verhuizen + controlesommen bijwerken + direct terug-parsen
      const res = moveGbaMon(fromState.bundle.sav, fromId, toState.bundle.sav, toId, selected.idx);

      // 3. Schone nieuwe bundles met lege state (emulator start vanaf de nieuwe .sav)
      const savedAt = Date.now();
      const device = ctx.deviceName();
      const newFromBundle = { savedAt, device, game: fromId, sav: res.fromSav, state: new Uint8Array(0) };
      const newToBundle = { savedAt, device, game: toId, sav: res.toSav, state: new Uint8Array(0) };

      // 4. Lokaal opslaan in IndexedDB
      await ctx.db.set('bundle:' + fromId, newFromBundle);
      await ctx.db.set('bundle:' + toId, newToBundle);
      ctx.onBundleSaved?.(fromId, newFromBundle);
      ctx.onBundleSaved?.(toId, newToBundle);

      // 5. Indien gekoppeld: beide naar de cloud pushen met hun eigen SHA
      let cloudNote = '';
      if (ctx.cloud.on) {
        const pushOne = async (id, bundle, curSha) => {
          let r = await ctx.cloud.pushGame(bundle, curSha);
          if (r.status === 'conflict') {
            const latest = await ctx.cloud.pullGame(id, AbortSignal.timeout(8000));
            r = await ctx.cloud.pushGame(bundle, latest.sha);
          }
          if (r.status === 'ok') {
            bundle.pushedAt = bundle.savedAt;
            await ctx.db.set('bundle:' + id, bundle);
            ctx.onBundleSaved?.(id, bundle, r.sha);
            return r.sha;
          }
          throw new Error('conflict bij online opslaan van ' + (SHORT_NAME[id] || id));
        };
        try {
          const shaFrom = await pushOne(fromId, newFromBundle, fromState.sha);
          const shaTo = await pushOne(toId, newToBundle, toState.sha);
          state[fromId].sha = shaFrom;
          state[toId].sha = shaTo;
          cloudNote = ' (ook online opgeslagen)';
        } catch (e) {
          cloudNote = ' (lokaal opgeslagen, online volgt later)';
        }
      }

      // 6. Staat verversen en duidelijke bevestiging tonen
      state[fromId] = {
        bundle: newFromBundle,
        parsed: parseGbaSav(newFromBundle.sav, fromId),
        sha: state[fromId].sha,
        err: null,
      };
      state[toId] = {
        bundle: newToBundle,
        parsed: parseGbaSav(newToBundle.sav, toId),
        sha: state[toId].sha,
        err: null,
      };
      selected = null;
      const okMsg = `${res.moved.name} is verhuisd naar ${SHORT_NAME[toId]}!${cloudNote}`;
      setMsg(okMsg, 'ok');
      ctx.toast(okMsg);
      renderGrid();
      renderAction();
      await renderDownloads();
    } catch (e) {
      const errMsg = e?.message || 'Verhuizen is niet gelukt';
      setMsg(errMsg, 'err');
      ctx.toast(errMsg);
    } finally {
      busy = false;
      renderAction();
    }
  }

  function triggerDownload(bytes, filename) {
    const blob = new Blob([bytes], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function renderDownloads() {
    const box = el('kluis-downloads');
    if (!box) return;
    box.innerHTML = '';

    const gameMap = new Map();
    try {
      const keys = await ctx.db.keys();
      for (const k of keys) {
        if (typeof k === 'string' && k.startsWith('bundle:')) {
          const id = k.slice('bundle:'.length);
          const b = await ctx.db.get(k);
          if (b && ctx.savHasData(b.sav)) {
            gameMap.set(id, { id, local: b, gba: isGbaGame(id, b.sav) });
          }
        }
      }
    } catch {}

    if (ctx.cloud.on) {
      try {
        const onlineIds = await ctx.cloud.savedGames();
        for (const id of onlineIds) {
          if (!gameMap.has(id)) {
            gameMap.set(id, { id, local: null, gba: isGbaGame(id, null) });
          }
        }
      } catch {}
    }

    const items = [...gameMap.values()].sort((a, b) => {
      if (a.gba !== b.gba) return a.gba ? -1 : 1;
      const na = ctx.GAME_NAMES[a.id] || a.id;
      const nb = ctx.GAME_NAMES[b.id] || b.id;
      return na.localeCompare(nb);
    });

    if (!items.length) {
      const p = document.createElement('p');
      p.className = 'muted small';
      p.textContent = 'Nog geen saves gevonden om te downloaden.';
      box.appendChild(p);
      return;
    }

    for (const item of items) {
      const row = document.createElement('div');
      row.className = 'kluis-dl-row';

      const info = document.createElement('div');
      info.className = 'kluis-dl-info';
      const name = document.createElement('div');
      name.className = 'kluis-dl-name';
      name.textContent = ctx.GAME_NAMES[item.id] || item.id;
      const sub = document.createElement('div');
      sub.className = 'muted small';
      sub.textContent = (item.gba ? 'GBA (.sav)' : 'DS (.dsv)') +
        (item.local?.savedAt ? ` · ${ctx.clock(item.local.savedAt)}` : ' · online');
      info.append(name, sub);

      const ext = item.gba ? 'sav' : 'dsv';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn kluis-dl-btn';
      btn.textContent = `Download .${ext}`;
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          let bundle = item.local;
          if ((!bundle || !ctx.savHasData(bundle.sav)) && ctx.cloud.on) {
            const res = await ctx.cloud.pullGame(item.id, AbortSignal.timeout(10000));
            bundle = res.bundle;
          }
          if (!bundle || !ctx.savHasData(bundle.sav)) {
            ctx.toast('Geen geldige save gevonden voor ' + (ctx.GAME_NAMES[item.id] || item.id));
            return;
          }
          const finalExt = isGbaGame(item.id, bundle.sav) ? 'sav' : 'dsv';
          triggerDownload(bundle.sav, `${item.id}.${finalExt}`);
          ctx.toast(`${item.id}.${finalExt} gedownload`);
        } catch (e) {
          ctx.toast('Downloaden mislukt: ' + (e?.message || e));
        } finally {
          btn.disabled = false;
        }
      });

      row.append(info, btn);
      box.appendChild(row);
    }
  }

  function init(context) {
    ctx = context;
    if (wired || typeof document === 'undefined') return;
    wired = true;
    el('kluis-back')?.addEventListener('click', () => ctx?.showHome?.());
    el('kluis-move')?.addEventListener('click', doMove);
  }

  async function open() {
    if (!ctx) return;
    selected = null;
    setMsg('Saves laden…');
    ctx.show('kluis');
    renderAction();

    const grid = el('kluis-grid');
    if (grid) grid.innerHTML = '<div class="kluis-empty">Saves controleren…</div>';

    await Promise.all(PAIR.map(loadPairGame));
    setMsg('');
    renderGrid();
    renderAction();
    await renderDownloads();
  }

  return {
    GAME_OFFSETS,
    SECTION_LENS,
    decodeGen3,
    calcSectionChecksum,
    parseGbaMon,
    parseGbaSav,
    moveGbaMon,
    init,
    open,
  };
});
