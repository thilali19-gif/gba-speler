// In-game Missie-Gids & Live Auto-Tracker (Variant 3: Slimme Mix)
// Ondersteunt alle 4 Tarik Editions: HTFR (FireRed), HTRK (Emerald), HTHG (HeartGold), HTB2 (Black 2)
'use strict';
(function (root) {

const STORAGE_KEY = 'tarik_gids_handmatig_v1';
const memStore = Object.create(null);

/* ---------- Code-normalisatie & spelmetadata ---------- */
const CODE_ALIAS = {
  HTFR: 'HTFR', BPRE: 'HTFR', BPRJ: 'HTFR',
  HTRK: 'HTRK', BPEE: 'HTRK', BPEJ: 'HTRK',
  HTHG: 'HTHG', IPKE: 'HTHG', IPKJ: 'HTHG',
  HTB2: 'HTB2', IREO: 'HTB2', IRDO: 'HTB2',
};

const SPEL_META = {
  HTFR: { naam: 'FireRed: Tarik Edition', maxBadges: 8, systeem: 'gba' },
  HTRK: { naam: 'Emerald: Tarik Edition', maxBadges: 8, systeem: 'gba' },
  HTHG: { naam: 'HeartGold: Tarik Edition', maxBadges: 16, systeem: 'ds' },
  HTB2: { naam: 'Black 2: Tarik Edition', maxBadges: 8, systeem: 'ds' },
};

function normaliseerCode(code) {
  if (!code) return null;
  const k = String(code).trim().slice(0, 4).toUpperCase();
  return CODE_ALIAS[k] || null;
}

function heeftGids(code) {
  return !!normaliseerCode(code);
}

/* ---------- Gen 3 tekendecodering ---------- */
const GEN3_CHARS = {
  0x00: ' ', 0xAB: '!', 0xAC: '?', 0xAD: '.', 0xAE: '-', 0xB4: "'", 0xB5: '♂', 0xB6: '♀',
};
for (let i = 0; i < 26; i++) {
  GEN3_CHARS[0xBB + i] = String.fromCharCode(65 + i);
  GEN3_CHARS[0xD5 + i] = String.fromCharCode(97 + i);
}
for (let i = 0; i < 10; i++) GEN3_CHARS[0xA1 + i] = String.fromCharCode(48 + i);

function decodeGen3Naam(readU8, addr, maxLen) {
  let s = '';
  let sawEnd = false;
  for (let i = 0; i < maxLen; i++) {
    const b = readU8(addr + i);
    if (b === 0xFF) { sawEnd = true; break; }
    const ch = GEN3_CHARS[b];
    if (ch === undefined) return null;
    s += ch;
  }
  s = s.trim();
  if (!s || (!sawEnd && s.length < maxLen)) return null;
  return s;
}

/* ---------- GBA RAM-profielen (geverifieerd uit ELF + live saves) ---------- */
// Zowel HTFR (tarik-firered) als HTRK (tarik-edition) draaien op pokeemerald-expansion.
// Vanilla BPRE/BPEE staan er als fallback bij.
const GBA_PROFIELEN = {
  HTFR: [
    {
      naam: 'HTFR-expansion',
      sb2Ptr: 0x03005158,
      sb1Ptr: 0x0300515C,
      gMain: 0x03006658,
      inBattleOff: 0x439,
      battleFlags: 0x020000D4,
      flagsOff: 0x1270,
      badgeBase: 0x820,
      bagOff: 0x0560,
      bagLen: 0x2E8,
      dexCaughtInSb1: true,
      dexCaughtOff: 0x360D,
      dexBytes: 129,
      partyCountOff: 0x234,
    },
    {
      naam: 'BPRE-vanilla',
      sb2Ptr: 0x0300500C,
      sb1Ptr: 0x03005008,
      gMain: 0x030030F0,
      inBattleOff: 0x439,
      battleFlags: 0x02022B4C,
      flagsOff: 0x0EE0,
      badgeBase: 0x820,
      bagOff: 0x0310,
      bagLen: 0x240,
      dexCaughtInSb1: false,
      dexCaughtOff: 0x0028,
      dexBytes: 52,
      partyCountOff: 0x034,
    },
  ],
  HTRK: [
    {
      naam: 'HTRK-expansion',
      sb2Ptr: 0x03005058,
      sb1Ptr: 0x0300505C,
      gMain: 0x03006558,
      inBattleOff: 0x439,
      battleFlags: 0x020000D4,
      flagsOff: 0x1270,
      badgeBase: 0x867,
      bagOff: 0x0560,
      bagLen: 0x2E8,
      dexCaughtInSb1: true,
      dexCaughtOff: 0x3619,
      dexBytes: 129,
      partyCountOff: 0x234,
    },
    {
      naam: 'BPEE-vanilla',
      sb2Ptr: 0x03005D90,
      sb1Ptr: 0x03005D8C,
      gMain: 0x030022C0,
      inBattleOff: 0x439,
      battleFlags: 0x02022FEC,
      flagsOff: 0x1270,
      badgeBase: 0x867,
      bagOff: 0x0560,
      bagLen: 0x2E8,
      dexCaughtInSb1: false,
      dexCaughtOff: 0x0028,
      dexBytes: 52,
      partyCountOff: 0x234,
    },
  ],
};

// Item-IDs in pokeemerald-expansion (identiek in HTFR en HTRK)
const ITEM_MEGA_RING = 703;
const MEGA_STONE_MIN = 289; // ITEM_VENUSAURITE .. ITEM_DIANCITE
const MEGA_STONE_MAX = 335;

/* ---------- Kaartnamen voor HTFR (FRLG expansion) en HTRK (Emerald expansion) ---------- */
const KAART_NAMEN = {
  HTFR: {
    // Groep 37: steden, eilanden en routes (FRLG in pokeemerald-expansion)
    '37:0': 'Pallet Town',
    '37:1': 'Viridian City',
    '37:2': 'Pewter City',
    '37:3': 'Cerulean City',
    '37:4': 'Lavender Town',
    '37:5': 'Vermilion City',
    '37:6': 'Celadon City',
    '37:7': 'Fuchsia City',
    '37:8': 'Cinnabar Island',
    '37:9': 'Indigo Plateau',
    '37:10': 'Saffron City',
    '37:12': 'One Island',
    '37:13': 'Two Island',
    '37:14': 'Three Island',
    '37:15': 'Four Island',
    '37:16': 'Five Island',
    '37:17': 'Seven Island',
    '37:18': 'Six Island',
    '37:19': 'Route 1', '37:20': 'Route 2', '37:21': 'Route 3', '37:22': 'Route 4',
    '37:23': 'Route 5', '37:24': 'Route 6', '37:25': 'Route 7', '37:26': 'Route 8',
    '37:27': 'Route 9', '37:28': 'Route 10', '37:29': 'Route 11', '37:30': 'Route 12',
    '37:31': 'Route 13', '37:32': 'Route 14', '37:33': 'Route 15', '37:34': 'Route 16',
    '37:35': 'Route 17', '37:36': 'Route 18', '37:37': 'Route 19', '37:38': 'Route 20',
    '37:39': 'Route 21', '37:40': 'Route 21', '37:41': 'Route 22', '37:42': 'Route 23',
    '37:43': 'Route 24', '37:44': 'Route 25', '37:45': 'Kindle Road',
    // Groep 35: grotten & dungeons
    '35:72': 'Cerulean Cave 1F', '35:73': 'Cerulean Cave 2F', '35:74': 'Cerulean Cave B1F',
    '35:83': 'Seafoam Islands 1F', '35:84': 'Seafoam Islands B1F', '35:85': 'Seafoam Islands B2F',
    '35:86': 'Seafoam Islands B3F', '35:87': 'Seafoam Islands B4F',
    '35:95': 'Power Plant',
    '35:97': 'Mt. Ember', '35:101': 'Mt. Ember Top',
    // Groep 38-39: Pallet & Viridian gebouwen
    '38:0': 'Pallet Town (Huis 1F)', '38:1': 'Pallet Town (Huis 2F)', '38:3': "Prof. Oak's Lab",
    '39:1': 'Viridian Gym', '39:3': 'Viridian Poké Mart', '39:4': 'Viridian Pokémon Center',
    // Vanilla FRLG fallback (groep 3)
    '3:0': 'Pallet Town', '3:1': 'Viridian City', '3:2': 'Pewter City', '3:3': 'Cerulean City',
    '3:4': 'Lavender Town', '3:5': 'Vermilion City', '3:6': 'Celadon City', '3:7': 'Fuchsia City',
    '3:8': 'Cinnabar Island', '3:9': 'Indigo Plateau', '3:10': 'Saffron City', '3:12': 'One Island',
  },
  HTRK: {
    '0:0': 'Petalburg City', '0:1': 'Slateport City', '0:2': 'Mauville City', '0:3': 'Rustboro City',
    '0:4': 'Fortree City', '0:5': 'Lilycove City', '0:6': 'Mossdeep City', '0:7': 'Sootopolis City',
    '0:8': 'Ever Grande City', '0:9': 'Littleroot Town', '0:10': 'Oldale Town', '0:11': 'Dewford Town',
    '0:12': 'Lavaridge Town', '0:13': 'Fallarbor Town', '0:14': 'Verdanturf Town', '0:15': 'Pacifidlog Town',
    '0:16': 'Route 101', '0:17': 'Route 102', '0:18': 'Route 103', '0:19': 'Route 104',
    '0:25': 'Route 110', '0:26': 'Route 111', '0:27': 'Route 112', '0:33': 'Route 118',
    '0:34': 'Route 119', '0:35': 'Route 120', '0:36': 'Route 121', '0:46': 'Route 131',
    '24:84': 'Sky Pillar (Ingang)', '24:85': 'Sky Pillar (Top)',
    '26:0': 'Battle Frontier',
  },
};

function kaartNaam(code, groep, nummer) {
  const tabel = KAART_NAMEN[code];
  if (tabel && tabel[`${groep}:${nummer}`]) return tabel[`${groep}:${nummer}`];
  return `Kaart ${groep}:${nummer}`;
}

/* ---------- GBA geheugenlezer (werkt met E-wrapper, raw WASM-module of custom reader) ---------- */
function maakGbaLezer(emu) {
  if (!emu) return null;
  const m = emu.m || emu;

  // Pad 1: expliciete _gba_read_iwram / _gba_read_ewram op emu of m
  if (typeof m._gba_read_iwram === 'function' && typeof m._gba_read_ewram === 'function') {
    const readU8 = addr => {
      const reg = addr >>> 24;
      if (reg === 2) return m._gba_read_ewram(addr & 0x3FFFF) & 0xFF;
      if (reg === 3) return m._gba_read_iwram(addr & 0x7FFF) & 0xFF;
      return 0;
    };
    return {
      u8: readU8,
      u16: a => readU8(a) | (readU8(a + 1) << 8),
      s16: a => { const v = readU8(a) | (readU8(a + 1) << 8); return v >= 0x8000 ? v - 0x10000 : v; },
      u32: a => (readU8(a) | (readU8(a + 1) << 8) | (readU8(a + 2) << 16) | (readU8(a + 3) << 24)) >>> 0,
    };
  }

  // Pad 2: standaard mGBA WASM-core (_gs_state_save + _gs_state_ptr + HEAPU8)
  if (typeof m._gs_state_save === 'function' && typeof m._gs_state_ptr === 'function' && m.HEAPU8) {
    const sz = m._gs_state_save();
    if (!sz || sz < 0x61000) return null;
    const ptr = m._gs_state_ptr();
    const st = new Uint8Array(m.HEAPU8.buffer, ptr, sz);
    const dv = new DataView(st.buffer, st.byteOffset, st.length);
    const off = a => {
      const reg = a >>> 24;
      if (reg === 2) return 0x21000 + (a & 0x3FFFF);
      if (reg === 3) return 0x19000 + (a & 0x7FFF);
      return -1;
    };
    return {
      u8: a => { const o = off(a); return o >= 0 && o < st.length ? st[o] : 0; },
      u16: a => { const o = off(a); return o >= 0 && o + 2 <= st.length ? dv.getUint16(o, true) : 0; },
      s16: a => { const o = off(a); return o >= 0 && o + 2 <= st.length ? dv.getInt16(o, true) : 0; },
      u32: a => { const o = off(a); return o >= 0 && o + 4 <= st.length ? dv.getUint32(o, true) : 0; },
    };
  }

  return null;
}

function leesGbaStaat(code, emu) {
  const norm = normaliseerCode(code);
  const leeg = {
    geldig: false,
    trainerNaam: '',
    badges: 0,
    badgeBits: 0,
    inGevecht: false,
    kaart: null,
    flags: null,
    pokedexGevangen: null,
    dexTelling: 0,
    heeftMegaRing: false,
    heeftMegaStone: false,
  };
  if (!norm || !GBA_PROFIELEN[norm]) return leeg;

  try {
    const mem = maakGbaLezer(emu);
    if (!mem) return leeg;

    for (const p of GBA_PROFIELEN[norm]) {
      const sb2 = mem.u32(p.sb2Ptr);
      const sb1 = mem.u32(p.sb1Ptr);
      if (sb2 < 0x02000000 || sb2 > 0x0203F000 || (sb2 & 3) !== 0) continue;
      if (sb1 < 0x02000000 || sb1 > 0x0203C000 || (sb1 & 3) !== 0) continue;

      const trainerNaam = decodeGen3Naam(mem.u8, sb2, 8);
      if (!trainerNaam) continue;

      const partyCount = mem.u8(sb1 + p.partyCountOff);
      if (partyCount > 6) continue;

      const x = mem.s16(sb1 + 0x00);
      const y = mem.s16(sb1 + 0x02);
      const groep = mem.u8(sb1 + 0x04);
      const nummer = mem.u8(sb1 + 0x05);

      // Lees flags-buffer (300 bytes = 2400 flags, ruim voldoende voor 0x000..0x95F)
      const flagsBuf = new Uint8Array(300);
      const flagsAddr = sb1 + p.flagsOff;
      for (let i = 0; i < flagsBuf.length; i++) flagsBuf[i] = mem.u8(flagsAddr + i);

      const heeftFlag = id => {
        if (id < 0 || (id >> 3) >= flagsBuf.length) return false;
        return ((flagsBuf[id >> 3] >> (id & 7)) & 1) === 1;
      };

      let badgeBits = 0;
      let badges = 0;
      for (let i = 0; i < 8; i++) {
        if (heeftFlag(p.badgeBase + i)) {
          badgeBits |= (1 << i);
          badges++;
        }
      }

      // Lees Pokédex gevangen-bits
      const dexBuf = new Uint8Array(p.dexBytes);
      const dexAddr = (p.dexCaughtInSb1 ? sb1 : sb2) + p.dexCaughtOff;
      let dexTelling = 0;
      for (let i = 0; i < p.dexBytes; i++) {
        const b = mem.u8(dexAddr + i);
        dexBuf[i] = b;
        let t = b;
        while (t) { dexTelling += t & 1; t >>= 1; }
      }
      const heeftDex = species => {
        const idx = species - 1;
        if (idx < 0 || (idx >> 3) >= dexBuf.length) return false;
        return ((dexBuf[idx >> 3] >> (idx & 7)) & 1) === 1;
      };

      // Scan tas voor Mega Ring & Mega Stones
      let heeftMegaRing = false;
      let heeftMegaStone = false;
      const bagAddr = sb1 + p.bagOff;
      for (let off = 0; off + 4 <= p.bagLen; off += 4) {
        const itemId = mem.u16(bagAddr + off);
        if (itemId === ITEM_MEGA_RING) heeftMegaRing = true;
        else if (itemId >= MEGA_STONE_MIN && itemId <= MEGA_STONE_MAX) heeftMegaStone = true;
      }

      const inBattleBit = (mem.u8(p.gMain + p.inBattleOff) & 1) === 1;
      const battleType = mem.u32(p.battleFlags);
      const inGevecht = inBattleBit || (battleType !== 0 && battleType < 0x100000);

      return {
        geldig: true,
        profiel: p.naam,
        trainerNaam,
        badges,
        badgeBits,
        inGevecht,
        kaart: {
          groep,
          nummer,
          naam: kaartNaam(norm, groep, nummer),
          x,
          y,
        },
        flags: flagsBuf,
        pokedexGevangen: dexBuf,
        dexTelling,
        heeftMegaRing,
        heeftMegaStone,
        heeftFlag,
        heeftDex,
      };
    }
    return leeg;
  } catch {
    return leeg;
  }
}

/* ---------- DS RAM-lezer (veilig, crasht nooit) ---------- */
function leesDsStaat(code, emu) {
  const fallback = { geldig: false, inGevecht: false };
  const norm = normaliseerCode(code);
  if (!norm || (norm !== 'HTHG' && norm !== 'HTB2') || !emu) return fallback;

  try {
    let readRam = null;
    if (typeof emu.readRam === 'function') {
      readRam = (addr, len) => emu.readRam(addr, len);
    } else {
      const m = emu.m || emu;
      if (typeof m._ds_read_ram === 'function' && typeof m._ds_alloc === 'function' && typeof m._ds_free === 'function' && m.HEAPU8) {
        readRam = (addr, len) => {
          const p = m._ds_alloc(len);
          if (!p) return null;
          try {
            const n = m._ds_read_ram(addr >>> 0, p, len);
            if (!n) return null;
            return m.HEAPU8.slice(p, p + n);
          } finally {
            m._ds_free(p);
          }
        };
      }
    }
    if (!readRam) return fallback;

    // Controleer of het spel echt geladen is via de bewezen save-base pointer
    const ptrAddr = norm === 'HTHG' ? 0x0211186C : 0x02000024;
    const pb = readRam(ptrAddr, 4);
    if (!pb || pb.length < 4) return fallback;
    const base = new DataView(pb.buffer, pb.byteOffset, 4).getUint32(0, true);
    if (base < 0x02000000 || base >= 0x023FF000) return fallback;

    return {
      geldig: true,
      inGevecht: typeof emu.inGevecht === 'boolean' ? emu.inGevecht : false,
      basePtr: base,
    };
  } catch {
    return fallback;
  }
}

/* ---------- Live mini-pijl berekening ---------- */
const PIJL_TEKENS = ['↑', '↗', '→', '↘', '↓', '↙', '←', '↖'];

function berekenPijl(spelerPos, doelPos) {
  if (!doelPos) {
    return { teken: '→', graden: 90, stappen: null, dx: 0, dy: 0, opZelfdeKaart: false, label: '→ Volgende doel' };
  }
  const doelLabel = doelPos.naam || doelPos.locatie || 'Doel';
  const fallbackGraden = typeof doelPos.richtingGraden === 'number'
    ? (((doelPos.richtingGraden % 360) + 360) % 360)
    : 90;
  const fallbackTeken = PIJL_TEKENS[Math.round(fallbackGraden / 45) % 8];
  if (!spelerPos || typeof spelerPos.x !== 'number' || typeof spelerPos.y !== 'number') {
    return { teken: fallbackTeken, graden: fallbackGraden, stappen: null, dx: 0, dy: 0, opZelfdeKaart: false, label: `${fallbackTeken} ${doelLabel}` };
  }

  const opZelfdeKaart = spelerPos.groep === doelPos.groep && spelerPos.nummer === doelPos.nummer;
  if (!opZelfdeKaart) {
    return { teken: fallbackTeken, graden: fallbackGraden, stappen: null, dx: 0, dy: 0, opZelfdeKaart: false, label: `${fallbackTeken} ${doelLabel}` };
  }

  const dx = (doelPos.x | 0) - (spelerPos.x | 0);
  const dy = (doelPos.y | 0) - (spelerPos.y | 0);
  const stappen = Math.abs(dx) + Math.abs(dy);

  if (stappen <= 1) {
    return { teken: '★', graden: 0, stappen, dx, dy, opZelfdeKaart: true, label: 'Je bent er! ★' };
  }

  // 0 = noord (dy < 0), 90 = oost (dx > 0), 180 = zuid (dy > 0), 270 = west (dx < 0)
  const rad = Math.atan2(dx, -dy);
  const graden = Math.round(((rad * 180 / Math.PI) + 360) % 360) % 360;
  const teken = PIJL_TEKENS[Math.round(graden / 45) % 8];
  const label = `${stappen} stappen ${teken}`;
  return { teken, graden, stappen, dx, dy, opZelfdeKaart: true, label };
}

/* ---------- Handmatige afvink-opslag ---------- */
function leesOpslag() {
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) return JSON.parse(raw) || {};
    }
  } catch {}
  return memStore;
}

function schrijfOpslag(data) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      return;
    }
  } catch {}
  if (data !== memStore) {
    for (const k of Object.keys(memStore)) delete memStore[k];
    Object.assign(memStore, data);
  }
}

function haalHandmatig(code) {
  const norm = normaliseerCode(code);
  if (!norm) return {};
  const alles = leesOpslag();
  return Object.assign({}, alles[norm] || {});
}

function zetHandmatig(code, missieId, gedaan) {
  const norm = normaliseerCode(code);
  if (!norm || !missieId) return {};
  const alles = leesOpslag();
  if (!alles[norm] || typeof alles[norm] !== 'object') alles[norm] = {};
  if (gedaan === null || gedaan === undefined) {
    delete alles[norm][missieId];
  } else {
    alles[norm][missieId] = !!gedaan;
  }
  schrijfOpslag(alles);
  return Object.assign({}, alles[norm]);
}

/* ---------- Missie-database voor alle 4 Tarik Editions ---------- */
const hasBadge = (s, nr) => !!(s && s.geldig && ((s.badgeBits >> (nr - 1)) & 1));
const hasFlag = (s, id) => !!(s && s.geldig && s.heeftFlag && s.heeftFlag(id));
const hasDex = (s, sp) => !!(s && s.geldig && s.heeftDex && s.heeftDex(sp));

const MISSIES = {
  HTFR: [
    {
      id: 'htfr_badge1', titel: 'Boulder Badge (Brock)', categorie: 'badges', locatie: 'Pewter City',
      kortHint: 'Waarheen? → Pewter City Gym (Steen-type)',
      uitleg: 'Versla Brock in Pewter City. Water- en Gras-aanvallen werken super goed.',
      doelKaart: { groep: 37, nummer: 2, x: 16, y: 17, naam: 'Pewter City' },
      check: s => hasBadge(s, 1),
    },
    {
      id: 'htfr_badge2', titel: 'Cascade Badge (Misty)', categorie: 'badges', locatie: 'Cerulean City',
      kortHint: 'Waarheen? → Cerulean City Gym (Water-type)',
      uitleg: 'Loop via Mt. Moon naar Cerulean City en versla Misty met Gras of Elektrisch.',
      doelKaart: { groep: 37, nummer: 3, x: 30, y: 20, naam: 'Cerulean City' },
      check: s => hasBadge(s, 2),
    },
    {
      id: 'htfr_badge3', titel: 'Thunder Badge (Lt. Surge)', categorie: 'badges', locatie: 'Vermilion City',
      kortHint: 'Waarheen? → Vermilion City Gym (Elektrisch-type)',
      uitleg: 'Haal eerst HM Cut op de S.S. Anne en versla daarna Lt. Surge met Grond-aanvallen.',
      doelKaart: { groep: 37, nummer: 5, x: 14, y: 20, naam: 'Vermilion City' },
      check: s => hasBadge(s, 3),
    },
    {
      id: 'htfr_badge4', titel: 'Rainbow Badge (Erika)', categorie: 'badges', locatie: 'Celadon City',
      kortHint: 'Waarheen? → Celadon City Gym (Gras-type)',
      uitleg: 'Gebruik Cut bij de struik onderaan Celadon City. Vuur en Vliegend zijn heel sterk tegen Erika.',
      doelKaart: { groep: 37, nummer: 6, x: 12, y: 27, naam: 'Celadon City' },
      check: s => hasBadge(s, 4),
    },
    {
      id: 'htfr_badge5', titel: 'Soul Badge (Koga)', categorie: 'badges', locatie: 'Fuchsia City',
      kortHint: 'Waarheen? → Fuchsia City Gym (Gif-type)',
      uitleg: 'Versla Koga in Fuchsia City met Psychisch of Grond. Haal ook HM Surf in de Safari Zone.',
      doelKaart: { groep: 37, nummer: 7, x: 7, y: 29, naam: 'Fuchsia City' },
      check: s => hasBadge(s, 5),
    },
    {
      id: 'htfr_badge6', titel: 'Marsh Badge (Sabrina)', categorie: 'badges', locatie: 'Saffron City',
      kortHint: 'Waarheen? → Saffron City Gym (Psychisch-type)',
      uitleg: 'Bevrijd eerst Silph Co. van Team Rocket en versla daarna Sabrina met Duister of Geest.',
      doelKaart: { groep: 37, nummer: 10, x: 34, y: 8, naam: 'Saffron City' },
      check: s => hasBadge(s, 6),
    },
    {
      id: 'htfr_badge7', titel: 'Volcano Badge (Blaine)', categorie: 'badges', locatie: 'Cinnabar Island',
      kortHint: 'Waarheen? → Cinnabar Island Gym (Vuur-type)',
      uitleg: 'Vind de Secret Key in Pokémon Mansion en versla Blaine met Water of Grond.',
      doelKaart: { groep: 37, nummer: 8, x: 18, y: 12, naam: 'Cinnabar Island' },
      check: s => hasBadge(s, 7),
    },
    {
      id: 'htfr_badge8', titel: 'Earth Badge (Giovanni)', categorie: 'badges', locatie: 'Viridian City',
      kortHint: 'Waarheen? → Viridian City Gym (Grond-type)',
      uitleg: 'De 8e Gym in Viridian City is nu open. Water en Gras maken kort werk van Giovanni.',
      doelKaart: { groep: 37, nummer: 1, x: 36, y: 10, naam: 'Viridian City' },
      check: s => hasBadge(s, 8),
    },
    {
      id: 'htfr_champion', titel: 'Elite Four & Kanto Champion', categorie: 'verhaal', locatie: 'Indigo Plateau',
      kortHint: 'Waarheen? → Indigo Plateau (boven Victory Road)',
      uitleg: 'Versla Lorelei, Bruno, Agatha, Lance en je rivaal om Kanto Champion te worden.',
      doelKaart: { groep: 37, nummer: 9, x: 11, y: 7, naam: 'Indigo Plateau' },
      check: s => hasFlag(s, 0x82C),
    },
    {
      id: 'htfr_mega', titel: 'Mega Ring & Mega Stones ophalen', categorie: 'tarik', locatie: 'Viridian / Pewter Poké Mart',
      kortHint: 'Waarheen? → Viridian Poké Mart (gratis bovenaan!)',
      uitleg: 'In de Tarik Edition zijn de Mega Ring en Mega Stones gratis (₽0) in Viridian en Pewter Mart.',
      doelKaart: { groep: 39, nummer: 3, x: 4, y: 4, naam: 'Viridian Poké Mart' },
      check: s => !!(s && s.geldig && (s.heeftMegaRing || s.heeftMegaStone)),
    },
    {
      id: 'htfr_sevii_123', titel: 'Sevii Islands 1–3 vrijspelen', categorie: 'postgame', locatie: 'One Island',
      kortHint: 'Waarheen? → One Island (praat met Celio in het Pokémon Center)',
      uitleg: 'Ga met de boot vanaf Vermilion City naar One Island om de Sevii Islands-verhaallijn te starten.',
      doelKaart: { groep: 37, nummer: 12, x: 14, y: 12, naam: 'One Island' },
      check: s => hasFlag(s, 0x845),
    },
    {
      id: 'htfr_sevii_ruby_sapphire', titel: 'Ruby & Sapphire voor Celio vinden', categorie: 'postgame', locatie: 'Mt. Ember & Six Island',
      kortHint: 'Waarheen? → Mt. Ember (Ruby) en Dotted Hole op Six Island (Sapphire)',
      uitleg: 'Vind de Ruby op Mt. Ember en de Sapphire op Six Island en breng ze naar Celio op One Island.',
      doelKaart: { groep: 35, nummer: 97, x: 24, y: 39, naam: 'Mt. Ember' },
      check: s => hasFlag(s, 0x846) && (hasFlag(s, 0x2DD) || hasFlag(s, 0x2DC)),
    },
    {
      id: 'htfr_articuno', titel: 'Legendarische Vogel: Articuno', categorie: 'legendaries', locatie: 'Seafoam Islands B4F',
      kortHint: 'Waarheen? → Seafoam Islands (tussen Fuchsia en Cinnabar)',
      uitleg: 'Duw de stenen met Strength in de gaten om de stroming te stoppen en vang Articuno.',
      doelKaart: { groep: 35, nummer: 87, x: 9, y: 2, naam: 'Seafoam Islands B4F' },
      check: s => hasDex(s, 144) || hasFlag(s, 0x2BE) || hasFlag(s, 0x082),
    },
    {
      id: 'htfr_zapdos', titel: 'Legendarische Vogel: Zapdos', categorie: 'legendaries', locatie: 'Power Plant (Route 10)',
      kortHint: 'Waarheen? → Power Plant (Surf omlaag bij Route 10)',
      uitleg: 'Surf vanaf Route 10 langs de rivier naar de Power Plant. Zapdos staat helemaal achterin.',
      doelKaart: { groep: 35, nummer: 95, x: 5, y: 11, naam: 'Power Plant' },
      check: s => hasDex(s, 145) || hasFlag(s, 0x2BF) || hasFlag(s, 0x05D),
    },
    {
      id: 'htfr_moltres', titel: 'Legendarische Vogel: Moltres', categorie: 'legendaries', locatie: 'Mt. Ember Top (One Island)',
      kortHint: 'Waarheen? → Top van Mt. Ember (noord van One Island)',
      uitleg: 'Klim op One Island via Kindle Road naar de top van Mt. Ember om Moltres te vangen.',
      doelKaart: { groep: 35, nummer: 101, x: 9, y: 6, naam: 'Mt. Ember Top' },
      check: s => hasDex(s, 146) || hasFlag(s, 0x2BD) || hasFlag(s, 0x052),
    },
    {
      id: 'htfr_mewtwo', titel: 'Vang Mewtwo in Cerulean Cave', categorie: 'legendaries', locatie: 'Cerulean Cave B1F',
      kortHint: 'Waarheen? → Cerulean Cave (linksboven Cerulean City)',
      uitleg: 'Na de Sevii Islands gaat Cerulean Cave open. Helemaal onderin wacht Mewtwo op Lv 70.',
      doelKaart: { groep: 35, nummer: 74, x: 7, y: 13, naam: 'Cerulean Cave B1F' },
      check: s => hasDex(s, 150) || hasFlag(s, 0x2BC) || hasFlag(s, 0x081),
    },
    {
      id: 'htfr_rematch', titel: 'Gym Rematches & Sterke Elite Four', categorie: 'postgame', locatie: 'Kanto & Indigo Plateau',
      kortHint: 'Waarheen? → Indigo Plateau of Gyms voor een extra sterke rematch',
      uitleg: 'Daag de versterkte Elite Four (Smart AI) en Gyms opnieuw uit met je Mega-team!',
      doelKaart: { groep: 37, nummer: 9, x: 11, y: 7, naam: 'Indigo Plateau' },
      check: null,
    },
  ],

  HTRK: [
    {
      id: 'htrk_mega', titel: 'Mega Ring & Mega Stones ophalen', categorie: 'tarik', locatie: 'Oldale / Rustboro Poké Mart',
      kortHint: 'Waarheen? → Oldale Mart (Mega Ring) & Rustboro Mart (Mega Stones)',
      uitleg: 'Haal je gratis Mega Ring en Linking Cord in Oldale Mart, en 10 Mega Stones in Rustboro Mart.',
      doelKaart: { groep: 0, nummer: 10, x: 14, y: 7, naam: 'Oldale Town' },
      check: s => !!(s && s.geldig && (s.heeftMegaRing || s.heeftMegaStone)),
    },
    {
      id: 'htrk_badge1', titel: 'Stone Badge (Roxanne)', categorie: 'badges', locatie: 'Rustboro City',
      kortHint: 'Waarheen? → Rustboro City Gym (Steen-type)',
      uitleg: 'Versla Roxanne in Rustboro City met Water- of Gras-aanvallen.',
      doelKaart: { groep: 0, nummer: 3, x: 27, y: 19, naam: 'Rustboro City' },
      check: s => hasBadge(s, 1),
    },
    {
      id: 'htrk_badge2', titel: 'Knuckle Badge (Brawly)', categorie: 'badges', locatie: 'Dewford Town',
      kortHint: 'Waarheen? → Dewford Town Gym (Vecht-type)',
      uitleg: 'Vaar met Mr. Briney naar Dewford Town. Vliegend en Psychisch zijn sterk tegen Brawly.',
      doelKaart: { groep: 0, nummer: 11, x: 8, y: 17, naam: 'Dewford Town' },
      check: s => hasBadge(s, 2),
    },
    {
      id: 'htrk_badge3', titel: 'Dynamo Badge (Wattson)', categorie: 'badges', locatie: 'Mauville City',
      kortHint: 'Waarheen? → Mauville City Gym (Elektrisch-type)',
      uitleg: 'Versla Wattson in Mauville City. Grond-Pokémon zijn immuun voor zijn elektrische aanvallen.',
      doelKaart: { groep: 0, nummer: 2, x: 8, y: 5, naam: 'Mauville City' },
      check: s => hasBadge(s, 3),
    },
    {
      id: 'htrk_badge4', titel: 'Heat Badge (Flannery)', categorie: 'badges', locatie: 'Lavaridge Town',
      kortHint: 'Waarheen? → Lavaridge Town Gym (Vuur-type)',
      uitleg: 'Ga via Mt. Chimney naar Lavaridge Town en versla Flannery met Water of Grond.',
      doelKaart: { groep: 0, nummer: 12, x: 12, y: 11, naam: 'Lavaridge Town' },
      check: s => hasBadge(s, 4),
    },
    {
      id: 'htrk_badge5', titel: 'Balance Badge (Norman)', categorie: 'badges', locatie: 'Petalburg City',
      kortHint: 'Waarheen? → Petalburg City Gym (Normaal-type)',
      uitleg: 'Ga terug naar je vader Norman in Petalburg City. Vecht-aanvallen zijn super effectief.',
      doelKaart: { groep: 0, nummer: 0, x: 15, y: 8, naam: 'Petalburg City' },
      check: s => hasBadge(s, 5),
    },
    {
      id: 'htrk_badge6', titel: 'Feather Badge (Winona)', categorie: 'badges', locatie: 'Fortree City',
      kortHint: 'Waarheen? → Fortree City Gym (Vliegend-type)',
      uitleg: 'Haal de Devon Scope op Route 120 en versla Winona met Elektrisch of IJs.',
      doelKaart: { groep: 0, nummer: 4, x: 22, y: 10, naam: 'Fortree City' },
      check: s => hasBadge(s, 6),
    },
    {
      id: 'htrk_badge7', titel: 'Mind Badge (Tate & Liza)', categorie: 'badges', locatie: 'Mossdeep City',
      kortHint: 'Waarheen? → Mossdeep City Gym (Psychisch-dubbelgevecht)',
      uitleg: 'Neem sterke Water- of Duister-Pokémon mee voor het dubbelgevecht tegen Tate & Liza.',
      doelKaart: { groep: 0, nummer: 6, x: 38, y: 10, naam: 'Mossdeep City' },
      check: s => hasBadge(s, 7),
    },
    {
      id: 'htrk_rayquaza', titel: 'Team Aqua/Magma & Rayquaza wekken', categorie: 'verhaal', locatie: 'Sky Pillar (Route 131)',
      kortHint: 'Waarheen? → Sky Pillar (rechts van Pacifidlog Town)',
      uitleg: 'Stop Team Aqua & Magma in de Seafloor Cavern en klim naar de top van Sky Pillar voor Rayquaza.',
      doelKaart: { groep: 24, nummer: 85, x: 14, y: 6, naam: 'Sky Pillar (Top)' },
      check: s => hasDex(s, 384) || hasFlag(s, 0x1C0) || hasFlag(s, 0x305),
    },
    {
      id: 'htrk_badge8', titel: 'Rain Badge (Juan)', categorie: 'badges', locatie: 'Sootopolis City',
      kortHint: 'Waarheen? → Sootopolis City Gym (Water-type)',
      uitleg: 'Nadat Rayquaza de storm stopt gaat de laatste Gym open. Elektrisch en Gras zijn top.',
      doelKaart: { groep: 0, nummer: 7, x: 31, y: 32, naam: 'Sootopolis City' },
      check: s => hasBadge(s, 8),
    },
    {
      id: 'htrk_champion', titel: 'Elite Four & Champion Wallace', categorie: 'verhaal', locatie: 'Ever Grande City',
      kortHint: 'Waarheen? → Ever Grande City (door Victory Road)',
      uitleg: 'Versla Sidney, Phoebe, Glacia, Drake en Champion Wallace om Hoenn Champion te worden.',
      doelKaart: { groep: 0, nummer: 8, x: 18, y: 6, naam: 'Ever Grande City' },
      check: s => hasFlag(s, 0x864),
    },
    {
      id: 'htrk_frontier', titel: 'Battle Frontier verkennen', categorie: 'postgame', locatie: 'Battle Frontier',
      kortHint: 'Waarheen? → Boot vanuit Slateport of Lilycove City',
      uitleg: 'Na de Champion krijg je de S.S. Ticket en kun je de 7 Battle Frontier-torens uitdagen.',
      doelKaart: { groep: 26, nummer: 0, x: 40, y: 40, naam: 'Battle Frontier' },
      check: s => !!(s && s.geldig && s.kaart && s.kaart.groep === 26),
    },
    {
      id: 'htrk_legendaries', titel: 'Kyogre, Groudon, Regis & Latios/Latias', categorie: 'legendaries', locatie: 'Hoenn Post-game',
      kortHint: 'Waarheen? → Weather Institute (Route 119) voor Kyogre/Groudon',
      uitleg: 'Vraag op het Weather Institute waar het weer extreem is, en open de 3 Regi-grotten.',
      doelKaart: { groep: 0, nummer: 34, x: 10, y: 30, naam: 'Route 119' },
      check: s => hasDex(s, 382) || hasDex(s, 383) || hasFlag(s, 0x1BE) || hasFlag(s, 0x1BF) || hasFlag(s, 0x1BB),
    },
  ],

  HTHG: [
    {
      id: 'hthg_badge1', titel: 'Zephyr Badge (Falkner)', categorie: 'badges', locatie: 'Violet City',
      kortHint: 'Waarheen? → Violet City Gym (Vliegend-type)',
      uitleg: 'Versla Falkner in Violet City (Lv 13). Elektrisch en Steen zijn sterk tegen hem.',
      richtingGraden: 315,
      check: null,
    },
    {
      id: 'hthg_badge2', titel: 'Hive Badge (Bugsy)', categorie: 'badges', locatie: 'Azalea Town',
      kortHint: 'Waarheen? → Azalea Town Gym (Insect-type)',
      uitleg: 'Verjaag Team Rocket uit de Slowpoke Well en versla Bugsy met Vuur of Vliegend.',
      richtingGraden: 180,
      check: null,
    },
    {
      id: 'hthg_badge3', titel: 'Plain Badge (Whitney)', categorie: 'badges', locatie: 'Goldenrod City',
      kortHint: 'Waarheen? → Goldenrod City Gym (Normaal-type)',
      uitleg: 'Pas op voor Whitney\'s Miltank! Een Vecht-Pokémon helpt enorm.',
      richtingGraden: 315,
      check: null,
    },
    {
      id: 'hthg_badge4', titel: 'Fog Badge (Morty)', categorie: 'badges', locatie: 'Ecruteak City',
      kortHint: 'Waarheen? → Ecruteak City Gym (Geest-type)',
      uitleg: 'Bezoek eerst de Burned Tower en versla Morty met Duister of Geest.',
      richtingGraden: 0,
      check: null,
    },
    {
      id: 'hthg_badge5', titel: 'Storm Badge (Chuck)', categorie: 'badges', locatie: 'Cianwood City',
      kortHint: 'Waarheen? → Cianwood City Gym (Vecht-type)',
      uitleg: 'Surf vanaf Olivine City naar Cianwood, haal het medicijn voor Ampharos en versla Chuck.',
      richtingGraden: 225,
      check: null,
    },
    {
      id: 'hthg_badge6', titel: 'Mineral Badge (Jasmine)', categorie: 'badges', locatie: 'Olivine City',
      kortHint: 'Waarheen? → Olivine City Gym (Staal-type)',
      uitleg: 'Genees Ampharos in de vuurtoren en versla Jasmine met Vuur, Vecht of Grond.',
      richtingGraden: 45,
      check: null,
    },
    {
      id: 'hthg_badge7', titel: 'Glacier Badge (Pryce)', categorie: 'badges', locatie: 'Mahogany Town',
      kortHint: 'Waarheen? → Mahogany Town Gym (IJs-type)',
      uitleg: 'Help Lance bij Lake of Rage en het Team Rocket HQ, en versla daarna Pryce.',
      richtingGraden: 90,
      check: null,
    },
    {
      id: 'hthg_badge8', titel: 'Rising Badge (Clair)', categorie: 'badges', locatie: 'Blackthorn City',
      kortHint: 'Waarheen? → Blackthorn City Gym (Draak-type)',
      uitleg: 'Red eerst de Radio Tower in Goldenrod City en versla Clair (Lv 48) met IJs of Draak.',
      richtingGraden: 90,
      check: null,
    },
    {
      id: 'hthg_hooh_lugia', titel: 'Ho-Oh (Bell Tower) & Lugia (Whirl Islands)', categorie: 'legendaries', locatie: 'Ecruteak City / Whirl Islands',
      kortHint: 'Waarheen? → Bell Tower in Ecruteak City (Ho-Oh)',
      uitleg: 'Versla de Kimono Girls voor de Clear Bell en klim de Bell Tower op voor Ho-Oh.',
      richtingGraden: 0,
      check: null,
    },
    {
      id: 'hthg_league', titel: 'Pokémon League (Elite Four & Lance)', categorie: 'verhaal', locatie: 'Indigo Plateau',
      kortHint: 'Waarheen? → Indigo Plateau (oost van New Bark Town)',
      uitleg: 'Versla de Elite Four en Champion Lance (Lv 57–62). IJs-aanvallen zijn goud waard!',
      richtingGraden: 90,
      check: null,
    },
    {
      id: 'hthg_kanto', titel: 'Alle 8 Kanto Badges verzamelen', categorie: 'postgame', locatie: 'Kanto (S.S. Aqua)',
      kortHint: 'Waarheen? → Boot vanuit Olivine City naar Vermilion City',
      uitleg: 'Reis naar Kanto en versla alle 8 Kanto Gym Leaders (Lt. Surge t/m Blue).',
      richtingGraden: 90,
      check: null,
    },
    {
      id: 'hthg_red', titel: 'Eindbaas Red verslaan op Mt. Silver', categorie: 'postgame', locatie: 'Mt. Silver (Top)',
      kortHint: 'Waarheen? → Mt. Silver (west van Route 28, na 16 badges)',
      uitleg: 'Met alle 16 badges mag je Mt. Silver op. Bovenop wacht de ultieme strijd tegen Red.',
      richtingGraden: 270,
      check: null,
    },
    {
      id: 'hthg_mewtwo_beasts', titel: 'Mewtwo & Legendarische Beesten vangen', categorie: 'legendaries', locatie: 'Cerulean Cave & Johto',
      kortHint: 'Waarheen? → Cerulean Cave (Mewtwo) & Johto-routes (Raikou/Entei/Suicune)',
      uitleg: 'Vang Mewtwo in Cerulean Cave en spoor Suicune, Raikou en Entei op.',
      richtingGraden: 315,
      check: null,
    },
  ],

  HTB2: [
    {
      id: 'htb2_badge1', titel: 'Basic Badge (Cheren)', categorie: 'badges', locatie: 'Aspertia City',
      kortHint: 'Waarheen? → Aspertia City Gym (Normaal-type)',
      uitleg: 'Train op Floccesy Ranch en versla Cheren (Lv 15) in Aspertia City.',
      richtingGraden: 0,
      check: null,
    },
    {
      id: 'htb2_badge2', titel: 'Toxic Badge (Roxie)', categorie: 'badges', locatie: 'Virbank City',
      kortHint: 'Waarheen? → Virbank City Gym (Gif-type)',
      uitleg: 'Versla Roxie in de muziekclub van Virbank City. Staal en Grond helpen goed.',
      richtingGraden: 90,
      check: null,
    },
    {
      id: 'htb2_badge3', titel: 'Insect Badge (Burgh)', categorie: 'badges', locatie: 'Castelia City',
      kortHint: 'Waarheen? → Castelia City Gym (Insect-type)',
      uitleg: 'Jaag Team Plasma uit de riolen van Castelia City en versla Burgh met Vuur of Vliegend.',
      richtingGraden: 45,
      check: null,
    },
    {
      id: 'htb2_badge4', titel: 'Bolt Badge (Elesa)', categorie: 'badges', locatie: 'Nimbasa City',
      kortHint: 'Waarheen? → Nimbasa City Gym (Elektrisch-type)',
      uitleg: 'Neem een Grond-Pokémon uit Desert Resort mee om Elesa makkelijk te verslaan.',
      richtingGraden: 0,
      check: null,
    },
    {
      id: 'htb2_badge5', titel: 'Quake Badge (Clay)', categorie: 'badges', locatie: 'Driftveil City',
      kortHint: 'Waarheen? → Driftveil City Gym (Grond-type)',
      uitleg: 'Versla Clay in Driftveil City met Water-, Gras- of IJs-aanvallen.',
      richtingGraden: 270,
      check: null,
    },
    {
      id: 'htb2_badge6', titel: 'Jet Badge (Skyla)', categorie: 'badges', locatie: 'Mistralton City',
      kortHint: 'Waarheen? → Mistralton City Gym (Vliegend-type)',
      uitleg: 'Ga door Chargestone Cave naar Mistralton City en versla Skyla met Elektrisch of IJs.',
      richtingGraden: 315,
      check: null,
    },
    {
      id: 'htb2_badge7', titel: 'Legend Badge (Drayden)', categorie: 'badges', locatie: 'Opelucid City',
      kortHint: 'Waarheen? → Opelucid City Gym (Draak-type)',
      uitleg: 'Versla Drayden in Opelucid City met IJs- of Draak-aanvallen.',
      richtingGraden: 45,
      check: null,
    },
    {
      id: 'htb2_badge8', titel: 'Wave Badge (Marlon)', categorie: 'badges', locatie: 'Humilau City',
      kortHint: 'Waarheen? → Humilau City Gym (Water-type)',
      uitleg: 'Ga via Marine Tube naar Humilau City en versla Marlon (Lv 55) met Gras of Elektrisch.',
      richtingGraden: 90,
      check: null,
    },
    {
      id: 'htb2_plasma_kyurem', titel: 'Team Plasma, Colress & Kyurem stoppen', categorie: 'verhaal', locatie: 'Giant Chasm',
      kortHint: 'Waarheen? → Plasma Frigate & Giant Chasm',
      uitleg: 'Versla Colress op het schip en stop Ghetsis en Black Kyurem in de Giant Chasm.',
      richtingGraden: 315,
      check: null,
    },
    {
      id: 'htb2_league', titel: 'Pokémon League (Elite Four & Champion Iris)', categorie: 'verhaal', locatie: 'Unova Pokémon League',
      kortHint: 'Waarheen? → Pokémon League (boven Victory Road)',
      uitleg: 'Versla de 4 Elite Four-leden (Lv 60–62) en Champion Iris (Lv 62–64).',
      richtingGraden: 0,
      check: null,
    },
    {
      id: 'htb2_postgame_n', titel: 'N uitdagen & Zekrom / Kyurem vangen', categorie: 'postgame', locatie: "N's Castle & Dragonspiral Tower",
      kortHint: 'Waarheen? → Victory Road (Zoroark volgen naar N\'s Castle)',
      uitleg: 'Versla N voor de Dark Stone, wek Zekrom in Dragonspiral Tower en vang daarna Kyurem.',
      richtingGraden: 0,
      check: null,
    },
    {
      id: 'htb2_tower_legendaries', titel: 'Black Tower & Legendarische Pokémon', categorie: 'legendaries', locatie: 'Black City & Unova',
      kortHint: 'Waarheen? → Black Tower (Black City) & Strange House / Dreamyard',
      uitleg: 'Versla Benga in Black Tower voor een Shiny Gible en vang Latios, Cresselia en de Regis.',
      richtingGraden: 135,
      check: null,
    },
  ],
};

function missiesVoor(code) {
  const norm = normaliseerCode(code);
  if (!norm || !MISSIES[norm]) return [];
  return MISSIES[norm].map(m => ({ ...m }));
}

/* ---------- Hoofdfunctie: leesVoortgang ---------- */
function leesVoortgang({ code, isDS, emu, teamData } = {}) {
  const norm = normaliseerCode(code);
  if (!norm || !SPEL_META[norm]) return null;

  const meta = SPEL_META[norm];
  const systeemIsDS = isDS !== undefined ? !!isDS : meta.systeem === 'ds';
  const gbaStaat = !systeemIsDS && emu ? leesGbaStaat(norm, emu) : null;
  const dsStaat = systeemIsDS && emu ? leesDsStaat(norm, emu) : null;
  const liveGba = !!(gbaStaat && gbaStaat.geldig);
  const handmatig = haalHandmatig(norm);

  const rawMissies = MISSIES[norm] || [];
  let klaarCount = 0;
  let badges = liveGba ? gbaStaat.badges : 0;

  const evalMissies = rawMissies.map(m => {
    let autoGedaan = false;
    let automatisch = false;
    if (liveGba && typeof m.check === 'function') {
      automatisch = true;
      autoGedaan = !!m.check(gbaStaat);
    }
    // Handmatige override heeft voorrang als gebruiker expliciet heeft getikt
    const hasManual = Object.prototype.hasOwnProperty.call(handmatig, m.id);
    const gedaan = hasManual ? !!handmatig[m.id] : autoGedaan;
    if (gedaan) klaarCount++;
    return {
      id: m.id,
      titel: m.titel,
      kortHint: m.kortHint,
      uitleg: m.uitleg,
      locatie: m.locatie,
      categorie: m.categorie,
      doelKaart: m.doelKaart || null,
      richtingGraden: typeof m.richtingGraden === 'number' ? m.richtingGraden : null,
      status: gedaan ? 'klaar' : 'open',
      automatisch: automatisch && !hasManual,
    };
  });

  // Voor DS (zonder live badge-bits): tel afgevinkte badge-missies
  if (!liveGba) {
    let b = 0;
    for (const m of evalMissies) {
      if (m.categorie === 'badges' && m.status === 'klaar') b++;
      if (norm === 'HTHG' && m.id === 'hthg_kanto' && m.status === 'klaar') b += 8;
    }
    badges = Math.min(meta.maxBadges, b);
  }

  const eersteOpenIdx = evalMissies.findIndex(m => m.status !== 'klaar');
  let actief = null;
  const daarna = [];

  if (eersteOpenIdx >= 0) {
    evalMissies[eersteOpenIdx].status = 'bezig';
    const cur = evalMissies[eersteOpenIdx];
    const pijlDoel = cur.doelKaart || { locatie: cur.locatie, richtingGraden: cur.richtingGraden };
    const pijl = berekenPijl(liveGba ? gbaStaat.kaart : null, pijlDoel);
    actief = {
      id: cur.id,
      titel: cur.titel,
      kortHint: cur.kortHint,
      uitleg: cur.uitleg,
      locatie: cur.locatie,
      categorie: cur.categorie,
      doelKaart: cur.doelKaart,
      pijl,
      status: 'bezig',
      automatisch: cur.automatisch,
    };
    for (let i = eersteOpenIdx + 1; i < evalMissies.length && daarna.length < 3; i++) {
      if (evalMissies[i].status === 'open') {
        const nxt = evalMissies[i];
        daarna.push({
          id: nxt.id,
          titel: nxt.titel,
          kortHint: nxt.kortHint,
          uitleg: nxt.uitleg,
          locatie: nxt.locatie,
          categorie: nxt.categorie,
          doelKaart: nxt.doelKaart,
          status: nxt.status,
          automatisch: nxt.automatisch,
        });
      }
    }
  }

  const klaar = evalMissies
    .filter(m => m.status === 'klaar')
    .map(m => ({ id: m.id, label: m.titel }));

  const percentage = evalMissies.length ? Math.round((klaarCount / evalMissies.length) * 100) : 0;
  const inGevecht = liveGba ? !!gbaStaat.inGevecht : !!(dsStaat && dsStaat.inGevecht);

  return {
    code: norm,
    spelNaam: meta.naam,
    trainerNaam: liveGba ? gbaStaat.trainerNaam : '',
    badges,
    maxBadges: meta.maxBadges,
    percentage,
    inGevecht,
    liveGba,
    kaart: liveGba ? gbaStaat.kaart : null,
    actief,
    daarna,
    klaar,
    missies: evalMissies.map(m => ({
      id: m.id,
      titel: m.titel,
      kortHint: m.kortHint,
      uitleg: m.uitleg,
      locatie: m.locatie,
      categorie: m.categorie,
      status: m.status,
      automatisch: m.automatisch,
    })),
  };
}

/* ---------- Zichtbare Navigatie-Lichtlijn (v24) ---------- */
function berekenLichtlijn(voortgang, opts = {}) {
  const breedte = Number(opts.breedte) > 0 ? Number(opts.breedte) : 240;
  const hoogte = Number(opts.hoogte) > 0 ? Number(opts.hoogte) : 160;
  if (!voortgang || !voortgang.actief) return { zichtbaar: false, reden: 'geen-doel' };
  if (voortgang.inGevecht === true) return { zichtbaar: false, reden: 'gevecht' };

  const pijl = voortgang.actief.pijl || berekenPijl(voortgang.kaart || null, voortgang.actief.doelKaart || { locatie: voortgang.actief.locatie });
  const startX = breedte * 0.5;
  const startY = hoogte * 0.5;
  const pad = Math.max(12, Math.min(breedte, hoogte) * 0.08);
  const maxX = breedte - pad;
  const maxY = hoogte - pad;

  let endX = startX;
  let endY = startY;
  let inBeeld = false;
  let doelRing = false;
  let graden = typeof pijl.graden === 'number' ? pijl.graden : 90;

  if (pijl.opZelfdeKaart && typeof pijl.dx === 'number' && typeof pijl.dy === 'number') {
    // GBA scherm is 15 × 10 tiles (240×160 px, 16px per tile)
    const tileW = breedte / 15;
    const tileH = hoogte / 10;
    const rawX = startX + pijl.dx * tileW;
    const rawY = startY + pijl.dy * tileH;
    if (rawX >= pad && rawX <= maxX && rawY >= pad && rawY <= maxY) {
      endX = rawX;
      endY = rawY;
      inBeeld = true;
      doelRing = true;
    } else {
      const vx = rawX - startX;
      const vy = rawY - startY;
      const tx = vx > 0 ? (maxX - startX) / vx : (vx < 0 ? (pad - startX) / vx : Infinity);
      const ty = vy > 0 ? (maxY - startY) / vy : (vy < 0 ? (pad - startY) / vy : Infinity);
      const t = Math.min(tx, ty);
      endX = startX + vx * t;
      endY = startY + vy * t;
    }
  } else {
    const rad = (graden * Math.PI) / 180;
    const vx = Math.sin(rad);
    const vy = -Math.cos(rad);
    const tx = vx > 0.0001 ? (maxX - startX) / vx : (vx < -0.0001 ? (pad - startX) / vx : Infinity);
    const ty = vy > 0.0001 ? (maxY - startY) / vy : (vy < -0.0001 ? (pad - startY) / vy : Infinity);
    const t = Math.min(tx, ty) * 0.82;
    endX = startX + vx * t;
    endY = startY + vy * t;
  }

  return {
    zichtbaar: true,
    startX,
    startY,
    endX,
    endY,
    graden,
    teken: pijl.teken || '→',
    opZelfdeKaart: !!pijl.opZelfdeKaart,
    inBeeld,
    doelRing,
    stappen: typeof pijl.stappen === 'number' ? pijl.stappen : null,
  };
}

function tekenLichtlijn(canvas, voortgang, tijdMs = 0, opts = {}) {
  if (!canvas || typeof canvas.getContext !== 'function') return false;
  const ctx = canvas.getContext('2d');
  if (!ctx) return false;
  const W = canvas.width || 0;
  const H = canvas.height || 0;
  ctx.clearRect(0, 0, W, H);

  if (opts.aan === false || W <= 0 || H <= 0) return false;
  const lijn = berekenLichtlijn(voortgang, { breedte: W, hoogte: H });
  if (!lijn.zichtbaar) return false;

  const reduced = opts.reducedMotion !== undefined
    ? !!opts.reducedMotion
    : (typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);

  const s = Math.max(1, Math.min(W, H) / 180);
  const dx = lijn.endX - lijn.startX;
  const dy = lijn.endY - lijn.startY;
  const dist = Math.hypot(dx, dy);

  ctx.save();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;

  // Strakke, subtiele stippellijn vanaf net naast de speler richting het doel (zonder neon-glow)
  const startOff = Math.min(11 * s, dist * 0.35);
  const dashOffset = reduced ? 0 : -((Number(tijdMs || 0) * 0.018 * s) % (12 * s));
  if (dist > 10 * s) {
    const ux = dx / dist;
    const uy = dy / dist;
    const sx = lijn.startX + ux * startOff;
    const sy = lijn.startY + uy * startOff;
    const ex = lijn.doelRing ? lijn.endX - ux * (9 * s) : lijn.endX;
    const ey = lijn.doelRing ? lijn.endY - uy * (9 * s) : lijn.endY;

    // Subtiele donkere contrast-onderlaag zodat de lijn op lichte maps scherp blijft zonder glow
    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.strokeStyle = 'rgba(12, 12, 15, 0.42)';
    ctx.lineWidth = 3.2 * s;
    ctx.lineCap = 'round';
    ctx.setLineDash([5 * s, 7 * s]);
    ctx.lineDashOffset = dashOffset;
    ctx.stroke();

    const grad = ctx.createLinearGradient(sx, sy, ex, ey);
    grad.addColorStop(0, 'rgba(245, 197, 66, 0.32)');
    grad.addColorStop(0.5, 'rgba(245, 197, 66, 0.78)');
    grad.addColorStop(1, 'rgba(245, 197, 66, 0.94)');

    ctx.beginPath();
    ctx.moveTo(sx, sy);
    ctx.lineTo(ex, ey);
    ctx.strokeStyle = grad;
    ctx.lineWidth = 1.9 * s;
    ctx.lineCap = 'round';
    ctx.setLineDash([5 * s, 7 * s]);
    ctx.lineDashOffset = dashOffset;
    ctx.stroke();
    ctx.setLineDash([]);

    // Verfijnd pijlpuntje aan het uiteinde als het doel buiten beeld ligt
    if (!lijn.doelRing) {
      const ang = Math.atan2(dy, dx);
      const head = 6 * s;
      const x1 = lijn.endX - Math.cos(ang - 0.52) * head;
      const y1 = lijn.endY - Math.sin(ang - 0.52) * head;
      const x2 = lijn.endX - Math.cos(ang + 0.52) * head;
      const y2 = lijn.endY - Math.sin(ang + 0.52) * head;

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(lijn.endX, lijn.endY);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = 'rgba(12, 12, 15, 0.42)';
      ctx.lineWidth = 3.2 * s;
      ctx.lineJoin = 'round';
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(lijn.endX, lijn.endY);
      ctx.lineTo(x2, y2);
      ctx.strokeStyle = 'rgba(245, 197, 66, 0.94)';
      ctx.lineWidth = 1.9 * s;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
  }

  // Rustig, verfijnd eindpunt wanneer het doel in beeld is (geen pulserende animatie)
  if (lijn.doelRing) {
    const rOuter = 7 * s;

    ctx.beginPath();
    ctx.arc(lijn.endX, lijn.endY, rOuter, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(12, 12, 15, 0.42)';
    ctx.lineWidth = 3.1 * s;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(lijn.endX, lijn.endY, rOuter, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(245, 197, 66, 0.88)';
    ctx.lineWidth = 1.8 * s;
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(lijn.endX, lijn.endY, 2.4 * s, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(245, 197, 66, 0.95)';
    ctx.fill();
  }

  ctx.restore();
  return true;
}

const Gids = {
  heeftGids,
  normaliseerCode,
  missiesVoor,
  berekenPijl,
  berekenLichtlijn,
  tekenLichtlijn,
  leesGbaStaat,
  leesDsStaat,
  zetHandmatig,
  haalHandmatig,
  leesVoortgang,
};

if (typeof globalThis !== 'undefined') globalThis.Gids = Gids;
if (root && typeof root === 'object') root.Gids = Gids;
if (typeof module !== 'undefined' && module.exports) module.exports = Gids;

})(typeof window !== 'undefined' ? window : globalThis);
