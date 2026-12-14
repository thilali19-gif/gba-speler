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
    res.innerHTML = `<div class="hm-row"><span class="hm-ok">✅ Sterk (2×):</span> ${t[3].join(', ')}</div>`
      + `<div class="hm-row"><span class="hm-no">⛔ Vermijd:</span> ${t[4].join(', ')}</div>`;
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
      if (E?.kind === 'gba' && GBA_PARTY[romInfo?.id]) {
        const list = readGbaParty(E.m, romInfo.id);
        if (list && list.length) {
          teamSec.hidden = false;
          teamBox.innerHTML = list.map(p => {
            const pct = Math.max(0, Math.min(100, Math.round(p.hp / p.maxhp * 100)));
            const cls = pct > 50 ? '' : pct > 20 ? ' mid' : ' low';
            return `<div class="hpoke"><div class="hprow"><span>${p.name}</span><span class="hlvl">Lv ${p.level}</span></div><div class="hbar"><div class="hfill${cls}" style="width:${pct}%"></div></div><div class="hnum">${p.hp} / ${p.maxhp} HP</div></div>`;
          }).join('');
          return;
        }
      }
      teamSec.hidden = true;
    }
  };
}

/* ---------- Cheats-catalogus (veilige, populaire aan/uit-cheats per spel) ---------- */
// Elke cheat: { id, label, desc, codes: ['XXXXXXXX YYYYYYYY', ...] }
const CHEAT_PRESETS = {
  BPRE: [ // Pokémon FireRed (US 1.0)
    { id: 'fr_catch',  label: '🎯 100% vangkans',       desc: 'Elke Poké Ball vangt meteen', codes: ['87ACF659 707466DC', '8BB602F7 8CEB681A'] },
    { id: 'fr_nowild', label: '👻 Geen wilde gevechten', desc: 'Rustig door gras lopen',      codes: ['D41DD0CA 33A629E5', '8E883EFF 92E9660D'] },
    { id: 'fr_candy',  label: '🍬 Rare Candy in PC',     desc: 'Pak uit je eigen PC (items)', codes: ['82025840 0044'] },
    { id: 'fr_money',  label: '💰 Altijd vol geld',      desc: 'Maximaal geld in je portemonnee', codes: ['82025838 423F', '8202583A 000F'] },
  ],
  BPEE: [ // Pokémon Emerald (US)
    { id: 'em_catch',  label: '🎯 100% vangkans',       desc: 'Elke Poké Ball vangt meteen', codes: ['B6C5368A 08BE8FF4', 'B8D95CFE 06ED6EA1', 'E151C402 8A229A83', '8E883EFF 92E9660D'] },
    { id: 'em_nowild', label: '👻 Geen wilde gevechten', desc: 'Rustig door gras lopen',      codes: ['B505DB41 6E39EA4E'] },
    { id: 'em_candy',  label: '🍬 Rare Candy in PC',     desc: 'Pak uit je eigen PC (items)', codes: ['BFF956FA 2F9EC50D'] },
    { id: 'em_money',  label: '💰 Altijd vol geld',      desc: 'Maximaal geld in je portemonnee', codes: ['C051CCF6 975E8DA1'] },
  ],
  IPKE: [ // Pokémon HeartGold (US)
    { id: 'hg_xp2',    label: '⚡ Dubbel zo snel XP',    desc: '2× ervaringspunten na gevecht', codes: ['52242274 28000001', '12242274 00002802', 'D2000000 00000000'] },
    { id: 'hg_catch',  label: '🎯 100% vangkans',       desc: 'Elke Poké Ball vangt meteen',   codes: ['92246B5A 00002801', '12246B5A 00004280', 'D2000000 00000000'] },
    { id: 'hg_nowild', label: '👻 Geen wilde gevechten', desc: 'Houd L in om toch te vechten',  codes: ['52067C44 E0000000', '02067C44 E3A00000', '94000130 FDFF0000', '02067C44 E0000000', 'D2000000 00000000'] },
    { id: 'hg_run',    label: '🏃 Sneller lopen',        desc: 'Altijd op ren-snelheid',        codes: ['52058D38 E1A00000', '02058D38 E3A00001', 'D2000000 00000000'] },
  ],
  CPUE: [ // Pokémon Platinum (US)
    { id: 'pt_xp2',    label: '⚡ Dubbel zo snel XP',    desc: '2× ervaringspunten na gevecht', codes: ['52243B84 28000001', '12243B84 00002802', 'D2000000 00000000'] },
    { id: 'pt_catch',  label: '🎯 100% vangkans',       desc: 'Elke Poké Ball vangt meteen',   codes: ['9224A936 00002801', '1224A936 00004280', 'D2000000 00000000'] },
    { id: 'pt_nowild', label: '👻 Geen wilde gevechten', desc: 'Rustig door gras lopen',        codes: ['0206B2E4 E3A00000'] },
    { id: 'pt_walk',   label: '🧱 Door muren lopen',     desc: 'Houd R in om door muren te gaan', codes: ['94000130 FEFF0000', '02060C30 20002000', 'D2000000 00000000', '94000130 FEFD0000', '02060C30 D0022801', 'D2000000 00000000'] },
  ],
};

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

root.Extra = { initHud, CHEAT_PRESETS, buildNoodsCht };
})(window);
