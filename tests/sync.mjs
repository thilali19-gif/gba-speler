// Test de echte app in Chrome: "Mac" en "iPhone" spelen om de beurt via een proefkluis (niet de echte kluis).
// node tests/sync.mjs [map-voor-schermafbeeldingen]      Nodig: Google Chrome + puppeteer-core (npm i --no-save puppeteer-core)
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
const R = new URL('..', import.meta.url).pathname, shots = process.argv[2];
const puppeteer = createRequire((process.env.PUPPETEER_MAP || R) + '/x.js')('puppeteer-core');
const G = { 'BPRE.gba': 'firered.gba', 'BPEE.gba': 'emerald.gba', 'CPUE.nds': 'platinum.nds', 'IPKE.nds': 'heartgold.nds', 'IREO.nds': 'black2.nds', 'IRAJ.nds': 'white.nds' };
const TITEL = { BPRE: 'Fire', BPEE: 'Emerald', CPUE: 'Platinum', IPKE: 'Heart', IREO: 'Black', IRAJ: 'White' };
const web = spawn('python3', ['-m', 'http.server', '8771', '--bind', '127.0.0.1'], { cwd: R, stdio: 'ignore' });
const kluis = spawn('node', ['tests/mock_github.mjs', '8772', 'test-data/seed.stand', 'BPRE.stand', Object.entries(G).map(([n, f]) => n + '=test-data/' + f).join(',')], { cwd: R, stdio: 'ignore' });
const wacht = ms => new Promise(r => setTimeout(r, ms)); let fout = 0, browser;
const meld = (ok, d, u = '') => { if (!ok) fout++; console.log((ok ? 'GOED  ' : 'FOUT  ') + d.padEnd(56) + u); };
const versies = async () => (await (await fetch('http://127.0.0.1:8772/_history')).json()).length;
try {
  for (let i = 0; i < 60; i++) { try { await versies(); break; } catch { await wacht(500); } }
  browser = await puppeteer.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true, args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  const toestel = async (naam, vp) => {
    const c = await browser.createBrowserContext(), p = await c.newPage(); await p.setViewport(vp); const fouten = []; if (process.env.UITLEG) { p.on('console', m => console.log(naam, m.text())); p.on('requestfailed', r => console.log(naam, r.url(), r.failure()?.errorText)); } p.on('pageerror', e => fouten.push(e.message));
    await p.goto('http://127.0.0.1:8771/docs/index.html?api=http://127.0.0.1:8772', { waitUntil: 'load' });
    await p.waitForSelector('#setup:not([hidden])'); await p.type('#token-input', 'test-token'); await p.click('#setup-go');
    const stand = setInterval(() => p.evaluate(() => [...document.querySelectorAll('.screen:not([hidden])')].map(x => x.id + ': ' + x.innerText.slice(0, 90).replace(/\n/g, ' ')).join()).then(x => process.env.UITLEG && console.log(naam, x), () => {}), 4000);
    const klaar = () => p.waitForFunction(() => !document.querySelector('#home').hidden || !document.querySelector('#pair').hidden, { timeout: 60000 });
    await klaar(); await p.evaluate(() => { const b = document.querySelector('#pair-done'); if (!document.querySelector('#pair').hidden) b.click(); }); clearInterval(stand);
    return { naam, p, fouten, foto: n => shots && p.screenshot({ path: shots + '/' + n + '.png' }) };
  };
  const mac = await toestel('Mac', { width: 1440, height: 860 }), tel = await toestel('iPhone', { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await wacht(800); await mac.foto('mac-start'); await tel.foto('iphone-start');
  const open = async (t, id) => { // spel kiezen en starten zoals een mens: op het kaartje tikken
    await t.p.waitForFunction(() => !document.querySelector('#home').hidden);
    await wacht(700);
    const al = await t.p.evaluate(id => GS.romInfo && GS.romInfo.id === id, id);
    if (!al) { await t.p.waitForFunction(n => [...document.querySelectorAll('#games button')].some(x => x.textContent.includes(n)), { timeout: 20000 }, TITEL[id]); await t.p.evaluate(n => { const b = [...document.querySelectorAll('#games button')].find(x => x.textContent.includes(n)); b.click(); }, TITEL[id]); }
    await t.p.waitForFunction(id => GS.romInfo && GS.romInfo.id === id && (!document.querySelector('#home').hidden || !document.querySelector('#game').hidden), { timeout: 90000 }, id);
    if (await t.p.evaluate(() => document.querySelector('#game').hidden)) await t.p.click('#play');
    await t.p.waitForFunction(() => !document.querySelector('#game').hidden, { timeout: 60000 });
  };
  const stop = async t => { await t.p.evaluate(() => GS.stopGame()); await wacht(1500); };
  const vinger = t => t.p.evaluate(async () => { const b = GS.local; const h = await crypto.subtle.digest('SHA-1', b.state); return b.state.length + ':' + [...new Uint8Array(h)].slice(0, 6).join('.'); });
  for (const naam of Object.keys(G)) {
    const id = naam.split('.')[0];
    await open(mac, id); await wacht(2500); await mac.p.keyboard.press('x', { delay: 120 }); await wacht(2500); await mac.foto('mac-' + id); await stop(mac);
    const a = await vinger(mac);
    const t0 = Date.now(); await open(tel, id); const b = await vinger(tel); const ms = Date.now() - t0;
    meld(a === b, id + ': iPhone gaat verder waar de Mac was', a.split(':')[0] + ' bytes, ' + (ms / 1000).toFixed(1) + ' s');
    await wacht(2500); await tel.foto('iphone-' + id);
    await tel.p.keyboard.press('x', { delay: 120 }); await wacht(1500); await stop(tel);
    const c = await vinger(tel); await mac.p.evaluate(() => GS.syncDown()); await wacht(800); const d = await vinger(mac);
    meld(c === d && c !== a, id + ': Mac gaat verder waar de iPhone was', 'nieuwe stand overgenomen');
  }
  await open(tel, 'BPRE'); const v0 = await versies(); await wacht(70000); meld(await versies() === v0, 'stilstaand toestel overschrijft niets (70 s)', 'nieuwe uploads: ' + (await versies() - v0));
  meld(!mac.fouten.length && !tel.fouten.length, 'geen foutmeldingen in de app', [...mac.fouten, ...tel.fouten].slice(0, 3).join(' | '));
} catch (e) { meld(false, 'test afgebroken', e.message); }
finally { await browser?.close(); web.kill(); kluis.kill(); }
console.log(fout ? `\n${fout} FOUT` : '\nALLES GOED'); process.exit(fout ? 1 : 0);
