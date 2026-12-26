// Geautomatiseerde eind-tot-eind test voor de Pokémon Kluis (docs/kluis.js).
// Test echte FireRed- en Emerald-saves, bidirectionele verhuizingen, echte mGBA cold-boot
// verificatie (zonder savestate) en alle veiligheidsregels.
// Draaien: node tests/pokemon_kluis.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';

const require = createRequire(import.meta.url);
const ROOT = new URL('..', import.meta.url).pathname;

const kluis = require('../docs/kluis.js');
const GbaCore = require('../docs/gba-core.js');

const {
  decodeGen3,
  calcSectionChecksum,
  parseGbaMon,
  parseGbaSav,
  moveGbaMon,
} = kluis;

// Gen 3 sectie-datagroottes (secties 0..13) volgens Pokémon FireRed / Emerald save-indeling
const SECTION_SIZES = [
  3884, 3968, 3968, 3968, 3848, 3968, 3968,
  3968, 3968, 3968, 3968, 3968, 3968, 2000,
];
const GEN3_SIG = 0x08012025;

// Libretro joypad bitmask (identiek aan docs/app.js)
const BIT = {
  B: 1 << 0,
  Y: 1 << 1,
  SELECT: 1 << 2,
  START: 1 << 3,
  UP: 1 << 4,
  DOWN: 1 << 5,
  LEFT: 1 << 6,
  RIGHT: 1 << 7,
  A: 1 << 8,
  X: 1 << 9,
  L: 1 << 10,
  R: 1 << 11,
};

// mGBA savestate EWRAM-offset en live party-adressen (identiek aan docs/extra.js)
const gbaOff = a => (a >>> 24 === 2 ? 0x21000 + (a & 0x3FFFF) : 0x19000 + (a & 0x7FFF));
const GBA_RAM = {
  BPRE: { count: 0x02024029, party: 0x02024284 },
  BPEE: { count: 0x020244E9, party: 0x020244EC },
};
const PARTY_SEC1_OFF = {
  BPRE: { count: 0x0034, party: 0x0038 },
  BPEE: { count: 0x0234, party: 0x0238 },
};

/* ---------- test-runner met pass/fail teller ---------- */
let passed = 0;
let failed = 0;

async function test(naam, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✓ ${naam}`);
  } catch (err) {
    failed++;
    console.error(`  ✗ ${naam}`);
    console.error(`    ${err?.stack || err}`);
  }
}

/* ---------- helpers ---------- */
function unpackGsp1Sav(standPath) {
  const gzBytes = readFileSync(standPath);
  const raw = new Uint8Array(gunzipSync(gzBytes));
  const magic = String.fromCharCode(raw[0], raw[1], raw[2], raw[3]);
  assert.equal(magic, 'GSP1', `Ongeldige GSP1-header in ${standPath}: ${magic}`);
  const dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const headLen = dv.getUint32(4, true);
  const head = JSON.parse(new TextDecoder().decode(raw.subarray(8, 8 + headLen)));
  const savStart = 8 + headLen;
  return raw.slice(savStart, savStart + head.savLen);
}

function assertAllSectionChecksumsValid(sav, parsed, label) {
  const dv = new DataView(sav.buffer, sav.byteOffset, sav.byteLength);
  assert.ok(parsed.slot === 0 || parsed.slot === 1, `${label}: geldige slot verwacht (0 of 1), kreeg ${parsed.slot}`);
  const slotBase = parsed.slot * 14 * 0x1000;
  const seen = new Set();

  for (let i = 0; i < 14; i++) {
    const off = slotBase + i * 0x1000;
    const secId = dv.getUint16(off + 0x0FF4, true);
    const storedCk = dv.getUint16(off + 0x0FF6, true);
    const sig = dv.getUint32(off + 0x0FF8, true);

    assert.equal(sig, GEN3_SIG, `${label}: sector ${i} heeft ongeldige signature 0x${sig.toString(16)}`);
    assert.ok(secId >= 0 && secId < 14, `${label}: sector ${i} heeft ongeldige sectionId ${secId}`);
    assert.ok(!seen.has(secId), `${label}: dubbele sectionId ${secId}`);
    seen.add(secId);

    const expectedCk = calcSectionChecksum(sav, off, SECTION_SIZES[secId]);
    assert.equal(
      storedCk,
      expectedCk,
      `${label}: sectie ${secId} checksum fout (opgeslagen 0x${storedCk.toString(16)}, berekend 0x${expectedCk.toString(16)})`,
    );

    if (parsed.sectionOffsets) {
      assert.equal(
        parsed.sectionOffsets[secId],
        off,
        `${label}: sectionOffsets[${secId}] verwacht 0x${off.toString(16)}, kreeg 0x${parsed.sectionOffsets[secId]?.toString(16)}`,
      );
    }
  }
  assert.equal(seen.size, 14, `${label}: alle 14 secties moeten aanwezig zijn`);
}

function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function patchSection1(sav, gameId, mutator) {
  const copy = new Uint8Array(sav);
  const parsed = parseGbaSav(copy, gameId);
  const sec1Off = parsed.sectionOffsets[1];
  assert.equal(typeof sec1Off, 'number', `sectionOffsets[1] ontbreekt voor ${gameId}`);

  const offsets = PARTY_SEC1_OFF[gameId];
  mutator(copy, sec1Off, offsets);

  // Herbereken sectie-1 checksum zodat de save zelf 100% geldig blijft
  const ck = calcSectionChecksum(copy, sec1Off, SECTION_SIZES[1]);
  const dv = new DataView(copy.buffer, copy.byteOffset, copy.byteLength);
  dv.setUint16(sec1Off + 0x0FF6, ck, true);
  return copy;
}

async function generateEmeraldSav() {
  const M = await GbaCore({ locateFile: f => new URL('../docs/' + f, import.meta.url).pathname });
  const rom = readFileSync(ROOT + 'test-data/emerald.gba');
  const st = readFileSync(ROOT + 'proef/data/slateport.st');

  const rp = M._gs_alloc(rom.length);
  M.HEAPU8.set(rom, rp);
  assert.equal(M._gs_load(rp, rom.length), 1, 'Emerald ROM laden mislukt');

  const sp = M._gs_alloc(st.length);
  M.HEAPU8.set(st, sp);
  assert.equal(M._gs_state_load(sp, st.length), 1, 'slateport.st laden mislukt');
  M._gs_free(sp);

  const step = (mask, hold, wait) => {
    M._gs_set_joy(mask);
    for (let i = 0; i < hold; i++) M._gs_run();
    M._gs_set_joy(0);
    for (let i = 0; i < wait; i++) M._gs_run();
  };

  // Startmenu openen -> 3x omhoog (EXIT -> OPTION -> SAVE) -> A -> YES -> opslaan
  step(BIT.START, 6, 30);
  step(BIT.UP, 6, 15);
  step(BIT.UP, 6, 15);
  step(BIT.UP, 6, 15);
  step(BIT.A, 6, 60);
  step(BIT.A, 6, 60);
  step(BIT.A, 6, 300);
  step(BIT.A, 6, 120);

  const sz = M._gs_sav_size();
  assert.equal(sz, 131072, `Emerald .sav grootte verwacht 131072, kreeg ${sz}`);
  return new Uint8Array(M.HEAPU8.slice(M._gs_sav(), M._gs_sav() + sz));
}

async function coldBootAndReadRamParty(romPath, savBytes, gameId) {
  const cfg = GBA_RAM[gameId];
  assert.ok(cfg, `Onbekende gameId voor mGBA boot: ${gameId}`);

  const M = await GbaCore({ locateFile: f => new URL('../docs/' + f, import.meta.url).pathname });
  const rom = readFileSync(romPath);
  const rp = M._gs_alloc(rom.length);
  M.HEAPU8.set(rom, rp);
  assert.equal(M._gs_load(rp, rom.length), 1, `ROM laden mislukt: ${romPath}`);

  // Laad alléén de .sav (geen savestate!)
  M.HEAPU8.set(savBytes.subarray(0, M._gs_sav_cap()), M._gs_sav());

  // Druk met korte START/A-pulses door intro, titelscherm en Continue heen
  for (let round = 0; round < 40; round++) {
    const btn = round % 3 === 0 ? BIT.START : BIT.A;
    M._gs_set_joy(btn);
    for (let i = 0; i < 6; i++) M._gs_run();
    M._gs_set_joy(0);
    for (let i = 0; i < 24; i++) M._gs_run();

    const sz = M._gs_state_save();
    if (!sz) continue;
    const st = new Uint8Array(M.HEAPU8.buffer, M._gs_state_ptr(), sz);
    const cnt = st[gbaOff(cfg.count)];
    if (cnt < 1 || cnt > 6) continue;

    const dv = new DataView(st.buffer, st.byteOffset, st.length);
    const base = gbaOff(cfg.party);
    const party = [];
    let valid = true;

    for (let i = 0; i < cnt; i++) {
      const o = base + i * 100;
      const mon = parseGbaMon(st, o);
      const level = st[o + 84];
      const hp = dv.getUint16(o + 86, true);
      const maxHp = dv.getUint16(o + 88, true);
      if (level < 1 || level > 100 || maxHp < 1 || maxHp > 999 || hp > maxHp || !mon.checksumOk) {
        valid = false;
        break;
      }
      party.push({
        name: decodeGen3(st, o + 8, 10),
        level,
        hp,
        maxHp,
        species: mon.species,
        checksumOk: mon.checksumOk,
      });
    }

    if (valid && party.length === cnt) {
      return { loaded: true, round, count: cnt, party };
    }
  }

  return { loaded: false, round: -1, count: 0, party: [] };
}

/* ---------- gedeelde testdata ---------- */
const fireredSav = new Uint8Array(readFileSync(ROOT + 'test-data/firered.sav'));
const fireredUitSav = unpackGsp1Sav(ROOT + 'test-data/backup-save-13dec/BPRE-uitgespeeld.stand');
let emeraldSav = null;
let movedFrSav = null;
let movedEmSav = null;

console.log('\n=== Pokémon Kluis — geautomatiseerde test ===\n');

/* =========================================================================
 * 1. Exacte .sav parsing op echte FireRed-saves
 * ========================================================================= */
console.log('1. Exacte .sav parsing op echte FireRed-saves');

await test('test-data/firered.sav: 6 Pokémon, trainer Takkie, 14/14 sectie-checksums & 6/6 Pokémon-checksums', () => {
  const res = parseGbaSav(fireredSav, 'BPRE');
  assert.equal(res.gameId, 'BPRE');
  assert.equal(res.trainer.toLowerCase(), 'takkie', `Verwacht trainer Takkie, kreeg "${res.trainer}"`);
  assert.equal(res.teamCount, 6);
  assert.equal(res.team.length, 6);

  assertAllSectionChecksumsValid(fireredSav, res, 'firered.sav');

  const expected = [
    ['Charizard', 62],
    ['Blastoise', 60],
    ['Venusaur', 50],
    ['Raichu', 50],
    ['Gengar', 50],
    ['Mew', 29],
  ];
  for (let i = 0; i < expected.length; i++) {
    const mon = res.team[i];
    assert.equal(mon.name, expected[i][0], `Slot ${i}: verwacht ${expected[i][0]}, kreeg ${mon.name}`);
    assert.equal(mon.level, expected[i][1], `Slot ${i} (${mon.name}): verwacht Lv${expected[i][1]}, kreeg Lv${mon.level}`);
    assert.equal(mon.checksumOk, true, `Slot ${i} (${mon.name}): checksumOk moet true zijn`);
    assert.equal(mon.checksum, mon.calcChecksum, `Slot ${i}: checksum !== calcChecksum`);
    assert.equal(mon.isEgg, false, `Slot ${i}: mag geen ei zijn`);
    assert.equal(mon.isBadEgg, false, `Slot ${i}: mag geen Bad Egg zijn`);
    assert.equal(mon.hasSpecies, true, `Slot ${i}: hasSpecies moet true zijn`);
    assert.ok(mon.raw instanceof Uint8Array && mon.raw.length === 100, `Slot ${i}: raw moet 100-byte Uint8Array zijn`);
  }
});

await test('BPRE-uitgespeeld.stand (GSP1): 5 Pokémon, 14/14 sectie-checksums & 5/5 Pokémon-checksums', () => {
  const res = parseGbaSav(fireredUitSav, 'BPRE');
  assert.equal(res.gameId, 'BPRE');
  assert.equal(res.teamCount, 5);
  assert.equal(res.team.length, 5);

  assertAllSectionChecksumsValid(fireredUitSav, res, 'BPRE-uitgespeeld.stand');

  const expected = [
    ['Blastoise', 100],
    ['Charizard', 100],
    ['Mew', 29],
    ['Mewtwo', 70],
    ['Zapdos', 50],
  ];
  for (let i = 0; i < expected.length; i++) {
    const mon = res.team[i];
    assert.equal(mon.name, expected[i][0], `Slot ${i}: verwacht ${expected[i][0]}, kreeg ${mon.name}`);
    assert.equal(mon.level, expected[i][1], `Slot ${i} (${mon.name}): verwacht Lv${expected[i][1]}, kreeg Lv${mon.level}`);
    assert.equal(mon.checksumOk, true, `Slot ${i} (${mon.name}): checksumOk moet true zijn`);
  }
});

/* =========================================================================
 * 2. Echte Emerald-save genereren via mGBA (docs/gba-core.js)
 * ========================================================================= */
console.log('\n2. Echte Emerald-save genereren via mGBA');

await test('Emerald (slateport.st -> Start -> SAVE): 5 Pokémon, 14/14 sectie-checksums & 5/5 Pokémon-checksums', async () => {
  emeraldSav = await generateEmeraldSav();
  const res = parseGbaSav(emeraldSav, 'BPEE');

  assert.equal(res.gameId, 'BPEE');
  assert.equal(res.teamCount, 5, `Emerald teamCount verwacht 5, kreeg ${res.teamCount}`);
  assert.equal(res.team.length, 5);
  assertAllSectionChecksumsValid(emeraldSav, res, 'Emerald gegenereerde save');

  for (let i = 0; i < res.team.length; i++) {
    const mon = res.team[i];
    assert.equal(mon.checksumOk, true, `Emerald slot ${i} (${mon.name}): checksumOk moet true zijn`);
    assert.ok(mon.level >= 1 && mon.level <= 100, `Emerald slot ${i}: ongeldig level ${mon.level}`);
    assert.ok(mon.maxHp >= 1 && mon.maxHp <= 999, `Emerald slot ${i}: ongeldige maxHp ${mon.maxHp}`);
  }
});

/* =========================================================================
 * 3. Echte verhuizing FireRed -> Emerald én terug (Emerald -> FireRed)
 * ========================================================================= */
console.log('\n3. Echte verhuizing FireRed → Emerald en terug');

await test('Verhuis Mewtwo (slot 3) van FireRed (5) naar Emerald (5) -> FireRed (4) & Emerald (6)', () => {
  assert.ok(emeraldSav, 'Emerald-save ontbreekt uit stap 2');

  const origFrSnap = new Uint8Array(fireredUitSav);
  const origEmSnap = new Uint8Array(emeraldSav);

  const res = moveGbaMon(fireredUitSav, 'BPRE', emeraldSav, 'BPEE', 3);

  assert.equal(res.moved.name, 'Mewtwo');
  assert.equal(res.moved.level, 70);
  assert.equal(res.moved.checksumOk, true);
  assert.equal(res.fromTeam.length, 4);
  assert.equal(res.toTeam.length, 6);
  assert.equal(res.toTeam[5].name, 'Mewtwo');
  assert.equal(res.toTeam[5].level, 70);
  assert.equal(res.toTeam[5].checksumOk, true);

  // Her-parse beide nieuwe saves en controleer alle 14 sectie-checksums
  const parsedFr = parseGbaSav(res.fromSav, 'BPRE');
  const parsedEm = parseGbaSav(res.toSav, 'BPEE');

  assert.equal(parsedFr.teamCount, 4);
  assert.deepEqual(
    parsedFr.team.map(m => [m.name, m.level]),
    [['Blastoise', 100], ['Charizard', 100], ['Mew', 29], ['Zapdos', 50]],
  );
  assert.ok(parsedFr.team.every(m => m.checksumOk), 'Alle FireRed Pokémon moeten checksumOk === true hebben');
  assertAllSectionChecksumsValid(res.fromSav, parsedFr, 'FireRed na verhuizing');

  assert.equal(parsedEm.teamCount, 6);
  assert.equal(parsedEm.team[5].name, 'Mewtwo');
  assert.equal(parsedEm.team[5].level, 70);
  assert.equal(parsedEm.team[5].checksumOk, true);
  assert.ok(parsedEm.team.every(m => m.checksumOk), 'Alle Emerald Pokémon moeten checksumOk === true hebben');
  assertAllSectionChecksumsValid(res.toSav, parsedEm, 'Emerald na verhuizing');

  // Originele buffers mogen NIET gemuteerd zijn
  assert.equal(bytesEqual(fireredUitSav, origFrSnap), true, 'Originele FireRed-buffer is gemuteerd!');
  assert.equal(bytesEqual(emeraldSav, origEmSnap), true, 'Originele Emerald-buffer is gemuteerd!');

  movedFrSav = res.fromSav;
  movedEmSav = res.toSav;
});

await test('Verhuis Mewtwo (slot 5) terug van Emerald (6) naar FireRed (4) -> FireRed (5) & Emerald (5)', () => {
  assert.ok(movedFrSav && movedEmSav, 'Aangepaste saves ontbreken uit vorige stap');

  const snapFr = new Uint8Array(movedFrSav);
  const snapEm = new Uint8Array(movedEmSav);

  const back = moveGbaMon(movedEmSav, 'BPEE', movedFrSav, 'BPRE', 5);

  assert.equal(back.moved.name, 'Mewtwo');
  assert.equal(back.moved.level, 70);
  assert.equal(back.fromTeam.length, 5);
  assert.equal(back.toTeam.length, 5);
  assert.equal(back.toTeam[4].name, 'Mewtwo');
  assert.equal(back.toTeam[4].level, 70);
  assert.equal(back.toTeam[4].checksumOk, true);

  const parsedEmBack = parseGbaSav(back.fromSav, 'BPEE');
  const parsedFrBack = parseGbaSav(back.toSav, 'BPRE');

  assert.equal(parsedEmBack.teamCount, 5);
  assert.equal(parsedFrBack.teamCount, 5);
  assert.equal(parsedFrBack.team[4].name, 'Mewtwo');
  assert.equal(parsedFrBack.team[4].level, 70);
  assert.ok(parsedEmBack.team.every(m => m.checksumOk), 'Emerald terug: alle Pokémon checksumOk');
  assert.ok(parsedFrBack.team.every(m => m.checksumOk), 'FireRed terug: alle Pokémon checksumOk');

  assertAllSectionChecksumsValid(back.fromSav, parsedEmBack, 'Emerald na terugverhuizing');
  assertAllSectionChecksumsValid(back.toSav, parsedFrBack, 'FireRed na terugverhuizing');

  assert.equal(bytesEqual(movedFrSav, snapFr), true, 'movedFrSav-buffer is gemuteerd!');
  assert.equal(bytesEqual(movedEmSav, snapEm), true, 'movedEmSav-buffer is gemuteerd!');
});

/* =========================================================================
 * 4. Echte mGBA-boot test op de aangepaste .sav bestanden (zonder savestate)
 * ========================================================================= */
console.log('\n4. Echte mGBA cold-boot test op aangepaste .sav bestanden');

await test('FireRed cold-boot met aangepaste .sav: laadt zonder fout en toont exact 4 Pokémon in live RAM', async () => {
  assert.ok(movedFrSav, 'movedFrSav ontbreekt uit stap 3');

  const boot = await coldBootAndReadRamParty(ROOT + 'test-data/firered.gba', movedFrSav, 'BPRE');
  assert.equal(boot.loaded, true, 'FireRed kon de aangepaste .sav niet laden (mogelijk corrupted/deleted save-scherm)');
  assert.equal(boot.count, 4, `FireRed live RAM-team verwacht 4 Pokémon, kreeg ${boot.count}`);
  assert.deepEqual(
    boot.party.map(m => [m.name, m.level]),
    [['Blastoise', 100], ['Charizard', 100], ['Mew', 29], ['Zapdos', 50]],
  );
});

await test('Emerald cold-boot met aangepaste .sav: laadt zonder fout en toont exact 6 Pokémon met Mewtwo Lv70 op slot 5', async () => {
  assert.ok(movedEmSav, 'movedEmSav ontbreekt uit stap 3');

  const boot = await coldBootAndReadRamParty(ROOT + 'test-data/emerald.gba', movedEmSav, 'BPEE');
  assert.equal(boot.loaded, true, 'Emerald kon de aangepaste .sav niet laden (mogelijk corrupted/deleted save-scherm)');
  assert.equal(boot.count, 6, `Emerald live RAM-team verwacht 6 Pokémon, kreeg ${boot.count}`);
  assert.equal(boot.party[5].name, 'Mewtwo', `Emerald RAM slot 5 verwacht Mewtwo, kreeg ${boot.party[5].name}`);
  assert.equal(boot.party[5].level, 70, `Emerald RAM slot 5 verwacht Lv70, kreeg Lv${boot.party[5].level}`);
  assert.equal(boot.party[5].checksumOk, true, 'Emerald RAM slot 5 Mewtwo moet geldige checksum hebben');
});

/* =========================================================================
 * 5. Veiligheidsregels (allemaal moeten een Error gooien)
 * ========================================================================= */
console.log('\n5. Veiligheidsregels');

await test('Weigert laatste Pokémon te verhuizen (teamCount === 1)', () => {
  assert.ok(emeraldSav, 'Emerald-save ontbreekt');

  const oneMonFr = patchSection1(fireredUitSav, 'BPRE', (buf, sec1Off, off) => {
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    dv.setUint32(sec1Off + off.count, 1, true);
    // Wis slots 1..5 netjes met 0
    buf.fill(0, sec1Off + off.party + 100, sec1Off + off.party + 600);
  });

  const parsed = parseGbaSav(oneMonFr, 'BPRE');
  assert.equal(parsed.teamCount, 1, 'Voorwaarde: teamCount moet 1 zijn');
  assertAllSectionChecksumsValid(oneMonFr, parsed, 'oneMonFr');

  assert.throws(
    () => moveGbaMon(oneMonFr, 'BPRE', emeraldSav, 'BPEE', 0),
    Error,
    'Verhuizen van laatste Pokémon moet een Error gooien',
  );
});

await test('Weigert verhuizen naar een vol team (toTeam.length === 6)', () => {
  assert.ok(emeraldSav, 'Emerald-save ontbreekt');
  // test-data/firered.sav heeft al 6 Pokémon
  const parsedTo = parseGbaSav(fireredSav, 'BPRE');
  assert.equal(parsedTo.teamCount, 6, 'Voorwaarde: doelteam moet vol zijn (6)');

  assert.throws(
    () => moveGbaMon(emeraldSav, 'BPEE', fireredSav, 'BPRE', 0),
    Error,
    'Verhuizen naar een vol team (6) moet een Error gooien',
  );
});

await test('Weigert een ei te verhuizen (flags |= 4 met geldige sectie-checksum)', () => {
  assert.ok(emeraldSav, 'Emerald-save ontbreekt');

  const eggFr = patchSection1(fireredUitSav, 'BPRE', (buf, sec1Off, off) => {
    // Zet isEgg-vlag (bit 2 -> 0x04) op slot 0 (offset 0x13 binnen Pokémon-struct)
    buf[sec1Off + off.party + 0x13] |= 0x04;
  });

  const parsed = parseGbaSav(eggFr, 'BPRE');
  assert.equal(parsed.team[0].isEgg, true, 'Voorwaarde: slot 0 moet als ei herkend worden');
  assertAllSectionChecksumsValid(eggFr, parsed, 'eggFr');

  assert.throws(
    () => moveGbaMon(eggFr, 'BPRE', emeraldSav, 'BPEE', 0),
    Error,
    'Verhuizen van een ei moet een Error gooien',
  );
});

await test('Weigert Pokémon met ongeldige Pokémon-checksum (1 byte geflipt + geldige sectie-checksum)', () => {
  assert.ok(emeraldSav, 'Emerald-save ontbreekt');

  const badMonFr = patchSection1(fireredUitSav, 'BPRE', (buf, sec1Off, off) => {
    // Flip 1 byte in de 48-byte encrypted data (offset 0x20 binnen slot 0)
    buf[sec1Off + off.party + 0x20] ^= 0xFF;
  });

  const parsed = parseGbaSav(badMonFr, 'BPRE');
  assert.equal(parsed.team[0].checksumOk, false, 'Voorwaarde: slot 0 moet ongeldige Pokémon-checksum hebben');
  assertAllSectionChecksumsValid(badMonFr, parsed, 'badMonFr');

  assert.throws(
    () => moveGbaMon(badMonFr, 'BPRE', emeraldSav, 'BPEE', 0),
    Error,
    'Verhuizen van een Pokémon met kapotte checksum moet een Error gooien',
  );
});

await test('Weigert ongeldige slot-index (-1, 99 en out-of-bounds 5 bij team van 5)', () => {
  assert.ok(emeraldSav, 'Emerald-save ontbreekt');

  for (const badIdx of [-1, 99, 5]) {
    assert.throws(
      () => moveGbaMon(fireredUitSav, 'BPRE', emeraldSav, 'BPEE', badIdx),
      Error,
      `Ongeldige slot-index ${badIdx} moet een Error gooien`,
    );
  }
});

/* ---------- eindstand ---------- */
console.log(`\nResultaat: ${passed} geslaagd, ${failed} gefaald\n`);
if (failed > 0) process.exit(1);
