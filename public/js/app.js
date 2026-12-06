/* ============================================================
   NEXO — lógica del launcher (consola)
   Navegación por D-pad (teclado / mando físico / celular),
   pairing por QR y biblioteca con favoritos.
   ============================================================ */
(() => {
  'use strict';

  // Build — debe coincidir con <meta name="pb-build"> en index.html (lo chequea npm test)
  const PB_VERSION = 'v010 · 05/12/2026';

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

  /* ---------------- estado ---------------- */
  const state = {
    screen: 'boot',            // boot | home | detail | pair | settings
    row: 0,
    col: 0,
    detailId: null,
    detailAction: 0,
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

  function computeRows() {
    const rows = [
      { id: 'destacados', title: 'Destacados', games: GAMES.map((g) => g.id) },
      { id: 'recientes', title: 'Recién agregados', games: RECENT_IDS.slice() },
      { id: 'favoritos', title: 'Favoritos', games: [...state.favs] },
    ];
    return rows
      .map((r) => ({ ...r, games: r.games.filter((id) => getGame(id)) }))
      .filter((r) => r.games.length > 0);
  }

  const homeEl = $('#home');

  function renderHome() {
    const rows = computeRows();
    state.row = clamp(state.row, 0, Math.max(0, rows.length - 1));
    if (rows[state.row]) state.col = clamp(state.col, 0, rows[state.row].games.length - 1);
    homeEl.innerHTML = rows.map((r, ri) => {
      const tiles = r.games.map((id, ci) => {
        const g = getGame(id);
        const focus = ri === state.row && ci === state.col;
        return `<button class="tile${focus ? ' is-focus' : ''}" data-game="${g.id}" data-r="${ri}" data-c="${ci}"
            style="--c1:${g.color1};--c2:${g.color2}" aria-label="${g.title}">
          <img src="${g.cover}" alt="" loading="lazy" onerror="this.style.display='none'">
          <span class="tile-shade"></span>
          <span class="tile-meta">
            <span class="tile-genre">${g.genre}</span>
            <span class="tile-title">${g.title}</span>
          </span>
          ${state.favs.has(g.id) ? '<span class="tile-heart">♥</span>' : ''}
        </button>`;
      }).join('');
      return `<section class="row" data-row="${ri}">
        <h2 class="row-title">${r.title}</h2>
        <div class="track">${tiles}</div>
      </section>`;
    }).join('');
    moveFocus(false);
  }

  function moveFocus(scroll = true) {
    $$('.tile.is-focus').forEach((el) => el.classList.remove('is-focus'));
    const el = homeEl.querySelector(`.tile[data-r="${state.row}"][data-c="${state.col}"]`);
    if (!el) return;
    el.classList.add('is-focus');
    if (scroll) el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  }

  function navHome(dir) {
    const rows = computeRows();
    if (!rows.length) return;
    state.row = clamp(state.row, 0, rows.length - 1);
    const len = rows[state.row].games.length;
    if (dir === 'left') state.col = clamp(state.col - 1, 0, len - 1);
    else if (dir === 'right') state.col = clamp(state.col + 1, 0, len - 1);
    else if (dir === 'up' || dir === 'down') {
      const nr = clamp(state.row + (dir === 'down' ? 1 : -1), 0, rows.length - 1);
      if (nr === state.row) return;
      state.row = nr;
      state.col = clamp(state.col, 0, rows[nr].games.length - 1);
    }
    moveFocus();
    sfx.nav();
  }

  /* ---------------- detalle ---------------- */
  const detailEl = $('#detail');
  const detailActions = $$('#detailActions [data-act]');

  function openDetail(id) {
    const g = getGame(id);
    if (!g || state.screen === 'detail') return;
    state.detailId = id;
    state.detailAction = 0;

    $('#detailBg').style.setProperty('--c1', g.color1);
    $('#detailBg').style.setProperty('--c2', g.color2);
    const cover = $('#detailCover');
    cover.src = g.cover;
    cover.onerror = () => { cover.style.display = 'none'; };
    cover.style.display = '';
    $('#detailCoverWrap').style.setProperty('--c1', g.color1);
    $('#detailCoverWrap').style.setProperty('--c2', g.color2);
    $('#detailTitle').textContent = g.title;
    $('#detailDesc').textContent = g.desc;
    $('#detailTags').innerHTML =
      `<span class="tag accent">${g.genre}</span><span class="tag">${g.year}</span><span class="tag">${g.players} jugadores</span>`;
    $('#detailStats').innerHTML =
      `<div>Jugadores<b>${g.players}</b></div><div>Tamaño<b>${g.size}</b></div><div>Año<b>${g.year}</b></div>`;
    updateFavBtn();

    state.screen = 'detail';
    syncQrFab();
    detailEl.hidden = false;
    requestAnimationFrame(() => detailEl.classList.add('is-open'));
    updateDetailFocus();
    sfx.confirm();
  }

  function closeDetail() {
    if (state.screen !== 'detail') return;
    detailEl.classList.remove('is-open');
    setTimeout(() => { detailEl.hidden = true; }, 260);
    state.screen = 'home';
    syncQrFab();
    state.detailId = null;
    moveFocus();
    sfx.back();
  }

  function updateDetailFocus() {
    detailActions.forEach((b, i) => b.classList.toggle('is-focus', i === state.detailAction));
  }

  function updateFavBtn() {
    const fav = state.favs.has(state.detailId);
    $('#btnFav').innerHTML = fav ? '♥&nbsp; Quitar de favoritos' : '♡&nbsp; Favorito';
  }

  function toggleFav() {
    const id = state.detailId;
    if (!id) return;
    if (state.favs.has(id)) { state.favs.delete(id); toast('Quitado de favoritos', 'info'); }
    else { state.favs.add(id); toast('Agregado a favoritos ♥'); }
    saveFavs();
    updateFavBtn();
    renderHome();
    sfx.confirm();
  }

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
    state.game = g;
    state.screen = 'game';
    syncQrFab();
    state.playerOf.clear();
    $('#gameName').textContent = g.title;
    gameView.hidden = false;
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

  function broadcastAssignments(labels) {
    for (const [id, player] of state.playerOf) {
      sendWS({
        t: 'to-controller',
        id,
        msg: { t: 'assigned', player: player + 1, game: state.game.title, labels: labels || {} },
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
    exitingGame = true;
    const wasGame = state.game;
    gameFs(false);
    gameView.hidden = true;
    try { await window.NexoGame.exit(); } catch { /* ok */ }
    sendWS({ t: 'to-controllers', msg: { t: 'unassigned' } });
    state.playerOf.clear();
    state.game = null;
    state.screen = 'detail'; // el detalle sigue abierto debajo
    syncQrFab();
    updateDetailFocus();
    exitingGame = false;
    toast('Saliste de ' + (wasGame ? wasGame.title : 'juego'), 'info');
    sfx.back();
  }

  function routeGameInput(msg) {
    if (state.screen !== 'game') {
      if (msg.phase === 'down') press(msg.btn);
      return;
    }
    const player = state.playerOf.get(msg.from);
    if (player === undefined) return; // mando sin hueco (5º celular)
    window.NexoGame.setButton(player, msg.btn, msg.phase === 'down');
  }

  function confirmAction() {
    if (state.screen === 'home') {
      const rows = computeRows();
      const id = rows[state.row] && rows[state.row].games[state.col];
      if (id) openDetail(id);
    } else if (state.screen === 'detail') {
      const act = detailActions[state.detailAction];
      if (!act) return;
      if (act.dataset.act === 'play') playGame();
      else if (act.dataset.act === 'fav') toggleFav();
    } else if (state.screen === 'settings') {
      activateSetting(state.setFocus);
    } else if (state.screen === 'pair') {
      // sin acción central: B cierra
      sfx.nav();
    }
  }

  function backAction() {
    if (state.screen === 'detail') closeDetail();
    else if (state.screen === 'pair') closePair();
    else if (state.screen === 'settings') closeSettings();
    else if (state.screen === 'home') sfx.back();
  }

  /* ---------------- pairing ---------------- */
  const pairEl = $('#pair');

  function openPair() {
    if (state.screen === 'pair') return;
    if (state.screen === 'detail') closeDetailSilent();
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

  function closeDetailSilent() {
    detailEl.classList.remove('is-open');
    detailEl.hidden = true;
  }
  function closeSettingsSilent() {
    settingsEl.classList.remove('is-open');
    settingsEl.hidden = true;
  }

  function syncQrFab() {
    const fab = $('#qrFab');
    fab.hidden = !(state.room && (state.screen === 'home' || state.screen === 'detail'));
  }

  function updateRoomUI() {
    if (!state.room) return;
    $('#roomLabel').textContent = state.room;
    $('#roomCode').textContent = state.room.split('').join(' ');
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
    $('#qrFabCode').textContent = state.room;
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
    if (state.screen === 'detail') closeDetailSilent();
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
    }
  }

  function syncSoundSwitch() {
    $('#swSound').setAttribute('aria-checked', state.sound ? 'true' : 'false');
  }

  /* ---------------- navegación D-pad ---------------- */
  function nav(dir) {
    if (state.screen === 'boot') { finishBoot(); return; }
    if (state.screen === 'home') navHome(dir);
    else if (state.screen === 'detail') {
      if (dir === 'left' || dir === 'right') {
        state.detailAction = clamp(state.detailAction + (dir === 'right' ? 1 : -1), 0, detailActions.length - 1);
        updateDetailFocus();
        sfx.nav();
      } else if (dir === 'up' || dir === 'down') {
        // volver a la biblioteca
        closeDetail();
      }
    } else if (state.screen === 'settings') navSettings(dir);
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
    state.row = Number(tile.dataset.r);
    state.col = Number(tile.dataset.c);
    moveFocus(false);
    openDetail(tile.dataset.game);
  });

  $('#btnBack').addEventListener('click', closeDetail);
  $('#detailActions').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    state.detailAction = detailActions.indexOf(b);
    updateDetailFocus();
    if (b.dataset.act === 'play') playGame(); else toggleFav();
  });

  $('#roomChip').addEventListener('click', openPair);
  $('#qrFab').addEventListener('click', openPair);
  $('#gearChip').addEventListener('click', openSettings);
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
    if (el.dataset.set === 'sound') {
      el.addEventListener('click', (e) => {
        // el switch ya tiene su propio handler; evitar doble toggle por burbujeo
        if (!e.target.closest('#swSound')) activateSetting(i);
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
    $('#boot').classList.add('gone');
    setTimeout(() => { $('#boot').hidden = true; }, 600);
    state.screen = 'home';
    syncQrFab();
    moveFocus(false);
    autoRestoreRom();
  }

  function init() {
    const about = $('#aboutVersion');
    if (about) about.textContent = 'NEXO · ' + PB_VERSION;
    const vt = $('#verTag');
    if (vt) vt.textContent = PB_VERSION;
    renderHome();
    tickClock();
    setInterval(tickClock, 15000);
    syncSoundSwitch();
    initNet();
    setTimeout(finishBoot, 1400);
  }

  init();
})();
