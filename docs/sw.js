// Offline werken: app-bestanden bewaren. Saves gaan nooit via deze cache.
const VERSION = 'gba-speler-v33';
const FILES = ['./', 'index.html', 'style.css', 'app.js', 'audio-fix.js', 'controller.js', 'look.js', 'extra.js', 'kluis.js', './gids.js', 'trofee-album.js', 'qr.js', 'nostalgist.umd.min.js', 'gba-core.js', 'gba-core.wasm', 'noods-core.js', 'noods-core.wasm', 'covers/HTRK.jpg', 'covers/HTFR.jpg', 'covers/HTHG.jpg', 'covers/HTB2.jpg', 'covers/SMW.jpg', 'covers/ALTTP.jpg', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png', 'icon-512.png'];
self.addEventListener('install', e => { e.waitUntil(caches.open(VERSION).then(c => c.addAll(FILES))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k))))); self.clients.claim(); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // GitHub-API nooit cachen
  // Eerst online (nieuwste versie), anders uit de cache.
  e.respondWith(fetch(e.request).then(r => { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); return r; })
    .catch(() => caches.match(e.request, { ignoreSearch: true })));
});
