// iPhone/iOS geluidsherstel: volledig offline WebAudio-ontgrendeling + stille mediadrager.
// Geïnspireerd op de technieken van swevans/unmute en feross/unmute-ios-audio (zelfgeschreven, geen externe bestanden).
'use strict';
(function (root) {

/* ---------- Stille PCM WAV data-URI (1 seconde, 11025 Hz, 16-bit mono) ---------- */
function buildSilentWavUri() {
  const rate = 11025;
  const samples = rate; // 1 seconde stilte: voorkomt CPU-belasting van een 1-sample loop op iOS
  const dataBytes = samples * 2;
  const buf = new ArrayBuffer(44 + dataBytes);
  const dv = new DataView(buf);
  const put = (off, str) => { for (let i = 0; i < str.length; i++) dv.setUint8(off + i, str.charCodeAt(i)); };

  put(0, 'RIFF');
  dv.setUint32(4, 36 + dataBytes, true);
  put(8, 'WAVE');
  put(12, 'fmt ');
  dv.setUint32(16, 16, true);       // PCM-blokgrootte
  dv.setUint16(20, 1, true);        // PCM-formaat
  dv.setUint16(22, 1, true);        // mono
  dv.setUint32(24, rate, true);     // samplerate
  dv.setUint32(28, rate * 2, true); // bytes per seconde
  dv.setUint16(32, 2, true);        // block align
  dv.setUint16(34, 16, true);       // bits per sample
  put(36, 'data');
  dv.setUint32(40, dataBytes, true);
  // Alle audiodata zijn standaard 0 (stil)

  const u8 = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < u8.length; i += 0x8000) {
    bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
  }
  return 'data:audio/wav;base64,' + btoa(bin);
}

const SILENT_WAV_URI = buildSilentWavUri();

/* ---------- Status & interne variabelen ---------- */
let ctx = null;
let audio = null;
let carrierState = 'uit'; // 'uit' | 'bezig' | 'aan' | 'geblokkeerd'
let carrierToken = 0;
let internalPause = false;
let wanted = false;
let needsGesture = false;
let lastUnlockAt = 0;
let interruptedRetries = 0;
let clockMark = { t: 0, at: 0 };
let wired = false;

const nowMs = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
const isHidden = () => (typeof document !== 'undefined' ? Boolean(document.hidden) : false);

/* ---------- iOS AudioSession (iOS 17+) ---------- */
function getSession() {
  try {
    if (typeof navigator !== 'undefined' && navigator.audioSession && navigator.audioSession.type) {
      return navigator.audioSession.type;
    }
  } catch {}
  return 'onbekend';
}

function setSession() {
  try {
    if (typeof navigator !== 'undefined' && navigator.audioSession) {
      if (navigator.audioSession.type !== 'playback') {
        navigator.audioSession.type = 'playback';
      }
      return navigator.audioSession.type || 'playback';
    }
  } catch {}
  return 'onbekend';
}

/* ---------- Stil HTML5 <audio>-element voor het iOS-mediakanaal ---------- */
function ensureAudio() {
  if (audio) return audio;
  if (typeof document === 'undefined' || !document.createElement) return null;
  try {
    const el = document.createElement('audio');
    el.loop = true;
    el.playsInline = true;
    el.setAttribute('playsinline', '');
    el.setAttribute('webkit-playsinline', '');
    el.setAttribute('x-webkit-airplay', 'deny');
    el.disableRemotePlayback = true;
    el.preload = 'auto';
    el.muted = false; // Nooit muten, anders schakelt iOS niet naar het mediakanaal
    el.volume = 1;
    el.src = SILENT_WAV_URI;

    el.addEventListener('playing', () => {
      if (!internalPause && wanted && !isHidden()) {
        carrierState = 'aan';
        if (ctx && ctx.state === 'running') needsGesture = false;
      }
    });
    el.addEventListener('pause', () => {
      if (internalPause) return;
      if (carrierState === 'aan' || carrierState === 'bezig') carrierState = 'uit';
      if (wanted && !isHidden()) needsGesture = true;
    });

    audio = el;
  } catch {
    audio = null;
  }
  return audio;
}

function carrierNeedsStart(el) {
  if (!el) return true;
  if (el.getAttribute('src') !== SILENT_WAV_URI) return true;
  if (el.paused) return true;
  return carrierState !== 'aan' && carrierState !== 'bezig';
}

function startCarrier() {
  const el = ensureAudio();
  if (!el) return;
  if (el.getAttribute('src') !== SILENT_WAV_URI) {
    el.src = SILENT_WAV_URI;
  }
  el.loop = true;
  el.muted = false;
  el.volume = 1;
  if (!el.paused && (carrierState === 'aan' || carrierState === 'bezig')) return;

  const tok = ++carrierToken;
  carrierState = 'bezig';
  try {
    const p = el.play();
    if (p && typeof p.then === 'function') {
      p.then(() => {
        if (tok !== carrierToken) return;
        if (!el.paused && wanted && !isHidden()) {
          carrierState = 'aan';
          if (ctx && ctx.state === 'running') needsGesture = false;
        } else {
          carrierState = 'uit';
        }
      }, err => {
        if (tok !== carrierToken) return;
        if (err && err.name === 'AbortError') {
          if (carrierState === 'bezig') carrierState = 'uit';
          return;
        }
        carrierState = 'geblokkeerd';
        needsGesture = true;
      });
    } else {
      carrierState = el.paused ? 'uit' : 'aan';
      if (carrierState === 'aan' && ctx && ctx.state === 'running') needsGesture = false;
    }
  } catch {
    carrierState = 'geblokkeerd';
    needsGesture = true;
  }
}

/* ---------- AudioContext-beheer & klokbewaking ---------- */
function markClock() {
  clockMark = { t: ctx ? ctx.currentTime : 0, at: nowMs() };
}

function isStuck() {
  if (!ctx) return true;
  if (ctx.state !== 'running') return true;
  const now = nowMs();
  const ct = ctx.currentTime;
  if (ct > clockMark.t + 0.02 || ct < clockMark.t) {
    clockMark = { t: ct, at: now };
    return false;
  }
  return (now - clockMark.at) > 900;
}

function closeContext() {
  if (!ctx) return;
  const old = ctx;
  ctx = null;
  try { old.onstatechange = null; } catch {}
  try { old.close?.()?.catch?.(() => {}); } catch {}
}

function createContext() {
  closeContext();
  const AC = root.AudioContext || root.webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC();
  } catch {
    ctx = null;
    return null;
  }
  interruptedRetries = 0;
  markClock();

  const myCtx = ctx;
  const onState = () => {
    if (ctx !== myCtx) return;
    if (myCtx.state === 'running') {
      interruptedRetries = 0;
      markClock();
      if (carrierState === 'aan') needsGesture = false;
    } else if (myCtx.state === 'interrupted' || myCtx.state === 'suspended') {
      if (wanted && !isHidden()) {
        needsGesture = true;
        try {
          const p = myCtx.resume?.();
          if (p && typeof p.then === 'function') {
            p.then(() => {
              if (ctx === myCtx && myCtx.state === 'running') {
                interruptedRetries = 0;
                markClock();
                if (carrierState === 'aan') needsGesture = false;
              }
            }, () => {
              needsGesture = true;
            });
          }
        } catch {
          needsGesture = true;
        }
      }
    }
  };

  if (typeof myCtx.addEventListener === 'function') {
    myCtx.addEventListener('statechange', onState);
  } else {
    myCtx.onstatechange = onState;
  }
  return ctx;
}

function primeWebAudio(c) {
  if (!c || c.state === 'closed') return;
  try {
    const buf = c.createBuffer(1, 1, c.sampleRate || 22050);
    const src = c.createBufferSource();
    src.buffer = buf;
    src.connect(c.destination);
    src.start(0);
  } catch {}
}

/* ---------- Publieke methoden ---------- */
// MOET 100% synchroon in de user-gesture draaien (geen await voor play/resume/start).
function unlock(forceNew) {
  const now = nowMs();
  const force = Boolean(forceNew);
  const recent = !force && ctx && ctx.state !== 'closed' && (now - lastUnlockAt < 100);

  wanted = true;
  setSession();

  if (!ctx || force || ctx.state === 'closed') {
    createContext();
  }

  if (ctx && !recent) {
    primeWebAudio(ctx);
    if (ctx.state !== 'running') {
      const myCtx = ctx;
      try {
        const p = myCtx.resume?.();
        if (p && typeof p.then === 'function') {
          p.then(() => {
            if (ctx === myCtx && myCtx.state === 'running') {
              interruptedRetries = 0;
              markClock();
              if (carrierState === 'aan') needsGesture = false;
            }
          }, () => {
            needsGesture = true;
          });
        }
      } catch {
        needsGesture = true;
      }
    }
    markClock();
    lastUnlockAt = now;
  }

  const el = ensureAudio();
  if (el && carrierNeedsStart(el)) {
    startCarrier();
  }

  return ctx;
}

function pause(clearCarrier = true, keepWanted = true) {
  if (!keepWanted) wanted = false;
  carrierToken++;
  if (audio) {
    internalPause = true;
    try {
      audio.pause();
      if (clearCarrier) {
        audio.removeAttribute('src');
        audio.load();
      }
    } catch {}
    internalPause = false;
  }
  carrierState = 'uit';
  if (isHidden() && ctx && ctx.state === 'running') {
    try { ctx.suspend?.()?.catch?.(() => {}); } catch {}
  }
}

function stop() {
  wanted = false;
  needsGesture = false;
  pause(true, false);
}

function recoverFromForeground() {
  if (!wanted || isHidden()) return;
  setSession();

  if (!ctx || ctx.state === 'closed') {
    needsGesture = true;
  } else if (ctx.state === 'interrupted' || ctx.state === 'suspended') {
    needsGesture = true;
    const myCtx = ctx;
    try {
      const p = myCtx.resume?.();
      if (p && typeof p.then === 'function') {
        p.then(() => {
          if (ctx === myCtx && myCtx.state === 'running') {
            interruptedRetries = 0;
            markClock();
            if (carrierState === 'aan') needsGesture = false;
          }
        }, () => {
          needsGesture = true;
        });
      }
    } catch {
      needsGesture = true;
    }
  } else if (ctx.state === 'running') {
    markClock();
  }

  const el = ensureAudio();
  if (el && carrierNeedsStart(el)) {
    startCarrier();
  }
}

function onGesture() {
  if (!wanted || isHidden()) return;
  const el = audio;
  const carrierOff = carrierNeedsStart(el);
  const stuck = isStuck();
  if (!stuck && !carrierOff && !needsGesture) return;

  const now = nowMs();
  // Voorkom dubbele destructieve acties binnen dezelfde tik (~100 ms)
  if (now - lastUnlockAt < 100 && ctx && ctx.state !== 'closed') {
    if (carrierOff) startCarrier();
    if (ctx.state !== 'running') {
      primeWebAudio(ctx);
      try {
        ctx.resume?.()?.catch?.(() => {});
      } catch {}
    }
    return;
  }

  let forceNew = false;
  if (!ctx || ctx.state === 'closed') {
    forceNew = true;
  } else if (ctx.state === 'running' && stuck) {
    // Klok staat vast ondanks state 'running' -> verse AudioContext nodig
    forceNew = true;
  } else if (ctx.state === 'interrupted') {
    // Eerste keer interrupted: eerst resume(); bleef hij al op interrupted hangen -> nieuwe context
    if (interruptedRetries >= 1) {
      forceNew = true;
    } else {
      interruptedRetries++;
    }
  } else {
    interruptedRetries = 0;
  }

  unlock(forceNew);
}

function getContext() {
  return ctx;
}

function getAudioElement() {
  return ensureAudio();
}

function status() {
  return {
    state: ctx ? ctx.state : 'geen',
    carrier: carrierState,
    session: getSession(),
    wanted,
    needsGesture,
    stuck: isStuck(),
    hasSilentUri: typeof SILENT_WAV_URI === 'string' && SILENT_WAV_URI.startsWith('data:audio/wav;base64,'),
  };
}

/* ---------- Automatische lifecycle-listeners (eenmalig geregistreerd) ---------- */
function wireLifecycle() {
  if (wired) return;
  wired = true;
  setSession();
  if (typeof document === 'undefined' || typeof root.addEventListener !== 'function') return;

  document.addEventListener('visibilitychange', () => {
    if (isHidden()) pause(true);
    else recoverFromForeground();
  });
  root.addEventListener('pagehide', () => pause(true));
  root.addEventListener('pageshow', () => recoverFromForeground());
  root.addEventListener('focus', () => recoverFromForeground());

  for (const ev of ['touchstart', 'touchend', 'click', 'keydown']) {
    document.addEventListener(ev, onGesture, { capture: true, passive: true });
  }
}

wireLifecycle();

root.AudioFix = {
  unlock,
  pause,
  stop,
  isStuck,
  markClock,
  recoverFromForeground,
  onGesture,
  getContext,
  getAudioElement,
  status,
  setSession,
  SILENT_WAV_URI,
};
})(typeof window !== 'undefined' ? window : globalThis);
