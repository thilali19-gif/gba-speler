// Universele 8BitDo & Bluetooth/USB Controller-motor (Mac, iPhone, iPad)
// Combineert:
//   1. Standaard & non-standard Gamepad API (BT, USB, Switch Pro, 8BitDo D-Input/X-Input/Apple, Xbox, PS5)
//   2. Rechtstreekse WebHID-koppeling (Chrome op Mac: 8BitDo 0x2DC8 & Switch Pro 0x057E:0x2009 reports 0x30/0x3F)
//   3. Live visuele 8BitDo-tester + "Knoppen inleren" wizard (opgeslagen in IndexedDB)
'use strict';
(function (root) {

const BIT_MAP = { B: 0, Y: 1, SELECT: 2, START: 3, UP: 4, DOWN: 5, LEFT: 6, RIGHT: 7, A: 8, X: 9, L: 10, R: 11 };
const bit = k => 1 << BIT_MAP[k];

// Standaard Gamepad API (Xbox, PS, 8BitDo Apple/BT, Switch Pro op Safari/iOS/iPadOS)
const MAP_STD_GBA = [[1, 'A'], [0, 'B'], [3, 'A'], [2, 'B'], [4, 'L'], [5, 'R'], [8, 'SELECT'], [9, 'START'], [12, 'UP'], [13, 'DOWN'], [14, 'LEFT'], [15, 'RIGHT']];
const MAP_STD_DS  = [[1, 'A'], [0, 'B'], [3, 'X'], [2, 'Y'], [4, 'L'], [5, 'R'], [8, 'SELECT'], [9, 'START'], [12, 'UP'], [13, 'DOWN'], [14, 'LEFT'], [15, 'RIGHT']];
// Nintendo Switch Pro / 8BitDo in Switch-mode op Chrome (waar A=0, B=1 in sommige drivers, of D-Input non-standard)
const MAP_ALT_DS  = [[0, 'A'], [1, 'B'], [3, 'X'], [4, 'Y'], [6, 'L'], [7, 'R'], [10, 'SELECT'], [11, 'START']];

// WebHID filters: 8BitDo (alle modellen/dongles), Nintendo Switch Pro (8BitDo BT!), Xbox, Sony PlayStation
const HID_FILTERS = [
  { vendorId: 0x2dc8 },                   // 8BitDo (Ultimate, Pro 2, SN30, 2.4G dongle 0x3109/0x3106)
  { vendorId: 0x057e, productId: 0x2009 },// Nintendo Switch Pro Controller (8BitDo Ultimate BT-modus!)
  { vendorId: 0x057e, productId: 0x2006 },// Joy-Con L
  { vendorId: 0x057e, productId: 0x2007 },// Joy-Con R
  { vendorId: 0x045e },                   // Microsoft Xbox
  { vendorId: 0x054c },                   // Sony DualSense / DualShock
];

const REMAP_ORDER = ['UP', 'DOWN', 'LEFT', 'RIGHT', 'A', 'B', 'X', 'Y', 'L', 'R', 'START', 'SELECT'];
const REMAP_NL = {
  UP: 'Omhoog (▲)', DOWN: 'Omlaag (▼)', LEFT: 'Links (◀)', RIGHT: 'Rechts (▶)',
  A: 'A (rechts)', B: 'B (onder)', X: 'X (boven)', Y: 'Y (links)',
  L: 'L (schouder links)', R: 'R (schouder rechts)', START: 'Start (+)', SELECT: 'Select (−)',
};

let hidDevices = [];
let hidState = { mask: 0, rx: 0, ry: 0, fast: false, rewind: false, home: false, lClick: false, rClick: false, name: '' };
let hidPacketSeq = 0;
let customMap = null; // { padId, buttons: { UP: { type:'btn'|'axis', idx, dir }, ... } }
let dbRef = null;
let onChangeCb = null;
let onToastCb = null;
let modalOpen = false;
let remapIdx = -1;
let remapDraft = {};
let remapWaitRelease = false;

function readHatAxis9(v) {
  if (typeof v !== 'number' || v < -1.1 || v > 1.1) return 0;
  const s = Math.round((v + 1) * 3.5);
  if (s < 0 || s > 7) return 0;
  let m = 0;
  if (s === 0 || s === 1 || s === 7) m |= bit('UP');
  if (s === 1 || s === 2 || s === 3) m |= bit('RIGHT');
  if (s === 3 || s === 4 || s === 5) m |= bit('DOWN');
  if (s === 5 || s === 6 || s === 7) m |= bit('LEFT');
  return m;
}

function readHatNibble(n) {
  if (n < 0 || n > 7) return 0;
  let m = 0;
  if (n === 0 || n === 1 || n === 7) m |= bit('UP');
  if (n === 1 || n === 2 || n === 3) m |= bit('RIGHT');
  if (n === 3 || n === 4 || n === 5) m |= bit('DOWN');
  if (n === 5 || n === 6 || n === 7) m |= bit('LEFT');
  return m;
}

/* ---------- Switch Pro / 8BitDo BT WebHID Parser (Reports 0x30 & 0x3F) ---------- */
function parseSwitchProReport30(dv) {
  if (!dv || dv.byteLength < 11) return null;
  const bRight = dv.getUint8(2);
  const bShared = dv.getUint8(3);
  const bLeft = dv.getUint8(4);
  let m = 0;
  if (bRight & 0x01) m |= bit('Y');
  if (bRight & 0x02) m |= bit('X');
  if (bRight & 0x04) m |= bit('B');
  if (bRight & 0x08) m |= bit('A');
  if (bRight & 0x40) m |= bit('R');
  if (bShared & 0x01) m |= bit('SELECT');
  if (bShared & 0x02) m |= bit('START');
  if (bLeft & 0x01) m |= bit('DOWN');
  if (bLeft & 0x02) m |= bit('UP');
  if (bLeft & 0x04) m |= bit('RIGHT');
  if (bLeft & 0x08) m |= bit('LEFT');
  if (bLeft & 0x40) m |= bit('L');

  // 12-bit analoge sticks (neutraal ~2048, bereik ~600..3500; 0/0 = geen stick-data)
  const lxRaw = dv.getUint8(5) | ((dv.getUint8(6) & 0x0f) << 8);
  const lyRaw = (dv.getUint8(6) >> 4) | (dv.getUint8(7) << 4);
  const rxRaw = dv.getUint8(8) | ((dv.getUint8(9) & 0x0f) << 8);
  const ryRaw = (dv.getUint8(9) >> 4) | (dv.getUint8(10) << 4);
  const norm = v => Math.max(-1, Math.min(1, (v - 2048) / 1400));
  const hasL = lxRaw !== 0 || lyRaw !== 0;
  const hasR = rxRaw !== 0 || ryRaw !== 0;
  const lx = hasL ? norm(lxRaw) : 0, ly = hasL ? -norm(lyRaw) : 0; // Switch Y: hoger = omhoog
  const rx = hasR ? norm(rxRaw) : 0, ry = hasR ? -norm(ryRaw) : 0;
  if (lx < -0.45) m |= bit('LEFT');
  if (lx > 0.45) m |= bit('RIGHT');
  if (ly < -0.45) m |= bit('UP');
  if (ly > 0.45) m |= bit('DOWN');

  return {
    mask: m, lx, ly, rx, ry,
    fast: !!(bRight & 0x80),                    // ZR = Snel
    rewind: !!((bLeft & 0x80) || (bShared & 0x20)), // ZL of Capture = Terugspoelen
    home: !!(bShared & 0x10),                   // Home = Pauze
    lClick: !!(bShared & 0x08),
    rClick: !!(bShared & 0x04),
  };
}

function parseSwitchProReport3F(dv) {
  if (!dv || dv.byteLength < 3) return null;
  const b0 = dv.getUint8(0);
  const b1 = dv.getUint8(1);
  const hat = dv.getUint8(2) & 0x0f;
  let m = readHatNibble(hat);
  if (b0 & 0x01) m |= bit('B');
  if (b0 & 0x02) m |= bit('A');
  if (b0 & 0x04) m |= bit('Y');
  if (b0 & 0x08) m |= bit('X');
  if (b0 & 0x10) m |= bit('L');
  if (b0 & 0x20) m |= bit('R');
  if (b1 & 0x01) m |= bit('SELECT');
  if (b1 & 0x02) m |= bit('START');

  let lx = 0, ly = 0, rx = 0, ry = 0;
  if (dv.byteLength >= 11) {
    lx = (dv.getUint16(3, true) - 32768) / 32768;
    ly = (dv.getUint16(5, true) - 32768) / 32768;
    rx = (dv.getUint16(7, true) - 32768) / 32768;
    ry = (dv.getUint16(9, true) - 32768) / 32768;
    if (lx < -0.45) m |= bit('LEFT');
    if (lx > 0.45) m |= bit('RIGHT');
    if (ly < -0.45) m |= bit('UP');
    if (ly > 0.45) m |= bit('DOWN');
  }
  return {
    mask: m, lx, ly, rx, ry,
    fast: !!(b0 & 0x80),
    rewind: !!((b0 & 0x40) || (b1 & 0x20)),
    home: !!(b1 & 0x10),
    lClick: !!(b1 & 0x04),
    rClick: !!(b1 & 0x08),
  };
}

/* ---------- 8BitDo Generieke D-Input HID Parser (0x2DC8) ---------- */
function parse8BitDoGenericReport(dv) {
  if (!dv || dv.byteLength < 7) return null;
  // Standaard 8BitDo D-Input report (bytes: b0=buttonsA, b1=buttonsB, b2=hat, b3=lx, b4=ly, b5=rx, b6=ry)
  // Sommige 8BitDo USB/BT-modellen hebben hat op byte 0 of 2; we herkennen de standaard D-input vorm:
  const b0 = dv.getUint8(0), b1 = dv.getUint8(1), b2 = dv.getUint8(2);
  let m = readHatNibble(b2 & 0x0f);
  if (b0 & 0x01) m |= bit('A');
  if (b0 & 0x02) m |= bit('B');
  if (b0 & 0x08) m |= bit('X');
  if (b0 & 0x10) m |= bit('Y');
  if (b0 & 0x40) m |= bit('L');
  if (b0 & 0x80) m |= bit('R');
  if (b1 & 0x04) m |= bit('SELECT');
  if (b1 & 0x08) m |= bit('START');
  const lx = (dv.getUint8(3) - 128) / 128;
  const ly = (dv.getUint8(4) - 128) / 128;
  const rx = (dv.getUint8(5) - 128) / 128;
  const ry = (dv.getUint8(6) - 128) / 128;
  if (lx < -0.45) m |= bit('LEFT');
  if (lx > 0.45) m |= bit('RIGHT');
  if (ly < -0.45) m |= bit('UP');
  if (ly > 0.45) m |= bit('DOWN');
  return {
    mask: m, lx, ly, rx, ry,
    fast: !!(b1 & 0x02),
    rewind: !!(b1 & 0x01),
    home: !!(b1 & 0x10),
    lClick: !!(b1 & 0x20),
    rClick: !!(b1 & 0x40),
  };
}

async function sendSwitchProSubcommand(dev, subcmd, arg = []) {
  try {
    const buf = new Uint8Array(48);
    buf[0] = (hidPacketSeq++) & 0x0f;
    // Neutrale rumble-bytes (vereist door Switch Pro firmware)
    buf[1] = 0x00; buf[2] = 0x01; buf[3] = 0x40; buf[4] = 0x40;
    buf[5] = 0x00; buf[6] = 0x01; buf[7] = 0x40; buf[8] = 0x40;
    buf[9] = subcmd;
    for (let i = 0; i < arg.length; i++) buf[10 + i] = arg[i];
    await dev.sendReport(0x01, buf);
  } catch {}
}

async function attachHidDevice(dev) {
  if (!dev || hidDevices.includes(dev)) return dev;
  try {
    if (!dev.opened) await dev.open();
  } catch (e) {
    // Sommige sub-collecties op dezelfde dongle mogen niet open; stil overslaan
    return null;
  }
  dev.addEventListener('inputreport', ev => {
    let parsed = null;
    if (dev.vendorId === 0x057e) {
      if (ev.reportId === 0x30) parsed = parseSwitchProReport30(ev.data);
      else if (ev.reportId === 0x3f) parsed = parseSwitchProReport3F(ev.data);
    } else if (dev.vendorId === 0x2dc8) {
      if (ev.reportId === 0x30) parsed = parseSwitchProReport30(ev.data);
      else if (ev.reportId === 0x3f) parsed = parseSwitchProReport3F(ev.data);
      else parsed = parse8BitDoGenericReport(ev.data);
    }
    if (parsed) {
      hidState = { ...parsed, name: dev.productName || '8BitDo Controller' };
    }
  });
  hidDevices.push(dev);
  hidState.name = dev.productName || '8BitDo Controller';
  // Switch Pro / 8BitDo BT: schakel naar Standard Full Mode (0x30) + Player 1 LED
  if (dev.vendorId === 0x057e && dev.productId === 0x2009) {
    await sendSwitchProSubcommand(dev, 0x03, [0x30]);
    await sendSwitchProSubcommand(dev, 0x30, [0x01]);
  }
  onChangeCb?.();
  return dev;
}

async function requestWebHid() {
  if (!navigator.hid) {
    onToastCb?.('WebHID werkt in Chrome/Edge op je Mac. Gebruik op iPhone/iPad gewoon Bluetooth.');
    return false;
  }
  try {
    const devs = await navigator.hid.requestDevice({ filters: HID_FILTERS });
    if (!devs.length) return false;
    let opened = 0;
    for (const d of devs) {
      if (await attachHidDevice(d)) opened++;
    }
    if (opened) {
      onToastCb?.(`🎮 ${devs[0].productName || '8BitDo'} rechtstreeks gekoppeld!`);
      renderModalState();
      return true;
    }
    onToastCb?.('Controller gezien, maar Mac blokkeert deze modus. Zet 8BitDo op BT of houd B + Home in.');
    return false;
  } catch (e) {
    onToastCb?.('Koppelen geannuleerd of geblokkeerd');
    return false;
  }
}

async function reconnectSavedHid() {
  if (!navigator.hid?.getDevices) return;
  try {
    const devs = await navigator.hid.getDevices();
    for (const d of devs) await attachHidDevice(d);
  } catch {}
}

/* ---------- Gamepad API + Custom Mapping + WebHID samenvoegen ---------- */
function readSingleGamepad(p, isDs) {
  let m = 0;
  // 1. Eigen ingeleerde knoppen? Gebruik die eerst!
  if (customMap && customMap.buttons) {
    for (const [k, bind] of Object.entries(customMap.buttons)) {
      if (bind.type === 'btn' && p.buttons[bind.idx]?.pressed) m |= bit(k);
      else if (bind.type === 'axis') {
        const av = p.axes?.[bind.idx] ?? 0;
        if ((bind.dir < 0 && av < -0.5) || (bind.dir > 0 && av > 0.5)) m |= bit(k);
      } else if (bind.type === 'hat') {
        if (readHatAxis9(p.axes?.[bind.idx]) & bit(k)) m |= bit(k);
      }
    }
  } else {
    const std = p.mapping === 'standard' || p.buttons.length >= 16;
    const map = std ? (isDs ? MAP_STD_DS : MAP_STD_GBA) : MAP_ALT_DS;
    for (const [i, k] of map) if (p.buttons[i]?.pressed) m |= bit(k);
    if (!std && !isDs) {
      if (m & bit('X')) m |= bit('A');
      if (m & bit('Y')) m |= bit('B');
    }
    const [x = 0, y = 0] = p.axes || [];
    if (x < -0.5) m |= bit('LEFT'); if (x > 0.5) m |= bit('RIGHT');
    if (y < -0.5) m |= bit('UP'); if (y > 0.5) m |= bit('DOWN');
    if (p.axes?.length >= 10) m |= readHatAxis9(p.axes[9]);
    // Sommige Linux/Tizen/D-Input drivers zetten D-pad op axes[6] en axes[7]
    if (p.mapping !== 'standard' && p.axes?.length >= 8) {
      if (p.axes[6] < -0.5) m |= bit('LEFT'); if (p.axes[6] > 0.5) m |= bit('RIGHT');
      if (p.axes[7] < -0.5) m |= bit('UP'); if (p.axes[7] > 0.5) m |= bit('DOWN');
    }
  }
  const lx = p.axes?.[0] ?? 0, ly = p.axes?.[1] ?? 0;
  const rx = p.axes?.[2] ?? 0, ry = p.axes?.[3] ?? 0;
  const std = p.mapping === 'standard' || p.buttons.length >= 16;
  return {
    mask: m, lx, ly, rx, ry,
    fast: !!(std ? p.buttons[7]?.pressed : p.buttons[9]?.pressed),
    rewind: !!(std ? p.buttons[6]?.pressed : p.buttons[8]?.pressed),
    home: !!p.buttons[16]?.pressed,
    lClick: !!p.buttons[10]?.pressed,
    rClick: !!p.buttons[11]?.pressed,
  };
}

function poll(isDs) {
  let mask = 0, lx = 0, ly = 0, rx = 0, ry = 0, fast = false, rewind = false, home = false, lClick = false, rClick = false;
  let activeName = '', count = 0;

  // Laag 1: Gamepad API
  for (const p of navigator.getGamepads?.() ?? []) {
    if (!p) continue;
    count++;
    if (!activeName) activeName = p.id.replace(/\(.*\)/, '').trim().slice(0, 34) || 'Controller';
    const r = readSingleGamepad(p, isDs);
    mask |= r.mask;
    if (Math.abs(r.lx) > Math.abs(lx)) lx = r.lx;
    if (Math.abs(r.ly) > Math.abs(ly)) ly = r.ly;
    if (Math.abs(r.rx) > Math.abs(rx)) rx = r.rx;
    if (Math.abs(r.ry) > Math.abs(ry)) ry = r.ry;
    if (r.fast) fast = true;
    if (r.rewind) rewind = true;
    if (r.home) home = true;
    if (r.lClick) lClick = true;
    if (r.rClick) rClick = true;
  }

  // Laag 2: Rechtstreekse WebHID (8BitDo BT/USB)
  if (hidDevices.length) {
    count++;
    if (!activeName) activeName = hidState.name || '8BitDo (WebHID)';
    let hm = hidState.mask;
    if (!isDs) {
      if (hm & bit('X')) hm |= bit('A');
      if (hm & bit('Y')) hm |= bit('B');
    }
    mask |= hm;
    if (Math.abs(hidState.lx || 0) > Math.abs(lx)) lx = hidState.lx || 0;
    if (Math.abs(hidState.ly || 0) > Math.abs(ly)) ly = hidState.ly || 0;
    if (Math.abs(hidState.rx || 0) > Math.abs(rx)) rx = hidState.rx || 0;
    if (Math.abs(hidState.ry || 0) > Math.abs(ry)) ry = hidState.ry || 0;
    if (hidState.fast) fast = true;
    if (hidState.rewind) rewind = true;
    if (hidState.home) home = true;
    if (hidState.lClick) lClick = true;
    if (hidState.rClick) rClick = true;
  }

  return { mask, lx, ly, rx, ry, fast, rewind, home, lClick, rClick, connected: count > 0, name: activeName, webhidCount: hidDevices.length };
}

/* ---------- Live Visuele 8BitDo Tester & Knoppen-Inleer Wizard ---------- */
const $ = id => document.getElementById(id);

function renderModalState() {
  const st = $('ctrl-status');
  const btnHid = $('ctrl-connect-hid');
  const btnRemap = $('ctrl-remap');
  const btnReset = $('ctrl-reset-map');
  const info = poll(true);
  if (st) {
    if (info.connected) {
      st.className = 'ctrl-status ok';
      st.textContent = `Verbonden · ${info.name}${info.webhidCount ? ' (Rechtstreeks)' : ''}`;
    } else {
      st.className = 'ctrl-status';
      st.textContent = 'Nog geen controller verbonden';
    }
  }
  if (btnHid) btnHid.hidden = !navigator.hid;
  if (btnRemap) btnRemap.disabled = ![...(navigator.getGamepads?.() ?? [])].some(Boolean);
  if (btnReset) btnReset.hidden = !customMap;
}

function updateRemapWizard() {
  const box = $('ctrl-remap-msg');
  if (remapIdx < 0) { if (box) box.hidden = true; return; }
  const key = REMAP_ORDER[remapIdx];
  if (box) {
    box.hidden = false;
    box.textContent = `Stap ${remapIdx + 1}/${REMAP_ORDER.length}: Druk nu op "${REMAP_NL[key]}" op je 8BitDo…`;
  }
  const pads = [...(navigator.getGamepads?.() ?? [])].filter(Boolean);
  if (!pads.length) return;
  const p = pads[0];
  let found = null;
  for (let i = 0; i < p.buttons.length; i++) {
    if (p.buttons[i]?.pressed) { found = { type: 'btn', idx: i }; break; }
  }
  if (!found && p.axes) {
    if (p.axes.length >= 10 && readHatAxis9(p.axes[9])) {
      found = { type: 'hat', idx: 9 };
    } else {
      for (let a = 0; a < Math.min(4, p.axes.length); a++) {
        if (Math.abs(p.axes[a]) > 0.7) { found = { type: 'axis', idx: a, dir: p.axes[a] > 0 ? 1 : -1 }; break; }
      }
    }
  }
  if (remapWaitRelease) {
    if (!found) remapWaitRelease = false;
    return;
  }
  if (found) {
    remapDraft[key] = found;
    remapWaitRelease = true;
    remapIdx++;
    if (remapIdx >= REMAP_ORDER.length) {
      customMap = { padId: p.id, buttons: remapDraft };
      remapIdx = -1;
      dbRef?.set('padmap', customMap).catch(() => {});
      onToastCb?.('✓ Jouw 8BitDo-knoppen zijn opgeslagen!');
      renderModalState();
      if (box) box.hidden = true;
    }
  }
}

function modalTick() {
  if (!modalOpen) return;
  requestAnimationFrame(modalTick);
  renderModalState();
  const s = poll(true);
  const svg = $('ctrl-svg');
  if (svg) {
    for (const [k, bIdx] of Object.entries(BIT_MAP)) {
      const el = svg.querySelector(`[data-btn="${k}"]`);
      if (el) el.classList.toggle('lit', !!(s.mask & (1 << bIdx)));
    }
    svg.querySelector('[data-btn="FAST"]')?.classList.toggle('lit', s.fast);
    svg.querySelector('[data-btn="REWIND"]')?.classList.toggle('lit', s.rewind);
    svg.querySelector('[data-btn="HOME"]')?.classList.toggle('lit', s.home);
    const sl = $('stick-l'), sr = $('stick-r');
    if (sl) { sl.setAttribute('cx', (104 + (s.lx || 0) * 6).toFixed(1)); sl.setAttribute('cy', (90 + (s.ly || 0) * 6).toFixed(1)); }
    if (sr) { sr.setAttribute('cx', (238 + (s.rx || 0) * 6).toFixed(1)); sr.setAttribute('cy', (137 + (s.ry || 0) * 6).toFixed(1)); }
  }
  updateRemapWizard();
}

function openModal() {
  const el = $('ctrl-modal');
  if (!el) return;
  el.hidden = false;
  modalOpen = true;
  remapIdx = -1;
  renderModalState();
  requestAnimationFrame(modalTick);
}
function closeModal() {
  const el = $('ctrl-modal');
  if (el) el.hidden = true;
  modalOpen = false;
  remapIdx = -1;
}

async function init({ db, onChange, onToast }) {
  dbRef = db; onChangeCb = onChange; onToastCb = onToast;
  try { customMap = (await db?.get('padmap')) || null; } catch {}
  if (navigator.hid) {
    navigator.hid.addEventListener?.('connect', e => { attachHidDevice(e.device); });
    navigator.hid.addEventListener?.('disconnect', e => {
      hidDevices = hidDevices.filter(d => d !== e.device);
      if (!hidDevices.length) hidState = { mask: 0, rx: 0, ry: 0, fast: false, rewind: false, home: false, lClick: false, rClick: false, name: '' };
      onChangeCb?.();
      renderModalState();
    });
    reconnectSavedHid();
  }
  $('ctrl-connect-hid')?.addEventListener('click', requestWebHid);
  $('ctrl-remap')?.addEventListener('click', () => { remapDraft = {}; remapIdx = 0; remapWaitRelease = false; });
  $('ctrl-reset-map')?.addEventListener('click', async () => {
    customMap = null; remapIdx = -1;
    await dbRef?.set('padmap', null);
    onToastCb?.('Standaard 8BitDo-indeling hersteld');
    renderModalState();
  });
  $('ctrl-close')?.addEventListener('click', closeModal);
  $('open-ctrl')?.addEventListener('click', openModal);
  $('m-ctrl')?.addEventListener('click', openModal);
}

root.Controller = {
  init, poll, requestWebHid, openModal, closeModal,
  // Pure parsers geëxposeerd voor geautomatiseerde verificatietests
  _test: { parseSwitchProReport30, parseSwitchProReport3F, parse8BitDoGenericReport, readSingleGamepad, readHatAxis9, readHatNibble, bit },
};
})(typeof window !== 'undefined' ? window : globalThis);
