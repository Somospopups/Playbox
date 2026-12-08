/* ============================================================
   Playbox — lógica del launcher (consola)
   Navegación por D-pad (teclado / mando físico / celular),
   pairing por QR y biblioteca con favoritos.
   ============================================================ */
(() => {
  'use strict';

  // Build — debe coincidir con <meta name="pb-build"> en index.html (lo chequea npm test)
  const PB_VERSION = 'v040 · 06/12/2026';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* ---------------- estado ---------------- */
  const state = {
    screen: 'boot',            // boot | home | detail | pair | settings
    row: 0,
    col: 0,
    detailId: null,
    heroId: null,
    setFocus: 0,
    room: null,
    controllers: new Map(),    // id -> nombre
    playerOf: new Map(),       // id del mando -> índice de jugador (0..3) durante el juego
    game: null,                // juego emulado en curso
    favs: new Set(readJSON('nexo.favs', [])),
    sound: localStorage.getItem('nexo.sound') !== '0',
    ws: null,
    wsRetry: 0,
    wsTimer: null,
    bootDone: false,
  };

  function readJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  }
  function saveFavs() { localStorage.setItem('nexo.favs', JSON.stringify([...state.favs])); }

  /* ---------------- audio (sin assets) ---------------- */
  const sfx = {
    ctx: null,
    init() {
      if (!this.ctx) {
        try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch { /* ok */ }
      }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    },
    tone(f1, f2, dur, type = 'triangle', vol = 0.07) {
      if (!state.sound || !this.ctx) return;
      try {
        const t0 = this.ctx.currentTime;
        const o = this.ctx.createOscillator();
        const g = this.ctx.createGain();
        o.type = type;
        o.frequency.setValueAtTime(f1, t0);
        if (f2 && f2 !== f1) o.frequency.exponentialRampToValueAtTime(Math.max(1, f2), t0 + dur);
        g.gain.setValueAtTime(vol, t0);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
        o.connect(g); g.connect(this.ctx.destination);
        o.start(t0); o.stop(t0 + dur + 0.03);
      } catch { /* ok */ }
    },
    nav()    { this.tone(640, 880, 0.055, 'square', 0.04); },
    confirm(){ this.tone(520, 1040, 0.12, 'triangle', 0.08); },
    back()   { this.tone(420, 220, 0.1, 'sine', 0.06); },
    on()     { this.tone(660, 990, 0.16, 'sine', 0.08); },
    err()    { this.tone(200, 140, 0.2, 'sawtooth', 0.05); },
  };

  /* ---------------- toasts ---------------- */
  const toastsEl = $('#toasts');
  function toast(msg, kind = 'ok') {
    const el = document.createElement('div');
    el.className = 'toast' + (kind === 'ok' ? '' : ' ' + kind);
    el.textContent = msg;
    toastsEl.appendChild(el);
    setTimeout(() => {
      el.classList.add('out');
      setTimeout(() => el.remove(), 320);
    }, 2600);
    while (toastsEl.children.length > 3) toastsEl.firstChild.remove();
  }

  /* ---------------- biblioteca ---------------- */
  const getGame = (id) => GAMES.find((g) => g.id === id);

  /* Catálogo dinámico: /api/catalog combina Drive con los estáticos.
     Si no hay (legacy / Drive caído), GAMES sigue siendo el estático;
     legacyHidden/legacyOverrides aplican lo que el admin cambió. */
  async function loadCatalog() {
    try {
      const r = await fetch('/api/catalog', { cache: 'no-store' });
      if (!r.ok) return;
      const data = await r.json();
      if (!data) return;
      const legacyState = { hidden: data.legacyHidden || [], overrides: data.legacyOverrides || {} };
      if (data.source === 'legacy') {
        GAMES = combineCatalog([], legacyState);
      } else {
        if (!Array.isArray(data.games)) return;
        if (data.source !== 'combined' && data.source !== 'drive') return;
        GAMES = combineCatalog(data.games, legacyState);
      }
      if (state.col > GAMES.length - 1) state.col = Math.max(0, GAMES.length - 1);
      state.heroId = null;
      if (state.screen === 'home' || state.screen === 'boot') renderHome();
    } catch { /* fallback controlado: queda el catálogo estático */ }
  }

  function flowList() {
    /* carrusel único: arcade primero, después familia */
    return GAMES.map((g) => g.id);
  }

  const homeEl = $('#home');

  function currentTileId() {
    const list = flowList();
    return list[state.col];
  }

  function updateHero() {
    const heroTitle = $('#heroTitle');
    if (!heroTitle) return;
    const g = getGame(currentTileId());
    if (!g || state.heroId === g.id) return;
    state.heroId = g.id;
    const art = $('#heroArt');
    if (art) {
      art.style.opacity = '0';
      const loader = new Image();
      loader.onload = () => {
        if (state.heroId !== g.id) return;
        art.src = g.cover;
        art.style.opacity = '1';
      };
      loader.onerror = () => { art.style.opacity = '0'; };
      loader.src = g.cover;
    }
    heroTitle.textContent = g.title;
    const meta = $('#heroMeta');
    const icons = '<span class="hero-meta-icons" aria-hidden="true">' +
      '<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/><path d="M12 7v10M9 9.5h5a2 2 0 0 1 0 4h-4"/></svg>' +
      '<svg viewBox="0 0 24 24"><circle cx="8" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M2.5 19a5.5 5.5 0 0 1 11 0M14 15a4.5 4.5 0 0 1 7.5 3.5"/></svg>' +
      '<svg viewBox="0 0 24 24"><path d="M7 4h10v3H7zM5 8h14v11H5z"/><path d="M8 12h5m-2.5-2.5v5M16 12h.01"/></svg></span>';
    if (meta) meta.innerHTML = '<span>' + g.year + '  ·  ' + g.players + ' PLAYERS  ·  ' + g.genre.toUpperCase() + '</span>' + icons +
      (g.verified === false ? '<span class="hero-warn" title="Core sin verificar en Playbox">sin verificar</span>' : '');
    const shotsEl = $('#uniShots');
    if (shotsEl) {
      shotsEl.innerHTML = (g.shots || [])
        .map((s) => `<img src="${s}" alt="" loading="lazy" onerror="this.remove()">`)
        .join('');
    }
    const desc = $('#uniDesc');
    if (desc) desc.textContent = g.desc;
  }

  /* cover flow3D: cada portada se posiciona según su distancia al foco */
  function layoutFlow() {
    const items = $$('.cf-item');
    const stage = $('#cfStage');
    const n = items.length;
    if (!n || !stage) return;

    // Abanico de cinco carátulas: foco al frente, dos anteriores y dos siguientes.
    const stageWidth = stage.clientWidth || stage.getBoundingClientRect().width;
    const cardWidth = items[0].offsetWidth || 170;
    const desktopPresentation = window.matchMedia('(min-width: 761px)').matches;
    const centerX = stageWidth * (desktopPresentation ? 0.58 : 0.46);
    const step = Math.min(cardWidth * 0.36, stageWidth * 0.16);
    const selectedId = currentTileId();
    const selectedIndex = items.findIndex((el) => el.dataset.game === selectedId);
    const sel = selectedIndex >= 0 ? selectedIndex : state.col;

    items.forEach((el, i) => {
      let off = i - sel;
      if (off > n / 2) off -= n;
      if (off < -n / 2) off += n;
      const layer = Math.abs(off);
      const isSelected = el.dataset.game === selectedId;
      const visible = layer <= 2;
      const scale = layer === 0 ? 1.03 : layer === 1 ? 0.87 : 0.73;
      // Rotación espejo: ambas caras vecinas giran hacia el juego enfocado.
      const turn = off === 0 ? 0 : (off < 0 ? -1 : 1) * (layer === 1 ? 28 : 38);
      const depth = layer === 0 ? 90 : layer === 1 ? 24 : 0;
      const x = off * step;

      el.style.left = centerX + 'px';
      el.style.top = desktopPresentation ? '52%' : '50%';
      el.style.opacity = visible ? (layer === 0 ? '1' : layer === 1 ? '.92' : '.78') : '0';
      el.style.pointerEvents = visible ? 'auto' : 'none';
      el.tabIndex = visible ? 0 : -1;
      el.setAttribute('aria-hidden', String(!visible));
      el.setAttribute('aria-current', String(isSelected));
      el.style.transform = `translate(-50%, -50%) translateX(${x}px) translateZ(${depth}px) rotateY(${turn}deg) scale(${scale})`;
      el.style.zIndex = isSelected ? '100' : String(20 - layer);
      el.classList.toggle('is-focus', isSelected);
    });
  }

  let flowResizeTimer;
  window.addEventListener('resize', () => {
    clearTimeout(flowResizeTimer);
    flowResizeTimer = setTimeout(layoutFlow, 80);
  });

  function renderHome() {
    const list = flowList();
    state.col = clamp(state.col, 0, Math.max(0, list.length - 1));
    const items = list.map((id, ci) => {
      const g = getGame(id);
      return `<button class="cf-item${ci === state.col ? ' is-focus' : ''}" data-game="${g.id}" data-r="0" data-c="${ci}"
          style="--c1:${g.color1};--c2:${g.color2}" aria-label="${g.title}">
        <span class="cf-tilt">
          <img src="${g.cover}" alt="" loading="lazy" onerror="this.style.display='none'">
        </span>
        ${state.favs.has(g.id) ? '<span class="cf-heart">♥</span>' : ''}
      </button>`;
    }).join('');

    homeEl.innerHTML = `
      <div class="launcher">
        <div class="cf-backdrop" aria-hidden="true"><img id="heroArt" alt=""></div>
        <div class="uni-grid">
          <div class="uni-titles">
            <h1 class="hero-title" id="heroTitle"></h1>
            <div class="hero-meta" id="heroMeta"></div>
          </div>
          <div class="screen-body">
            <aside class="uni-left">
              <div class="uni-shots" id="uniShots" aria-label="Capturas"></div>
            </aside>
            <p class="uni-desc" id="uniDesc"></p>
            <div class="uni-right">
              <div class="cf-stage" id="cfStage">
                <div class="cf-track">${items}</div>
              </div>
            </div>
          </div>
          <div class="screen-footer" aria-label="Controles del launcher">
            <span class="footer-action"><b>A</b><span>JUGAR</span></span>
            <span class="footer-action"><b>B</b><span>VOLVER</span></span>
          </div>
        </div>
      </div>`;

    /* hover 3D: la portada se inclina hacia el cursor */
    const stage = $('#cfStage');
    stage.addEventListener('mousemove', (e) => {
      const item = e.target.closest('.cf-item');
      if (!item) return;
      const tilt = item.querySelector('.cf-tilt');
      if (!tilt) return;
      const r = item.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width - 0.5;
      const py = (e.clientY - r.top) / r.height - 0.5;
      tilt.style.setProperty('--tiltY', (px * -26).toFixed(1) + 'deg');
      tilt.style.setProperty('--tiltX', (py * 18).toFixed(1) + 'deg');
    });
    stage.addEventListener('mouseleave', () => {
      $$('.cf-tilt').forEach((t) => {
        t.style.setProperty('--tiltY', '0deg');
        t.style.setProperty('--tiltX', '0deg');
      });
    });

    state.heroId = null;
    state.row = 0;
    updateHero();
    moveFocus(false);
  }

  function moveFocus() {
    layoutFlow();
    updateHero();
  }

  function navHome(dir) {
    const len = flowList().length;
    if (!len) return;
    /* navegación circular: el carrusel no tiene fin */
    if (dir === 'left') state.col = (state.col - 1 + len) % len;
    else if (dir === 'right') state.col = (state.col + 1) % len;
    else return; /* arriba/abajo: un solo carrusel */
    moveFocus();
    sfx.nav();
  }

  /* ---------------- detalle ---------------- */
  /* detalle unificado en el home — sin pantalla aparte */
  function openDetail(id) { state.detailId = id; }
  function closeDetail() { /* no-op */ }

  function playGame() {
    const g = getGame(state.detailId);
    if (!g) return;
    if (g.emulator) { launchEmulatorGame(g); return; }
    $('#loaderTitle').textContent = g.title;
    $('#loader').hidden = false;
    sfx.confirm();
    setTimeout(() => {
      $('#loader').hidden = true;
      toast(`«${g.title}» estará disponible en la próxima etapa`, 'info');
    }, 1500);
  }

  /* ---------------- modo juego (emulador) ---------------- */
  function gameFs(on) {
    try {
      if (on) {
        const el = document.documentElement;
        const req = el.requestFullscreen || el.webkitRequestFullscreen;
        if (req && !document.fullscreenElement && !document.webkitFullscreenElement) {
          Promise.resolve(req.call(el, { navigationUI: 'hide' })).then(() => {
            try {
              if (screen.orientation && screen.orientation.lock) {
                screen.orientation.lock('landscape').catch(() => {});
              }
            } catch {}
          }).catch(() => {});
        }
      } else {
        try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch {}
        const exit = document.exitFullscreen || document.webkitExitFullscreen;
        if (exit && document.fullscreenElement) Promise.resolve(exit.call(document)).catch(() => {});
      }
    } catch {}
  }

  const gameView = $('#gameView');

  function launchEmulatorGame(g) {
    sfx.confirm();
    enterGameMode(g);
  }

  function enterGameMode(g) {
    clearMenuRepeatTimers();
    state.game = g;
    state.screen = 'game';
    syncQrFab();
    state.playerOf.clear();
    $('#gameName').textContent = g.title;
    gameView.hidden = false;
    const fb = document.querySelector('.float-bar');
    if (fb) fb.hidden = true;
    gameFs(true);
    renderGameChips();
    assignPlayers();

    const labels = { select: 'MONEDA', start: 'START' };
    window.NexoGame.start(g, {
      onReady: () => renderGameChips(),
    });
    // avisar a los mandos ya asignados (y a los que entren después)
    broadcastAssignments(labels);
    sfx.on();
  }

  function maxPlayers() {
    return (state.game && state.game.emulator && state.game.emulator.maxPlayers) || 4;
  }

  function assignPlayers() {
    if (!state.game || state.screen !== 'game') return;
    const max = maxPlayers();
    const used = new Set(state.playerOf.values());
    let unsassigned = 0;
    for (const id of state.controllers.keys()) {
      if (state.playerOf.has(id)) continue;
      let slot = -1;
      for (let p = 0; p < max; p++) { if (!used.has(p)) { slot = p; break; } }
      if (slot === -1) { unsassigned++; continue; }
      state.playerOf.set(id, slot);
      used.add(slot);
    }
    renderGameChips();
    if (unsassigned > 0) toast('Hay mandos de más: solo entran ' + max + ' jugadores', 'info');
  }

  function controllerProfile(game) {
    const explicit = game && game.emulator && (game.emulator.controllerProfile || game.emulator.system);
    const source = String(explicit || (game && game.cat) || '').toLowerCase();
    if (/mame|arcade|fbneo|neogeo/.test(source)) return 'mame';
    if (/sega|genesis|megadrive|mega-drive/.test(source)) return 'sega';
    if (/snes|super-nintendo|supernintendo/.test(source)) return 'snes';
    if (/gameboy|game-boy|\bgb\b/.test(source)) return 'gameboy';
    if (/nes|family|familia/.test(source)) return 'family';
    return 'family';
  }

  function broadcastAssignments(labels) {
    for (const [id, player] of state.playerOf) {
      sendWS({
        t: 'to-controller',
        id,
        msg: { t: 'assigned', player: player + 1, game: state.game.title, system: controllerProfile(state.game), labels: labels || {} },
      });
    }
  }

  function renderGameChips() {
    const max = maxPlayers();
    const chips = [];
    for (let p = 0; p < max; p++) {
      let name = null;
      for (const [id, idx] of state.playerOf) {
        if (idx === p) { name = state.controllers.get(id); break; }
      }
      chips.push(`<span class="gchip${name ? ' on' : ''}">P${p + 1}${name ? ' · ' + escapeHtml(name) : ''}</span>`);
    }
    $('#gameChips').innerHTML = chips.join('');
  }

  let exitingGame = false;
  async function exitGame() {
    if (state.screen !== 'game' || exitingGame) return;
    clearMenuRepeatTimers();
    exitingGame = true;
    const wasGame = state.game;
    gameFs(false);
    gameView.hidden = true;
    const fb = document.querySelector('.float-bar');
    if (fb) fb.hidden = false;
    try { await window.NexoGame.exit(); } catch { /* ok */ }
    sendWS({ t: 'to-controllers', msg: { t: 'unassigned' } });
    state.playerOf.clear();
    state.game = null;
    state.screen = 'home';
    syncQrFab();
    exitingGame = false;
    toast('Saliste de ' + (wasGame ? wasGame.title : 'juego'), 'info');
    sfx.back();
  }

  const menuRepeatTimers = new Map();
  function clearMenuRepeatTimers() {
    for (const timer of menuRepeatTimers.values()) clearInterval(timer);
    menuRepeatTimers.clear();
  }
  const menuInputMap = {
    a: 'confirm', confirm: 'confirm', button1: 'confirm',
    lp: 'confirm', b: 'back', back: 'back', button2: 'back', mp: 'back',
    coin: 'start',
  };

  function routeGameInput(msg) {
    const rawBtn = String(msg.btn || '').toLowerCase();
    const phase = msg.phase === 'up' ? 'up' : 'down';

    // El botón MENÚ integrado en cada perfil es un atajo global de regreso al launcher.
    if (rawBtn === 'menu') {
      if (phase === 'down' && state.screen === 'game') exitGame();
      return;
    }

    if (state.screen !== 'game') {
      const btn = menuInputMap[rawBtn] || rawBtn;
      const repeatKey = `${msg.from || 'controller'}:${btn}`;
      if (phase === 'up') {
        const timer = menuRepeatTimers.get(repeatKey);
        if (timer) clearInterval(timer);
        menuRepeatTimers.delete(repeatKey);
        return;
      }
      if (!state.bootDone && state.screen === 'boot') { finishBoot(); return; }
      press(btn);
      if (['up', 'down', 'left', 'right'].includes(btn) && !menuRepeatTimers.has(repeatKey)) {
        menuRepeatTimers.set(repeatKey, setInterval(() => {
          if (state.screen === 'game') return;
          press(btn);
        }, 220));
      }
      return;
    }

    const player = state.playerOf.get(msg.from);
    if (player === undefined) return; // mando sin hueco (5º celular)
    window.NexoGame.setButton(player, msg.btn, phase === 'down');
  }

  function confirmAction() {
    if (state.screen === 'home') {
      const id = currentTileId();
      if (id) { state.detailId = id; playGame(); }
    } else if (state.screen === 'settings') {
      activateSetting(state.setFocus);
    } else if (state.screen === 'pair') {
      // sin acción central: B cierra
      sfx.nav();
    }
  }

  function backAction() {
    if (state.screen === 'pair') closePair();
    else if (state.screen === 'settings') closeSettings();
    else if (state.screen === 'home') sfx.back();
  }

  /* ---------------- pairing ---------------- */
  const pairEl = $('#pair');

  function openPair() {
    if (state.screen === 'pair') return;
    if (state.screen === 'settings') closeSettingsSilent();
    state.screen = 'pair';
    syncQrFab();
    updateRoomUI();
    renderCtrlList();
    pairEl.hidden = false;
    requestAnimationFrame(() => pairEl.classList.add('is-open'));
    sfx.confirm();
  }

  function closePair() {
    if (state.screen !== 'pair') return;
    pairEl.classList.remove('is-open');
    setTimeout(() => { pairEl.hidden = true; }, 250);
    state.screen = 'home';
    syncQrFab();
    moveFocus();
    sfx.back();
  }

  function closeDetailSilent() { /* no-op */ }
  function closeSettingsSilent() {
    settingsEl.classList.remove('is-open');
    settingsEl.hidden = true;
  }

  function syncQrFab() {
    const fab = $('#qrFab');
    if (!fab) return;
    const hide = state.screen === 'pair' || state.screen === 'settings' || state.screen === 'game';
    fab.classList.toggle('is-hidden', hide);
    const fi = $('#qrFabImg');
    if (fi && !fi.src) {
      fi.src = (typeof ARENA_QR !== 'undefined')
        ? ARENA_QR
        : '/api/qr?data=' + encodeURIComponent(location.origin + '/');
    }
  }

  function updateRoomUI() {
    if (!state.room) return;
    const rl = $('#roomLabel');
    if (rl) rl.textContent = state.room;
    const rc = $('#roomCode');
    if (rc) rc.textContent = state.room.split('').join(' ');
    const url = location.origin + '/controller.html?room=' + state.room;
    $('#pairUrl').textContent = url;
    const img = $('#qrImg');
    img.classList.remove('ready');
    $('#qrSkeleton').style.display = '';
    img.onload = () => {
      img.classList.add('ready');
      $('#qrSkeleton').style.display = 'none';
    };
    img.src = '/api/qr?data=' + encodeURIComponent(url);
    const fabImg = $('#qrFabImg');
    if (fabImg) fabImg.src = img.src;
    const fc = $('#qrFabCode');
    if (fc) fc.textContent = state.room;
    syncQrFab();
  }

  function renderCtrlList() {
    const list = $('#ctrlList');
    const items = [...state.controllers.entries()];
    $('#ctrlCount').textContent = items.length;
    $('#ctrlChip').classList.toggle('has-ctrls', items.length > 0);
    $('#qrStatus').innerHTML = items.length
      ? `<span class="pulse"></span> ${items.length} mando${items.length > 1 ? 's' : ''} conectado${items.length > 1 ? 's' : ''}`
      : '<span class="pulse"></span> Esperando mandos…';

    if (!items.length) {
      list.innerHTML = '<li class="ctrl-empty">Aún no hay mandos. ¡Escanea el QR!</li>';
      return;
    }
    list.innerHTML = items.map(([id, name]) => {
      const initial = (name.trim()[0] || '?').toUpperCase();
      return `<li>
        <span class="ctrl-avatar">${initial}</span>
        <span class="ctrl-name">${escapeHtml(name)}</span>
        <span class="ctrl-tag">listo</span>
        <button class="ctrl-kick" data-kick="${id}" title="Desconectar">✕</button>
      </li>`;
    }).join('');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  /* ---------------- ajustes ---------------- */
  const settingsEl = $('#settings');
  const setItems = $$('.set-item[data-set]');

  function openSettings() {
    if (state.screen === 'settings') return;
    if (state.screen === 'pair') { pairEl.classList.remove('is-open'); pairEl.hidden = true; }
    state.screen = 'settings';
    syncQrFab();
    state.setFocus = 0;
    syncSoundSwitch();
    updateSetFocus();
    settingsEl.hidden = false;
    requestAnimationFrame(() => settingsEl.classList.add('is-open'));
    sfx.confirm();
  }

  function closeSettings() {
    if (state.screen !== 'settings') return;
    settingsEl.classList.remove('is-open');
    setTimeout(() => { settingsEl.hidden = true; }, 250);
    state.screen = 'home';
    syncQrFab();
    moveFocus();
    sfx.back();
  }

  function updateSetFocus() {
    setItems.forEach((el, i) => el.classList.toggle('is-focus', i === state.setFocus));
  }

  function navSettings(dir) {
    if (dir === 'up') state.setFocus = clamp(state.setFocus - 1, 0, setItems.length - 1);
    else if (dir === 'down') state.setFocus = clamp(state.setFocus + 1, 0, setItems.length - 1);
    else return sfx.nav();
    updateSetFocus();
    sfx.nav();
  }

  function activateSetting(i) {
    const kind = setItems[i] && setItems[i].dataset.set;
    if (kind === 'sound') {
      state.sound = !state.sound;
      localStorage.setItem('nexo.sound', state.sound ? '1' : '0');
      syncSoundSwitch();
      if (state.sound) sfx.confirm(); else sfx.nav();
      toast(state.sound ? 'Sonido activado' : 'Sonido desactivado', 'info');
    } else if (kind === 'wipe') {
      state.favs.clear();
      saveFavs();
      renderHome();
      toast('Favoritos borrados', 'info');
      sfx.back();
    } else if (kind === 'admin') {
      sfx.confirm();
      location.href = '/admin';
    }
  }

  function syncSoundSwitch() {
    $('#swSound').setAttribute('aria-checked', state.sound ? 'true' : 'false');
  }

  /* ---------------- navegación D-pad ---------------- */
  function nav(dir) {
    if (state.screen === 'boot') { finishBoot(); return; }
    if (state.screen === 'home') navHome(dir);
    else if (state.screen === 'settings') navSettings(dir);
    else if (state.screen === 'pair') {
      if (dir) sfx.nav();
    }
  }

  function press(btn, phase = 'down') {
    if (phase !== 'down') return;
    switch (btn) {
      case 'up': case 'down': case 'left': case 'right': nav(btn); break;
      case 'confirm': confirmAction(); break;
      case 'back': backAction(); break;
      case 'start':
        if (state.screen === 'pair') closePair();
        else openPair();
        break;
      case 'select':
        if (state.screen === 'settings') closeSettings();
        else openSettings();
        break;
    }
  }

  /* ---------------- teclado ---------------- */
  const KEYMAP = {
    ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right',
    w: 'up', W: 'up', s: 'down', S: 'down', a: 'left', A: 'left', d: 'right', D: 'right',
    Enter: 'confirm', ' ': 'confirm', Spacebar: 'confirm',
    Escape: 'back', Backspace: 'back',
    q: 'start', Q: 'start', p: 'select', P: 'select',
  };

  window.addEventListener('keydown', (e) => {
    if (e.target && /^(INPUT|TEXTAREA)$/.test(e.target.tagName)) return;

    // En pleno juego: RetroKit maneja el teclado; nosotros solo el botón de salir
    if (state.screen === 'game') {
      if (e.key === 'Escape' || e.key === 'Backspace') {
        e.preventDefault();
        exitGame();
      }
      return;
    }

    const btn = KEYMAP[e.key];
    if (!btn) return;
    if (e.repeat && (btn === 'confirm' || btn === 'back' || btn === 'start' || btn === 'select')) return;
    e.preventDefault();
    sfx.init();
    if (!state.bootDone && state.screen === 'boot') { finishBoot(); return; }
    press(btn);
  }, { passive: false });

  // repeat suave para flechas mantenido (además del repeat nativo)
  // (el repeat nativo ya llega; lo dejamos pasar para directions)

  /* ---------------- ratón / táctil ---------------- */
  document.addEventListener('pointerdown', () => sfx.init(), { once: true, capture: true });

  homeEl.addEventListener('click', (e) => {
    const tile = e.target.closest('[data-game]');
    if (!tile) return;
    const ci = Number(tile.dataset.c);
    if (ci !== state.col) {
      /* portada de costado → se centra (selección de lado a lado) */
      state.row = 0;
      state.col = ci;
      moveFocus();
      sfx.nav();
      return;
    }
    state.detailId = tile.dataset.game;
    playGame();
  });
  homeEl.addEventListener('mouseover', (e) => {
    const tile = e.target.closest('[data-game]');
    if (!tile) return;
    const ci = Number(tile.dataset.c);
    if (ci === state.col) return;
    state.row = 0;
    state.col = ci;
    moveFocus();
  });

  $('#btnBack').addEventListener('click', closeDetail);
  const dc = $('#detailCover');
  if (dc) dc.addEventListener('click', () => playGame());
  $('#gearChip').addEventListener('click', openSettings);
  const qf = $('#qrFab');
  if (qf) qf.addEventListener('click', openPair);
  const cc = $('#ctrlChip');
  if (cc) cc.addEventListener('click', openPair);
  $('#pairClose').addEventListener('click', closePair);
  $('#setClose').addEventListener('click', closeSettings);
  pairEl.addEventListener('click', (e) => { if (e.target === pairEl) closePair(); });
  settingsEl.addEventListener('click', (e) => { if (e.target === settingsEl) closeSettings(); });

  $('#btnCopy').addEventListener('click', async () => {
    const url = $('#pairUrl').textContent;
    try {
      await navigator.clipboard.writeText(url);
      toast('Enlace copiado');
    } catch {
      toast('No se pudo copiar: ' + url, 'err');
    }
    sfx.confirm();
  });

  $('#ctrlList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kick]');
    if (!b) return;
    sendWS({ t: 'kick', id: b.dataset.kick });
    sfx.back();
  });

  $('#swSound').addEventListener('click', () => activateSetting(0));
  $('#btnWipe').addEventListener('click', () => activateSetting(1));

  // --- juego ---
  $('#gameExit').addEventListener('click', exitGame);
  $('#gameRetry').addEventListener('click', () => { window.NexoGame.retry(); sfx.confirm(); });
  $('#gameAltCore').addEventListener('click', () => {
    const alt = state.game && state.game.emulator && state.game.emulator.altCore;
    if (alt) { window.NexoGame.retry(alt); sfx.confirm(); }
  });
  setItems.forEach((el, i) => {
    if (el.dataset.set === 'sound' || el.dataset.set === 'admin') {
      el.addEventListener('click', (e) => {
        // el switch ya tiene su propio handler; evitar doble toggle por burbujeo
        if (e.target.closest('#swSound')) return;
        activateSetting(i);
      });
    }
  });

  /* ---------------- mando físico (Gamepad API) ---------------- */
  const prevPads = new Map();
  function pollPads() {
    const gameMode = state.screen === 'game';
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (const gp of pads) {
      if (!gp) continue;
      let prev = prevPads.get(gp.index);
      if (!prev) prev = { buttons: [], sx: 0, sy: 0 };
      const now = gp.buttons.map((b) => b.pressed);
      if (!gameMode) {
        const map = { 12: 'up', 13: 'down', 14: 'left', 15: 'right', 0: 'confirm', 1: 'back', 9: 'start', 8: 'select' };
        for (const key of Object.keys(map)) {
          const i = Number(key);
          if (now[i] && !prev.buttons[i]) press(map[key]);
        }
        const ax = gp.axes[0] || 0;
        const ay = gp.axes[1] || 0;
        const qx = ax < -0.5 ? -1 : ax > 0.5 ? 1 : 0;
        const qy = ay < -0.5 ? -1 : ay > 0.5 ? 1 : 0;
        if (qx !== prev.sx && qx !== 0) press(qx < 0 ? 'left' : 'right');
        if (qy !== prev.sy && qy !== 0) press(qy < 0 ? 'up' : 'down');
        prevPads.set(gp.index, { buttons: now, sx: qx, sy: qy });
      } else {
        // en juego, RetroKit lee los gamepads físicos por su cuenta
        prevPads.set(gp.index, { buttons: now, sx: 0, sy: 0 });
      }
    }
    requestAnimationFrame(pollPads);
  }
  requestAnimationFrame(pollPads);

  window.addEventListener('gamepadconnected', (e) => {
    const name = (e.gamepad.id || 'Mando').split('(')[0].trim().slice(0, 30);
    toast(`Mando detectado · ${name}`);
    sfx.on();
  });

  /* ---------------- red / WebSocket ---------------- */
  function sendWS(obj) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) state.ws.send(JSON.stringify(obj));
  }

  async function initNet() {
    try {
      const res = await fetch('/api/room', { method: 'POST' });
      const data = await res.json();
      state.room = data.room;
      state.wsRetry = 0;
      updateRoomUI();
      wsConnect();
    } catch {
      toast('Sin conexión con el servidor', 'err');
      sfx.err();
      setTimeout(initNet, 3000);
    }
  }

  function wsConnect() {
    if (!state.room) return;
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    let ws;
    try { ws = new WebSocket(proto + '//' + location.host + '/ws'); }
    catch { scheduleReconnect(); return; }
    state.ws = ws;

    ws.onopen = () => {
      state.wsRetry = 0;
      sendWS({ t: 'hello', role: 'console', room: state.room });
    };
    ws.onmessage = (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      handleServer(msg);
    };
    ws.onclose = () => {
      if (state.ws === ws) scheduleReconnect();
    };
    ws.onerror = () => { /* onclose handles it */ };
  }

  function scheduleReconnect() {
    if (!state.room) return;
    const delay = Math.min(8000, 1000 * 2 ** state.wsRetry++);
    clearTimeout(state.wsTimer);
    state.wsTimer = setTimeout(() => {
      if (state.wsRetry === 1) { toast('Reconectando…', 'info'); }
      wsConnect();
    }, delay);
  }

  function handleServer(msg) {
    switch (msg.t) {
      case 'joined':
        if (msg.role === 'console') {
          state.controllers = new Map((msg.controllers || []).map((c) => [c.id, c.name]));
          renderCtrlList();
        }
        break;
      case 'replaced': {
        // otra pestaña tomó la sala: crear una nueva
        toast('Se abrió otra consola: generamos una sala nueva', 'info');
        state.room = null;
        clearTimeout(state.wsTimer);
        initNet();
        break;
      }
      case 'controller-joined':
      case 'controller-left': {
        state.controllers = new Map((msg.controllers || []).map((c) => [c.id, c.name]));
        renderCtrlList();
        if (msg.t === 'controller-joined') {
          toast(`Mando conectado · ${msg.name}`);
          sfx.on();
          if (state.screen === 'game') {
            const before = state.playerOf.size;
            assignPlayers();
            if (state.playerOf.size > before) {
              // avisar al recién llegado (o a todos, es más simple y seguro)
              broadcastAssignments({ select: 'MONEDA', start: 'START' });
            }
          }
        } else {
          if (state.playerOf.has(msg.id)) {
            state.playerOf.delete(msg.id);
            broadcastAssignments({ select: 'MONEDA', start: 'START' });
          }
          toast('Mando desconectado', 'info');
          sfx.back();
          if (state.screen === 'game') renderGameChips();
        }
        break;
      }
      case 'input':
        routeGameInput(msg);
        break;
      case 'room-closed':
        break;
      case 'error':
        break;
    }
  }

  /* ---------------- reloj ---------------- */
  function tickClock() {
    const el = $('#clock');
    const d = new Date();
    el.textContent = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    el.setAttribute('datetime', d.toISOString());
  }

  /* ---------------- arranque ---------------- */
  /* restaurar el ROM al servidor desde este navegador si falta (despliegue nuevo) */
  async function autoRestoreRom() {
    if (!window.NexoIDB) return;
    try {
      const r = await fetch('/api/games');
      if (!r.ok) return;
      const { games } = await r.json();
      for (const g of games) {
        if (g.ready) continue;
        const saved = await NexoIDB.getRom(g.rom);
        if (!saved || !saved.bytes || !saved.pin) continue;
        const up = await fetch('/api/rom-upload?name=' + encodeURIComponent(g.rom), {
          method: 'POST',
          headers: { 'x-rom-pin': saved.pin, 'content-type': 'application/zip' },
          body: saved.bytes,
        });
        if (up.ok) toast('«' + g.rom + '» restaurado de este navegador ✓', 'info');
      }
    } catch { /* ok */ }
  }

  function finishBoot() {
    if (state.bootDone) return;
    state.bootDone = true;
    const bootEl = $('#boot');
    bootEl.classList.add('is-hidden');
    setTimeout(() => { bootEl.hidden = true; }, 700);
    state.screen = 'home';
    syncQrFab();
    moveFocus(false);
    autoRestoreRom();
  }

  function init() {
    const about = $('#aboutVersion');
    if (about) about.textContent = PB_VERSION;
    const vt = $('#verTag');
    if (vt) vt.textContent = PB_VERSION;
    renderHome();
    loadCatalog();
    tickClock();
    setInterval(tickClock, 15000);
    syncSoundSwitch();
    initNet();

    // Intro POPUPS en cada carga: se puede saltar con clic/botón; respeta movimiento reducido.
    const bootEl = $('#boot');
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const editorPreview = new URLSearchParams(location.search).has('layoutEditorPreview');
    if (reduced || editorPreview) {
      if (bootEl) { bootEl.classList.add('is-hidden'); bootEl.hidden = true; }
      finishBoot();
    } else {
      if (bootEl) bootEl.addEventListener('click', finishBoot);
      /* deja ver la entrada de POPUPS y el INSERT COIN antes de cargar el launcher */
      setTimeout(finishBoot, 2800);
    }
  }

  init();
})();
