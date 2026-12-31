// Trofeeën (RetroAchievements-stijl) & Switch-stijl Foto-Album (100% offline IndexedDB)
(() => {
  const TROFEES = [
    { id: 'first_play',    pts: 10, title: 'Avontuur Begonnen',     desc: 'Start je eerste spel in Tarik Games' },
    { id: 'play_gba',      pts: 15, title: 'GBA Klassieker',        desc: 'Speel een Game Boy Advance spel' },
    { id: 'play_ds',       pts: 15, title: 'Dubbel Scherm',         desc: 'Speel een Nintendo DS spel' },
    { id: 'play_snes',     pts: 25, title: '16-Bit Legende',        desc: 'Speel een Super Nintendo (SNES) spel' },
    { id: 'first_photo',   pts: 15, title: 'Eerste Snapshot',       desc: 'Maak je eerste foto voor het Switch-album' },
    { id: 'album_5',       pts: 30, title: 'Verzamelaar',           desc: 'Bewaar 5 speelmomenten in je Foto-Album' },
    { id: 'shader_hd',     pts: 20, title: 'Haarscherp HD',         desc: 'Probeer de HD Smooth of Retro CRT shader uit' },
    { id: 'speed_demon',   pts: 15, title: 'Turbo Snelheid',        desc: 'Gebruik de versnel-knop tijdens het spelen' },
    { id: 'cheat_master',  pts: 20, title: 'Cheat-Meester',         desc: 'Zet een cheat aan tijdens het spelen' },
    { id: 'gids_helper',   pts: 15, title: 'Slimme Navigator',      desc: 'Open de Missie-Gids tijdens een spel' },
    { id: 'badge_1',       pts: 25, title: 'Eerste Gym Badge',      desc: 'Behaal je eerste Gym Badge' },
    { id: 'badge_4',       pts: 50, title: 'Halverwege!',           desc: 'Behaal 4 Gym Badges in een Pokémon-spel' },
    { id: 'badge_8',       pts: 100, title: 'Pokémon Kampioen',     desc: 'Behaal alle 8 Gym Badges' },
    { id: 'full_team',     pts: 30, title: 'Volledig Team',         desc: 'Speel met een team van 6 Pokémon' },
    { id: 'controller_ok', pts: 20, title: 'Pro Controller',        desc: 'Koppel een 8BitDo of Bluetooth-controller' },
    { id: 'cloud_hero',    pts: 20, title: 'Overal Doorspelen',     desc: 'Speel met Cloud-sync ingeschakeld' }
  ];

  const MAX_PHOTOS = 36;
  let ctx = null;
  let unlocked = {};
  let photos = [];
  let toastQueue = [];
  let toastBusy = false;

  const $ = id => document.getElementById(id);

  async function init(options) {
    ctx = options || {};
    unlocked = (await ctx.db?.get('trofees:v1')) || {};
    photos = (await ctx.db?.get('album:v1')) || [];
    updateCounts();
    wireUI();
  }

  function totalPoints() {
    return TROFEES.reduce((sum, t) => sum + (unlocked[t.id] ? t.pts : 0), 0);
  }

  function updateCounts() {
    const done = TROFEES.filter(t => unlocked[t.id]).length;
    const pts = totalPoints();
    const tc = $('nav-trofee-count');
    if (tc) tc.textContent = `${done}/${TROFEES.length}`;
    const ac = $('nav-album-count');
    if (ac) ac.textContent = String(photos.length);
    const mt = $('trofee-summary');
    if (mt) mt.textContent = `${done} van ${TROFEES.length} behaald · ${pts} pt`;
    const bar = $('trofee-bar');
    if (bar) bar.style.width = Math.round((done / TROFEES.length) * 100) + '%';
  }

  function showNextToast() {
    if (toastBusy || !toastQueue.length) return;
    const t = toastQueue.shift();
    const el = $('trofee-toast');
    if (!el) return;
    toastBusy = true;
    $('tt-pts').textContent = '+' + t.pts;
    $('tt-title').textContent = t.title;
    $('tt-desc').textContent = t.desc;
    el.hidden = false;
    requestAnimationFrame(() => el.classList.add('show'));
    setTimeout(() => {
      el.classList.remove('show');
      setTimeout(() => {
        el.hidden = true;
        toastBusy = false;
        showNextToast();
      }, 260);
    }, 3400);
  }

  async function unlock(id) {
    const t = TROFEES.find(x => x.id === id);
    if (!t || unlocked[id]) return false;
    unlocked[id] = Date.now();
    await ctx?.db?.set('trofees:v1', unlocked);
    updateCounts();
    toastQueue.push(t);
    showNextToast();
    return true;
  }

  function checkGameplay({ kind, badges, teamCount, cloudOn }) {
    unlock('first_play');
    if (kind === 'gba') unlock('play_gba');
    if (kind === 'ds') unlock('play_ds');
    if (kind === 'snes') unlock('play_snes');
    if (cloudOn) unlock('cloud_hero');
    if (badges >= 1) unlock('badge_1');
    if (badges >= 4) unlock('badge_4');
    if (badges >= 8) unlock('badge_8');
    if (teamCount >= 6) unlock('full_team');
  }

  function renderTrofees() {
    updateCounts();
    const list = $('trofee-list');
    if (!list) return;
    const sorted = [...TROFEES].sort((a, b) => (unlocked[b.id] ? 1 : 0) - (unlocked[a.id] ? 1 : 0));
    list.innerHTML = sorted.map(t => {
      const done = !!unlocked[t.id];
      const dt = done ? new Date(unlocked[t.id]).toLocaleDateString('nl-NL', { day: 'numeric', month: 'short' }) : 'Nog te behalen';
      return `
        <div class="tr-row ${done ? 'done' : ''}">
          <div class="tr-pts">+${t.pts}</div>
          <div class="tr-info">
            <div class="tr-name">${t.title}</div>
            <div class="tr-desc">${t.desc}</div>
          </div>
          <div class="tr-state">${done ? '✓ ' + dt : '—'}</div>
        </div>`;
    }).join('');
  }

  function openTrofees() {
    renderTrofees();
    const m = $('trofee-modal');
    if (m) m.hidden = false;
  }

  async function capturePhoto(gameName) {
    const snes = $('snes-lcd');
    const lcd = $('lcd');
    const src = (snes && !snes.hidden && snes.width > 0) ? snes : lcd;
    if (!src || !src.width || !src.height) {
      ctx?.toast?.('Start eerst een spel om een foto te maken');
      return null;
    }
    let dataUrl = '';
    try {
      const out = document.createElement('canvas');
      const scale = src.width < 400 ? 2 : 1;
      out.width = src.width * scale;
      out.height = src.height * scale;
      const octx = out.getContext('2d');
      octx.imageSmoothingEnabled = false;
      octx.drawImage(src, 0, 0, out.width, out.height);
      dataUrl = out.toDataURL('image/jpeg', 0.88);
    } catch {
      ctx?.toast?.('Foto maken mislukt');
      return null;
    }
    // Korte Switch-stijl sluiterflits
    const wrap = $('screen-wrap');
    if (wrap) {
      wrap.classList.add('shutter-flash');
      setTimeout(() => wrap.classList.remove('shutter-flash'), 160);
    }
    const item = {
      id: 'p_' + Date.now(),
      game: gameName || 'Tarik Games',
      at: Date.now(),
      img: dataUrl
    };
    photos.unshift(item);
    if (photos.length > MAX_PHOTOS) photos = photos.slice(0, MAX_PHOTOS);
    await ctx?.db?.set('album:v1', photos);
    updateCounts();
    ctx?.toast?.('Foto opgeslagen in Album');
    await unlock('first_photo');
    if (photos.length >= 5) await unlock('album_5');
    return item;
  }

  function renderAlbum() {
    updateCounts();
    const grid = $('album-grid');
    const empty = $('album-empty');
    if (!grid) return;
    if (empty) empty.hidden = photos.length > 0;
    grid.innerHTML = photos.map(p => {
      const dt = new Date(p.at).toLocaleString('nl-NL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
      return `
        <div class="alb-card" data-id="${p.id}">
          <img src="${p.img}" alt="${p.game}" loading="lazy">
          <div class="alb-foot">
            <div class="alb-meta">
              <div class="alb-game">${p.game}</div>
              <div class="alb-date">${dt}</div>
            </div>
            <div class="alb-acts">
              <a class="alb-btn" href="${p.img}" download="${p.game.replace(/[^a-z0-9]/gi,'_')}_${p.id}.jpg" title="Downloaden">↓</a>
              <button type="button" class="alb-btn del" data-del="${p.id}" title="Verwijderen">×</button>
            </div>
          </div>
        </div>`;
    }).join('');
    grid.querySelectorAll('[data-del]').forEach(btn => {
      btn.addEventListener('click', async () => {
        photos = photos.filter(x => x.id !== btn.dataset.del);
        await ctx?.db?.set('album:v1', photos);
        renderAlbum();
      });
    });
  }

  function openAlbum() {
    renderAlbum();
    const m = $('album-modal');
    if (m) m.hidden = false;
  }

  function wireUI() {
    $('nav-trofee')?.addEventListener('click', openTrofees);
    $('nav-album')?.addEventListener('click', openAlbum);
    $('open-trofee')?.addEventListener('click', openTrofees);
    $('open-album')?.addEventListener('click', openAlbum);
    $('trofee-close')?.addEventListener('click', () => { $('trofee-modal').hidden = true; });
    $('album-close')?.addEventListener('click', () => { $('album-modal').hidden = true; });
    $('trofee-modal')?.addEventListener('click', e => { if (e.target === $('trofee-modal')) $('trofee-modal').hidden = true; });
    $('album-modal')?.addEventListener('click', e => { if (e.target === $('album-modal')) $('album-modal').hidden = true; });
  }

  window.TrofeeAlbum = {
    init,
    unlock,
    checkGameplay,
    capturePhoto,
    openTrofees,
    openAlbum,
    getStats: () => ({ unlocked: Object.keys(unlocked).length, total: TROFEES.length, points: totalPoints(), photos: photos.length })
  };
})();
