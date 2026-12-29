// Extra functies voor GBA/DS Speler: Live Team, Gevechtshulp (type-hulp) en Cheats-catalogus.
'use strict';
(function (root) {

/* ---------- Gen 3 tekentabel (om Pokémon-namen direct uit FireRed/Emerald te lezen) ---------- */
const GEN3_CHARS = {
  0x00: ' ', 0xAB: '!', 0xAC: '?', 0xAD: '.', 0xAE: '-', 0xB4: "'", 0xB5: '♂', 0xB6: '♀',
};
for (let i = 0; i < 26; i++) { GEN3_CHARS[0xBB + i] = String.fromCharCode(65 + i); GEN3_CHARS[0xD5 + i] = String.fromCharCode(97 + i); }
for (let i = 0; i < 10; i++) GEN3_CHARS[0xA1 + i] = String.fromCharCode(48 + i);

function decodeGen3(bytes, off, len) {
  let s = '';
  for (let i = 0; i < len; i++) {
    const b = bytes[off + i];
    if (b === 0xFF) break;
    s += GEN3_CHARS[b] ?? '';
  }
  s = s.trim();
  if (!s) return 'Pokémon';
  return s[0].toUpperCase() + s.slice(1).toLowerCase();
}

const GBA_PARTY = {
  BPRE: { party: 0x02024284, count: 0x02024029 },
  BPEE: { party: 0x020244EC, count: 0x020244E9 },
};
const gbaOff = a => (a >>> 24 === 2 ? 0x21000 + (a & 0x3FFFF) : 0x19000 + (a & 0x7FFF));

function readGbaParty(m, id) {
  const G = GBA_PARTY[id];
  if (!G || !m?._gs_state_save) return null;
  try {
    const sz = m._gs_state_save();
    if (!sz) return null;
    const st = new Uint8Array(m.HEAPU8.buffer, m._gs_state_ptr(), sz);
    const n = Math.min(6, st[gbaOff(G.count)] || 0);
    const base = gbaOff(G.party), dv = new DataView(st.buffer, st.byteOffset, st.length);
    const out = [];
    for (let i = 0; i < n; i++) {
      const o = base + i * 100;
      const level = st[o + 84], hp = dv.getUint16(o + 86, true), maxhp = dv.getUint16(o + 88, true);
      if (level < 1 || level > 100 || maxhp < 1 || maxhp > 999) continue;
      out.push({ name: decodeGen3(st, o + 8, 10), level, hp, maxhp });
    }
    return out;
  } catch { return null; }
}

/* ---------- Gen 4 & Gen 5 (DS) team-decodering ---------- */
const DS_PARTY = {
  IPKE: { gen: 4, ptr: 0x0211186C, countOff: 0xD084, partyOff: 0xD088 },
  CPUE: { gen: 4, ptr: 0x02101D2C, countOff: 0xD090, partyOff: 0xD094 },
  IREO: { gen: 5, ptr: 0x02000024, countOff: 0x19724, partyOff: 0x19728 },
  IRAJ: { gen: 5, count: 0x02234830, party: 0x02234834 },
};

const GEN4_CHARS = {
  0x0001: ' ', 0x00EE: '♂', 0x00EF: '♀', 0x01DE: ' ',
  0x01A8: ',', 0x01A9: '.', 0x01AA: '/', 0x01AB: '!', 0x01AC: '?', 0x01AD: ',', 0x01AE: '.', 0x01AF: '…',
  0x01B0: '·', 0x01B1: '/', 0x01B2: "'", 0x01B3: "'", 0x01B4: '"', 0x01B5: '"', 0x01B6: '(', 0x01B7: ')',
  0x01B8: '(', 0x01B9: ')', 0x01BA: "'", 0x01BB: '♂', 0x01BC: '♀', 0x01BD: '+', 0x01BE: '-', 0x01BF: '×',
  0x01C0: '÷', 0x01C1: '=', 0x01C2: '~', 0x01C3: ':', 0x01C4: ';', 0x01C5: '.',
};
for (let i = 0; i < 10; i++) {
  GEN4_CHARS[0x0121 + i] = String.fromCharCode(48 + i);
  GEN4_CHARS[0x00A2 + i] = String.fromCharCode(48 + i);
}
for (let i = 0; i < 26; i++) {
  GEN4_CHARS[0x012B + i] = String.fromCharCode(65 + i);
  GEN4_CHARS[0x0145 + i] = String.fromCharCode(97 + i);
  GEN4_CHARS[0x00AC + i] = String.fromCharCode(65 + i);
  GEN4_CHARS[0x00C6 + i] = String.fromCharCode(97 + i);
}

function decodeGen4(bytes, off, len = 11) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset + off, len * 2);
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = dv.getUint16(i * 2, true);
    if (c === 0xFFFF || c === 0x0000) break;
    s += GEN4_CHARS[c] ?? '';
  }
  s = s.trim();
  return s || 'Pokémon';
}

const GEN5_SPECIAL = { 0x246D: '♂', 0x246E: '♀', 0x246C: '…', 0x2467: '×', 0x2468: '÷' };

function decodeGen5(bytes, off, len = 11) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset + off, len * 2);
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = dv.getUint16(i * 2, true);
    if (c === 0xFFFF || c === 0x0000) break;
    if (GEN5_SPECIAL[c]) s += GEN5_SPECIAL[c];
    else if (c >= 0x20) s += String.fromCharCode(c);
  }
  s = s.trim();
  return s || 'Pokémon';
}

const DS_BLOCK_ORDER = [
  'ABCD', 'ABDC', 'ACBD', 'ACDB', 'ADBC', 'ADCB',
  'BACD', 'BADC', 'BCAD', 'BCDA', 'BDAC', 'BDCA',
  'CABD', 'CADB', 'CBAD', 'CBDA', 'CDAB', 'CDBA',
  'DABC', 'DACB', 'DBAC', 'DBCA', 'DCAB', 'DCBA',
];

function decryptDsMon(bytes, off, gen) {
  const stride = gen === 4 ? 236 : 220;
  if (!bytes || off < 0 || off + stride > bytes.length) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset + off, stride);
  const pid = dv.getUint32(0x00, true);
  const sanity = dv.getUint16(0x04, true);
  const checksum = dv.getUint16(0x06, true);
  if (sanity !== 0 || (pid === 0 && checksum === 0)) return null;

  const dec = new Uint8Array(128);
  const decDv = new DataView(dec.buffer);
  let seed = checksum >>> 0;
  let sum = 0;
  for (let i = 0; i < 64; i++) {
    seed = (Math.imul(0x41C64E6D, seed) + 0x6073) >>> 0;
    const w = (dv.getUint16(8 + i * 2, true) ^ (seed >>> 16)) & 0xFFFF;
    decDv.setUint16(i * 2, w, true);
    sum = (sum + w) & 0xFFFF;
  }
  if (sum !== checksum) return null;

  const order = DS_BLOCK_ORDER[((pid >>> 13) & 31) % 24];
  const offA = order.indexOf('A') * 32;
  const offC = order.indexOf('C') * 32;
  const species = decDv.getUint16(offA, true);
  const maxSpecies = gen === 4 ? 493 : 649;
  if (species < 1 || species > maxSpecies) return null;

  const bat = new Uint8Array(10);
  const batDv = new DataView(bat.buffer);
  seed = pid >>> 0;
  for (let i = 0; i < 5; i++) {
    seed = (Math.imul(0x41C64E6D, seed) + 0x6073) >>> 0;
    const w = (dv.getUint16(0x88 + i * 2, true) ^ (seed >>> 16)) & 0xFFFF;
    batDv.setUint16(i * 2, w, true);
  }
  const level = bat[4];
  const hp = batDv.getUint16(6, true);
  const maxhp = batDv.getUint16(8, true);
  if (level < 1 || level > 100 || maxhp < 1 || maxhp > 999 || hp > maxhp) return null;

  const name = gen === 4 ? decodeGen4(dec, offC, 11) : decodeGen5(dec, offC, 11);
  return { name, level, hp, maxhp, species };
}

function readDsParty(readRam, id) {
  const cfg = DS_PARTY[id];
  if (!cfg || typeof readRam !== 'function') return null;
  try {
    let countAddr, partyAddr;
    if (cfg.ptr) {
      const pb = readRam(cfg.ptr, 4);
      if (!pb || pb.length < 4) return null;
      const base = new DataView(pb.buffer, pb.byteOffset, 4).getUint32(0, true);
      if (base < 0x02000000 || base >= 0x023FF000) return [];
      countAddr = (base + cfg.countOff) >>> 0;
      partyAddr = (base + cfg.partyOff) >>> 0;
    } else {
      countAddr = cfg.count;
      partyAddr = cfg.party;
    }
    if (countAddr < 0x02000004 || countAddr >= 0x023FF000) return [];
    const hdr = readRam(countAddr - 4, 8);
    if (!hdr || hdr.length < 8) return null;
    const hdv = new DataView(hdr.buffer, hdr.byteOffset, 8);
    const maxParty = hdv.getUint32(0, true);
    const count = hdv.getUint32(4, true);
    if (maxParty !== 6 || count === 0 || count > 6) return [];
    const stride = cfg.gen === 4 ? 236 : 220;
    if (partyAddr < 0x02000000 || partyAddr + count * stride > 0x02400000) return [];
    const raw = readRam(partyAddr, count * stride);
    if (!raw || raw.length < count * stride) return null;
    const out = [];
    for (let i = 0; i < count; i++) {
      const mon = decryptDsMon(raw, i * stride, cfg.gen);
      if (mon) out.push(mon);
    }
    return out;
  } catch { return null; }
}

const escHtml = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/* ---------- Gevechtshulp: Nederlandse type-tabel (Gen 3-5) ---------- */
// [code, naam, kleur, sterkTegenDitType (2x), zwakTegenDitType (0.5x/0x)]
const TYPES = [
  ['vuur',     'Vuur',       '#e05a33', ['Water', 'Grond', 'Steen'],                 ['Vuur', 'Gras', 'IJs', 'Insect', 'Staal']],
  ['water',    'Water',      '#3b82d6', ['Gras', 'Elektrisch'],                      ['Vuur', 'Water', 'IJs', 'Staal']],
  ['gras',     'Gras',       '#3da35d', ['Vuur', 'IJs', 'Gif', 'Vliegend', 'Insect'],['Water', 'Gras', 'Elektrisch', 'Grond']],
  ['elektr',   'Elektrisch', '#d9a420', ['Grond'],                                   ['Elektrisch', 'Vliegend', 'Staal']],
  ['ijs',      'IJs',        '#4db6c7', ['Vuur', 'Vecht', 'Steen', 'Staal'],         ['IJs']],
  ['vecht',    'Vecht',      '#b84237', ['Vliegend', 'Psychisch'],                   ['Insect', 'Steen', 'Duister']],
  ['gif',      'Gif',        '#9648a8', ['Grond', 'Psychisch'],                      ['Gras', 'Vecht', 'Gif', 'Insect']],
  ['grond',    'Grond',      '#bd8f42', ['Water', 'Gras', 'IJs'],                    ['Gif', 'Steen', 'Elektrisch (0×)']],
  ['vliegend', 'Vliegend',   '#6d8be0', ['Elektrisch', 'IJs', 'Steen'],              ['Gras', 'Vecht', 'Insect', 'Grond (0×)']],
  ['psych',    'Psychisch',  '#d94b7a', ['Insect', 'Geest', 'Duister'],              ['Vecht', 'Psychisch']],
  ['insect',   'Insect',     '#829e2a', ['Vuur', 'Vliegend', 'Steen'],               ['Gras', 'Vecht', 'Grond']],
  ['steen',    'Steen',      '#9c884b', ['Water', 'Gras', 'Vecht', 'Grond', 'Staal'],['Normaal', 'Vuur', 'Gif', 'Vliegend']],
  ['geest',    'Geest',      '#645294', ['Geest', 'Duister'],                        ['Gif', 'Insect', 'Normaal (0×)', 'Vecht (0×)']],
  ['draak',    'Draak',      '#5a4bd6', ['IJs', 'Draak'],                            ['Vuur', 'Water', 'Gras', 'Elektrisch']],
  ['duister',  'Duister',    '#54463c', ['Vecht', 'Insect'],                         ['Geest', 'Duister', 'Psychisch (0×)']],
  ['staal',    'Staal',      '#7a869a', ['Vuur', 'Vecht', 'Grond'],                  ['Normaal', 'Gras', 'IJs', 'Vliegend', 'Psychisch', 'Insect', 'Steen', 'Draak', 'Staal', 'Gif (0×)']],
  ['normaal',  'Normaal',    '#8a8d96', ['Vecht'],                                   ['Geest (0×)']],
];

function initHud(el) {
  if (!el) return null;
  let picked = 'water';
  const chips = el.querySelector('#hud-types');
  const res = el.querySelector('#hud-match');
  const teamBox = el.querySelector('#hud-team');
  const teamSec = el.querySelector('#hud-team-sec');

  const renderMatch = () => {
    const t = TYPES.find(x => x[0] === picked) || TYPES[1];
    chips.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.t === picked));
    res.innerHTML = `<div class="hm-row"><span class="hm-ok">Sterk (2×):</span> ${t[3].join(', ')}</div>`
      + `<div class="hm-row"><span class="hm-no">Vermijd:</span> ${t[4].join(', ')}</div>`;
  };

  chips.innerHTML = '';
  for (const [code, naam, col] of TYPES) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tchip'; b.dataset.t = code;
    b.style.setProperty('--tc', col); b.textContent = naam;
    b.addEventListener('click', () => { picked = code; renderMatch(); });
    chips.appendChild(b);
  }
  renderMatch();

  return {
    updateTeam(E, romInfo) {
      let list = null;
      if (E?.kind === 'gba' && GBA_PARTY[romInfo?.id]) {
        list = readGbaParty(E.m, romInfo.id);
      } else if (E?.kind === 'ds' && E.readRam && DS_PARTY[romInfo?.id]) {
        list = readDsParty(E.readRam, romInfo.id);
      }
      if (list && list.length) {
        teamSec.hidden = false;
        teamBox.innerHTML = list.map(p => {
          const pct = Math.max(0, Math.min(100, Math.round(p.hp / p.maxhp * 100)));
          const cls = pct > 50 ? '' : pct > 20 ? ' mid' : ' low';
          return `<div class="hpoke"><div class="hprow"><span>${escHtml(p.name)}</span><span class="hlvl">Lv ${p.level}</span></div><div class="hbar"><div class="hfill${cls}" style="width:${pct}%"></div></div><div class="hnum">${p.hp} / ${p.maxhp} HP</div></div>`;
        }).join('');
        return;
      }
      teamSec.hidden = true;
    }
  };
}

/* ---------- Cheats-catalogus (veilige, populaire aan/uit-cheats voor ALLE spellen) ---------- */
// Elke cheat: { id, cat, label, desc, codes: ['XXXXXXXX YYYYYYYY', ...] }
const CHEAT_PRESETS = {
  BPRE: [ // Pokémon FireRed (US 1.0) + FireRed: Tarik Edition (HTFR)
    { id: 'fr_catch',  cat: 'Vangen en Shiny', label: '100% vangkans',            desc: 'Elke Poké Ball vangt meteen',            codes: ['87ACF659 707466DC', '8BB602F7 8CEB681A'] },
    { id: 'fr_shiny',  cat: 'Vangen en Shiny', label: 'Altijd Shiny Pokémon',     desc: 'Elke wilde Pokémon verschijnt als Shiny', codes: ['1670047D 04815C68', '18452A7D DDE55BCC'] },
    { id: 'fr_mball',  cat: 'Vangen en Shiny', label: 'Master Balls in PC',       desc: 'Pak Master Balls uit je eigen PC',       codes: ['82025840 0001'] },
    { id: 'fr_xp',     cat: 'Voortgang en XP', label: 'Veel sneller XP',          desc: 'Extra veel XP na elk gevecht',           codes: ['74000130 027D', '7300218C 0001', '82023D50 1388'] },
    { id: 'fr_candy',  cat: 'Voortgang en XP', label: 'Rare Candy in PC',         desc: 'Pak Rare Candy uit je eigen PC',         codes: ['82025840 0044'] },
    { id: 'fr_money',  cat: 'Voortgang en XP', label: 'Maximaal geld',            desc: 'Volle portemonnee in elke winkel',       codes: ['82025838 423F', '8202583A 000F'] },
    { id: 'fr_tms',    cat: 'Voortgang en XP', label: 'Alle TM-aanvallen',        desc: 'Alle TM-aanvallen in je tas',            codes: ['42025A2C 0121', '00010032 0004', '42025A2E 5212', '00000032 0004'] },
    { id: 'fr_egg',    cat: 'Wereld en gemak', label: 'Eieren komen meteen uit',  desc: 'Na een paar stappen komt je ei uit',     codes: ['82028E50 0001'] },
    { id: 'fr_nowild', cat: 'Wereld en gemak', label: 'Geen wilde gevechten',     desc: 'Rustig door gras lopen',                 codes: ['D41DD0CA 33A629E5', '8E883EFF 92E9660D'] },
    { id: 'fr_walk',   cat: 'Wereld en gemak', label: 'Door muren lopen',         desc: 'Overal doorheen lopen',                  codes: ['5091973D 542975F4', '78DA95DF 44018CB4', 'C472853A 022B2F9B', '8E883EFF 92E9660D'] },
  ],
  BPEE: [ // Pokémon Emerald (US) + Emerald: Tarik Edition (HTRK)
    { id: 'em_catch',  cat: 'Vangen en Shiny', label: '100% vangkans',            desc: 'Elke Poké Ball vangt meteen',            codes: ['B6C5368A 08BE8FF4', 'B8D95CFE 06ED6EA1', 'E151C402 8A229A83', '8E883EFF 92E9660D'] },
    { id: 'em_shiny',  cat: 'Vangen en Shiny', label: 'Altijd Shiny Pokémon',     desc: 'Elke wilde Pokémon verschijnt als Shiny', codes: ['F3A9A86D 4E262974', '18452A7D DDE55BCC'] },
    { id: 'em_mball',  cat: 'Vangen en Shiny', label: 'Master Balls in winkel',   desc: 'Eerste item in Poké Mart is Master Ball', codes: ['82005274 0001'] },
    { id: 'em_xp',     cat: 'Voortgang en XP', label: 'Veel sneller XP',          desc: 'Extra veel XP na elk gevecht',           codes: ['43D8AC45 0D3B349A', '3DC869E3 D39C09B2'] },
    { id: 'em_candy',  cat: 'Voortgang en XP', label: 'Rare Candy in PC',         desc: 'Pak Rare Candy uit je eigen PC',         codes: ['BFF956FA 2F9EC50D'] },
    { id: 'em_money',  cat: 'Voortgang en XP', label: 'Maximaal geld',            desc: 'Volle portemonnee in elke winkel',       codes: ['C051CCF6 975E8DA1'] },
    { id: 'em_tms',    cat: 'Voortgang en XP', label: 'Alle TM-aanvallen',        desc: 'Alle TM-aanvallen in je PC',             codes: ['C6511EC5 0F15C8E0', '4689920D 5CFF6FFE', '8631B929 014933DF', '10257B84 3365249C', 'AEA23F29 64EDD481', '166577A1 EB80A832'] },
    { id: 'em_egg',    cat: 'Wereld en gemak', label: 'Eieren komen meteen uit',  desc: 'Na een paar stappen komt je ei uit',     codes: ['F0DBE55D B58A9CE8', '5F559098 B4792671'] },
    { id: 'em_nowild', cat: 'Wereld en gemak', label: 'Geen wilde gevechten',     desc: 'Rustig door gras lopen',                 codes: ['B505DB41 6E39EA4E'] },
    { id: 'em_walk',   cat: 'Wereld en gemak', label: 'Door muren lopen',         desc: 'Overal doorheen lopen',                  codes: ['7881A409 E2026E0C', '8E883EFF 92E9660D'] },
  ],
  IPKE: [ // Pokémon HeartGold (US) + HeartGold: Tarik Edition (HTHG)
    { id: 'hg_catch',  cat: 'Vangen en Shiny', label: '100% vangkans',            desc: 'Elke Poké Ball vangt meteen',            codes: ['92246B5A 00002801', '12246B5A 00004280', 'D2000000 00000000'] },
    { id: 'hg_shiny',  cat: 'Vangen en Shiny', label: 'Altijd Shiny Pokémon',     desc: 'Elke wilde Pokémon verschijnt als Shiny', codes: ['621D1584 00000000', '0206DEFC 47004800', '0206DF00 02000001', 'E2000000 0000003C', '6800480D 490B6840', '88011808 9C0D8842', '40510C24 20074061', '04244041 940D430C', '21001C28 F06EAA0D', '4801FEA3 46C04700', '0206DF05 000000DC', '021D1584 00000000', 'D2000000 00000000'] },
    { id: 'hg_mball',  cat: 'Vangen en Shiny', label: 'Master Balls in tas',      desc: 'Druk L + R tegelijk voor Master Balls',  codes: ['94000130 FCFF0000', '62111880 00000000', 'B2111880 00000000', '00000D14 01ED0001', 'D2000000 00000000'] },
    { id: 'hg_xp2',    cat: 'Voortgang en XP', label: 'Dubbel zo snel XP',        desc: '2× ervaringspunten na elk gevecht',      codes: ['52242274 28000001', '12242274 00002802', 'D2000000 00000000'] },
    { id: 'hg_candy',  cat: 'Voortgang en XP', label: 'Rare Candy in tas',        desc: 'Druk L + R en open je tas',              codes: ['94000130 FCFF0000', 'B2111880 00000000', 'E0000B74 000000A0', '03E70032 00000000', 'D2000000 00000000'] },
    { id: 'hg_money',  cat: 'Voortgang en XP', label: 'Maximaal geld',            desc: 'Druk Select voor 999.999 geld',          codes: ['94000130 FFFB0000', '62111880 00000000', 'B2111880 00000000', '00000088 000F423F', 'D2000000 00000000'] },
    { id: 'hg_tms',    cat: 'Voortgang en XP', label: 'Elke TM kunnen leren',     desc: 'Elke Pokémon kan alle TM/HM leren',      codes: ['920722C6 0000D001', '120722C6 000046C0', 'D2000000 00000000'] },
    { id: 'hg_egg',    cat: 'Wereld en gemak', label: 'Eieren komen meteen uit',  desc: 'Na een paar stappen komt je ei uit',     codes: ['12029318 000020FE'] },
    { id: 'hg_run',    cat: 'Wereld en gemak', label: 'Sneller lopen',            desc: 'Altijd op ren-snelheid',                 codes: ['52058D38 E1A00000', '02058D38 E3A00001', 'D2000000 00000000'] },
    { id: 'hg_nowild', cat: 'Wereld en gemak', label: 'Geen wilde gevechten',     desc: 'Houd L in om toch te vechten',           codes: ['52067C44 E0000000', '02067C44 E3A00000', '94000130 FDFF0000', '02067C44 E0000000', 'D2000000 00000000'] },
    { id: 'hg_walk',   cat: 'Wereld en gemak', label: 'Door muren lopen',         desc: 'R + B = aan, L + B = uit',               codes: ['94000130 FCFD0200', '1205DAA2 00000200', 'D2000000 00000000', '94000130 FCFD0100', '1205DAA2 00001C20', 'D2000000 00000000'] },
  ],
  IREO: [ // Pokémon Black 2 (US) + Black 2: Tarik Edition (HTB2)
    { id: 'b2_catch',  cat: 'Vangen en Shiny', label: '100% vangkans',            desc: 'Elke Poké Ball vangt meteen',            codes: ['521AE230 1C04FD35', '521AF230 7820D203', '121AF230 000046C0', 'D2000000 00000000'] },
    { id: 'b2_shiny',  cat: 'Vangen en Shiny', label: 'Altijd Shiny Pokémon',     desc: 'Elke wilde ontmoeting is een Shiny',     codes: ['521A94B4 1C301C04', '021A94B8 47004800', '021A94BC 02000001', 'E2000000 00000038', '6800480B 490A6840', '88011808 9C0D8842', '40510C24 20074061', '04244041 940D430C', '21001C28 F06EAA0D', '4801FEA3 46C04700', '021A94C1 00000000', 'D2000000 00000000'] },
    { id: 'b2_mball',  cat: 'Vangen en Shiny', label: 'Master Balls in tas',      desc: 'Druk L + R tegelijk voor Master Balls',  codes: ['94000130 FCFF0000', '0221E26C 03E70001', 'D2000000 00000000'] },
    { id: 'b2_xp2',    cat: 'Voortgang en XP', label: 'Dubbel zo snel XP',        desc: '2× ervaringspunten na elk gevecht',      codes: ['521CB52C 59A8437E', '021CB52C 59A80040', 'D2000000 00000000'] },
    { id: 'b2_candy',  cat: 'Voortgang en XP', label: 'Rare Candy in tas',        desc: 'Druk L + R tegelijk voor 999 Rare Candy', codes: ['94000130 FCFF0000', '0221E884 03E70032', 'D2000000 00000000'] },
    { id: 'b2_money',  cat: 'Voortgang en XP', label: 'Maximaal geld',            desc: 'Druk Select voor 999.999 Pokédollars',   codes: ['94000130 FFFB0000', '02226084 0098967F', 'D2000000 00000000'] },
    { id: 'b2_nowild', cat: 'Wereld en gemak', label: 'Geen wilde gevechten',     desc: 'Houd L in om toch te vechten',           codes: ['521AA3D0 7D802800', '121AA3D0 0000E005', '94000130 FDFF0000', '121AA3D0 0000D005', 'D2000000 00000000'] },
    { id: 'b2_walk',   cat: 'Wereld en gemak', label: 'Door muren lopen',         desc: 'Houd R ingedrukt om door muren te gaan', codes: ['94000130 FEFF0000', '121639F4 00000200', 'D2000000 00000000', '94000130 FEFF0100', '121639F4 00001C20', 'D2000000 00000000'] },
  ],
  IRBO: [ // Pokémon Black (US)
    { id: 'b1_catch',  cat: 'Vangen en Shiny', label: '100% vangkans',            desc: 'Elke Poké Ball vangt meteen',            codes: ['521AE0B0 1C04FD35', '121AE0B0 000046C0', 'D2000000 00000000'] },
    { id: 'b1_mball',  cat: 'Vangen en Shiny', label: 'Master Balls in tas',      desc: 'Druk Select voor Master Balls',          codes: ['94000130 FFFB0000', '02233FAC 03E70001', 'D2000000 00000000'] },
    { id: 'b1_xp2',    cat: 'Voortgang en XP', label: 'Dubbel zo snel XP',        desc: '2× ervaringspunten na elk gevecht',      codes: ['521CB188 59A8437E', '021CB188 59A80040', 'D2000000 00000000'] },
    { id: 'b1_candy',  cat: 'Voortgang en XP', label: 'Rare Candy in tas',        desc: 'Druk L + R voor 999 Rare Candy',         codes: ['94000130 FCFF0000', '022345AC 03E70032', 'D2000000 00000000'] },
    { id: 'b1_money',  cat: 'Voortgang en XP', label: 'Maximaal geld',            desc: 'Druk Select voor maximaal geld',         codes: ['94000130 FFFB0000', '0223CC0C 0098967F', 'D2000000 00000000'] },
    { id: 'b1_nowild', cat: 'Wereld en gemak', label: 'Geen wilde gevechten',     desc: 'Rustig door gras lopen',                 codes: ['521AA250 7D802800', '121AA250 0000E005', 'D2000000 00000000'] },
  ],
  CPUE: [ // Pokémon Platinum (US)
    { id: 'pt_catch',  cat: 'Vangen en Shiny', label: '100% vangkans',            desc: 'Elke Poké Ball vangt meteen',            codes: ['9224A936 00002801', '1224A936 00004280', 'D2000000 00000000'] },
    { id: 'pt_shiny',  cat: 'Vangen en Shiny', label: 'Altijd Shiny Pokémon',     desc: 'Elke wilde Pokémon verschijnt als Shiny', codes: ['621BFAF0 00000000', '02073E44 47004800', '02073E48 02000001', 'E2000000 0000003C', '6800480D 490B6840', '88011808 9C0D8842', '40510C24 20074061', '04244041 940D430C', '21001C28 F074AA0D', '4801FE1B 46C04700', '02073E4D 000000E4', '021BFAF0 00000000', 'D2000000 00000000'] },
    { id: 'pt_mball',  cat: 'Vangen en Shiny', label: 'Master Balls in tas',      desc: 'Druk L + R tegelijk voor Master Balls',  codes: ['94000130 FCFF0000', 'B2101D40 00000000', 'E0000D00 0000003C', '03E70001 00000000', 'D2000000 00000000'] },
    { id: 'pt_xp2',    cat: 'Voortgang en XP', label: 'Dubbel zo snel XP',        desc: '2× ervaringspunten na gevecht',          codes: ['52243B84 28000001', '12243B84 00002802', 'D2000000 00000000'] },
    { id: 'pt_candy',  cat: 'Voortgang en XP', label: 'Rare Candy in tas',        desc: 'Druk Omhoog + L + R tegelijk',           codes: ['94000130 FCBF0000', '62101D40 00000000', 'B2101D40 00000000', 'D5000000 03840011', 'C0000000 00000025', 'D6000000 00000B60', 'D4000000 00000001', 'D2000000 00000000'] },
    { id: 'pt_money',  cat: 'Voortgang en XP', label: 'Maximaal geld',            desc: 'Druk L + R voor 999.999 geld',           codes: ['94000130 FCFF0000', '62101D40 00000000', 'B2101D40 00000000', '00000090 000F423F', 'D2000000 00000000'] },
    { id: 'pt_tms',    cat: 'Voortgang en XP', label: 'Alle TM-aanvallen',        desc: 'Druk Select + Omhoog voor alle TMs',     codes: ['94000130 FFBB0000', '62101D40 00000000', 'B2101D40 00000000', 'D5000000 00620148', 'C0000000 00000063', 'D6000000 000009A0', 'D4000000 00000001', 'D2000000 00000000'] },
    { id: 'pt_egg',    cat: 'Wereld en gemak', label: 'Eieren komen meteen uit',  desc: 'Na 1 stap komt je Pokémon-ei uit',       codes: ['E2000200 00000018', '2F047801 3F017001', '1C28D1F8 47702000', '02028394 EAFFF769', 'D2000000 00000000'] },
    { id: 'pt_nowild', cat: 'Wereld en gemak', label: 'Geen wilde gevechten',     desc: 'Rustig door gras lopen',                 codes: ['0206B2E4 E3A00000'] },
    { id: 'pt_walk',   cat: 'Wereld en gemak', label: 'Door muren lopen',         desc: 'Houd R in om door muren te gaan',        codes: ['94000130 FEFF0000', '02060C30 20002000', 'D2000000 00000000', '94000130 FEFD0000', '02060C30 D0022801', 'D2000000 00000000'] },
  ],
};

// Koppelt Tarik Editions en varianten automatisch aan de juiste cheat-set
const CHEAT_ALIAS = { HTRK: 'BPEE', HTFR: 'BPRE', HTHG: 'IPKE', HTB2: 'IREO', IRAO: 'IRBO', IRAJ: 'IRBO', IRDO: 'IREO' };
function getCheats(id) {
  if (!id) return [];
  const k = String(id).slice(0, 4).toUpperCase();
  return CHEAT_PRESETS[k] || CHEAT_PRESETS[CHEAT_ALIAS[k]] || [];
}

// Formatteert actieve cheats naar NooDS Action Replay .cht bestand (DS)
function buildNoodsCht(activeList) {
  let out = '';
  for (const ch of activeList) {
    out += `[${ch.label}]+\n`;
    for (const line of ch.codes) {
      const clean = line.trim().replace(/\s+/g, ' ');
      if (/^[0-9A-Fa-f]{8}\s+[0-9A-Fa-f]{8}$/.test(clean)) out += clean + '\n';
    }
    out += '\n';
  }
  return out;
}

root.Extra = { initHud, CHEAT_PRESETS, CHEAT_ALIAS, getCheats, buildNoodsCht, DS_PARTY, readDsParty, decryptDsMon, decodeGen4, decodeGen5 };
})(window);
