/* ============================================================
   Playbox — runtime de juegos emulados (RetroKit + FBNeo/MAME)
   window.NexoGame.start(game) / .exit() / .setButton(player, btn, down)
   ============================================================ */
window.NexoGame = (function () {
  'use strict';

  // Botón del mando (celular) → StandardButton de RetroKit
  // ACTION_RIGHT = RetroPad A (disparo) · ACTION_DOWN = RetroPad B (salto)
  const BTN_MAP = {
    up: 'DPAD_UP',
    down: 'DPAD_DOWN',
    left: 'DPAD_LEFT',
    right: 'DPAD_RIGHT',
    confirm: 'ACTION_RIGHT',
    back: 'ACTION_DOWN',
    start: 'START',
    select: 'SELECT', // SELECT = moneda en cores de arcade
    coin: 'SELECT',
    a: 'ACTION_RIGHT', b: 'ACTION_DOWN', c: 'ACTION_LEFT',
    x: 'ACTION_UP', y: 'R1', z: 'L1',
    l: 'L1', r: 'R1',
    button1: 'ACTION_RIGHT', button2: 'ACTION_DOWN', button3: 'ACTION_LEFT',
    button4: 'ACTION_UP', button5: 'R1', button6: 'L1'
  };

  let emu = null;
  let running = false;
  let currentGame = null;
  let currentCore = null;
  let destroyed = false;

  const $ = (s) => document.querySelector(s);

  // nombres visibles de los cores (para el rótulo "Probar con …")
  const CORE_LABELS = {
    fbneo: 'FBNeo',
    mame2003_plus: 'MAME 2003+',
    nestopia: 'Nestopia',
    fceumm: 'FCEUmm',
    snes9x: 'Snes9x',
    gambatte: 'Gambatte',
    mgba: 'mGBA',
    genesis_plus_gx: 'Genesis Plus GX',
    picodrive: 'Picodrive',
  };

  function altCoreLabel() {
    const g = currentGame;
    const alt = g && g.emulator && g.emulator.altCore;
    if (!alt) return 'Probar core alternativo';
    return 'Probar con ' + (CORE_LABELS[alt] || alt);
  }

  function overlay(show, opts = {}) {
    const el = $('#gameOverlay');
    if (!show) { el.hidden = true; return; }
    el.hidden = false;
    $('#gameOverlayTitle').textContent = opts.title || 'Cargando…';
    $('#gameOverlaySub').textContent = opts.sub || '';
    $('#gameOverlaySub').hidden = !opts.sub;
    const retry = $('#gameRetry');
    const alt = $('#gameAltCore');
    retry.hidden = !opts.retry;
    alt.hidden = !opts.alt;
    if (opts.alt) alt.textContent = altCoreLabel();
    const ring = el.querySelector('.ring');
    if (ring) ring.hidden = !!opts.error;
  }

  async function importRetroKit() {
    const mod = await import('/vendor/retrokit/retrokit.js');
    // RetroKit registra varios cores como familia libretro, que los busca en
    // /cores/*_libretro.js (rutas que no existen acá → 404 y el juego no
    // arranca). Fuerzo la familia emulatorjs: carga el bundle local
    // .data (js+wasm del core) desde /emulatorjs-cores/ con fallback al
    // CDN de EmulatorJS. Así funcionan fbneo, mame2003_plus, nestopia y fceumm.
    try {
      const CoreRegistry = mod.CoreRegistry;
      for (const id of ['fbneo', 'mame2003_plus', 'nestopia', 'fceumm']) {
        const meta = CoreRegistry && CoreRegistry.getCore(id);
        if (meta) meta.family = 'emulatorjs';
      }
    } catch { /* ok */ }
    return mod.RetroKit || mod.default;
  }

  async function start(game, opts = {}) {
    if (running) await exit();
    destroyed = false;
    currentGame = game;
    currentCore = (opts.core) || (game.emulator && game.emulator.core) || 'fbneo';

    overlay(true, { title: 'Cargando ' + game.title + '…', sub: 'Preparando el emulador' });

    try {
      const RetroKit = await importRetroKit();
      if (destroyed) return;

      const canvas = $('#emuCanvas');
      emu = new RetroKit({
        canvas,
        preserveCanvas: true,
        // bundles .data de los cores (js+wasm) servidos desde public/
        assetPaths: { emulatorjs: '/emulatorjs-cores/stable/data/cores' },
        debug: false,
        onLog: (msg, level) => {
          if (level === 'error') console.warn('[emu]', msg);
          else if (opts.onLog) opts.onLog(msg);
          // mostrar progreso sutil en el overlay
          const sub = $('#gameOverlaySub');
          if (!sub.hidden && typeof msg === 'string' && msg.length < 90) sub.textContent = msg;
        },
      });

      emu.on('error', (e) => {
        if (destroyed) return;
        console.error('[emu] error:', e);
        const m = (e && e.message) || String(e || 'Error desconocido');
        const looksLikeRom = /rom|missing|not found|crc|invalid|set/i.test(m);
        overlay(true, {
          error: true,
          title: looksLikeRom ? 'El ROM no pasa la verificación' : 'El emulador falló',
          sub: m.slice(0, 160) + (game.emulator && game.emulator.rom
            ? ' — revisá que ' + game.emulator.rom + ' esté en la carpeta roms/'
            : ''),
          retry: true,
          alt: !!(game.emulator && game.emulator.altCore && currentCore !== game.emulator.altCore),
        });
      });

      emu.on('ready', () => {
        if (destroyed) return;
        running = true;
        overlay(false);
        try { emu.input && emu.input.autoAssignGamepads && emu.input.autoAssignGamepads(); } catch { /* ok */ }
        try { emu.audio && emu.audio.unlockAudio && emu.audio.unlockAudio(); } catch { /* ok */ }
        if (opts.onReady) opts.onReady();
      });

      // Traer el ROM desde nuestra carpeta (con restauración automática)
      const romName = game.emulator.rom;
      overlay(true, { title: 'Cargando ' + game.title + '…', sub: 'Descargando ' + romName });
      let res = await fetch('/roms/' + encodeURIComponent(romName));
      if (!res.ok && window.NexoIDB) {
        // el servidor no lo tiene (despliegue nuevo): restaurar desde este navegador
        const saved = await NexoIDB.getRom(romName);
        if (saved && saved.bytes && saved.pin) {
          overlay(true, { title: 'Cargando ' + game.title + '…', sub: 'Restaurando ' + romName + ' desde este navegador' });
          try {
            const up = await fetch('/api/rom-upload?name=' + encodeURIComponent(romName), {
              method: 'POST',
              headers: { 'x-rom-pin': saved.pin, 'content-type': 'application/zip' },
              body: saved.bytes,
            });
            if (up.ok) res = await fetch('/roms/' + encodeURIComponent(romName));
          } catch { /* ok */ }
        }
      }
      if (!res.ok) {
        const enNube = !/^(localhost|127\.0\.0\.1)$/.test(location.hostname);
        overlay(true, {
          error: true,
          title: 'Falta el ROM',
          sub: enNube
            ? 'Este servidor no tiene "' + romName + '". Subilo desde ' + location.origin + '/subir (PIN en DEPLOY.md) y volvé a intentar.'
            : 'Copiá "' + romName + '" a la carpeta roms/ del proyecto y volvé a intentar.',
          retry: true,
          alt: false,
        });
        return;
      }
      const romBytes = await res.arrayBuffer();
      if (destroyed) return;
      // guardar copia en este navegador para próximos despliegues
      try {
        if (window.NexoIDB) NexoIDB.saveRom(romName, romBytes, localStorage.getItem('nexo.romPin') || '');
      } catch { /* ok */ }

      overlay(true, { title: 'Cargando ' + game.title + '…', sub: 'Arrancando ' + currentCore });
      await emu.load(romBytes, {
        // FBNeo reconoce estos CPS1 sets por sus nombres de catálogo oficiales.
        // El nombre físico local/cloud se mantiene como romName para no pedir otra subida.
        fileName: (game.emulator && game.emulator.coreRom) || romName,
        system: (game.emulator && game.emulator.system) || 'arcade',
        core: currentCore,
      });
      if (destroyed) return;

      await emu.play();
      // si 'ready' no llega en unos segundos, igual dejamos correr el overlay hasta el evento
    } catch (err) {
      if (destroyed) return;
      console.error('[emu] fallo al iniciar:', err);
      overlay(true, {
        error: true,
        title: 'No se pudo iniciar ' + currentCore,
        sub: String(err && err.message || err).slice(0, 160),
        retry: true,
        alt: !!(game.emulator && game.emulator.altCore && currentCore !== game.emulator.altCore),
      });
    }
  }

  function setButton(player, btn, down) {
    if (!emu || !running) return;
    const std = BTN_MAP[btn];
    if (!std) return;
    try {
      emu.input.player(player).sendButton(std, !!down);
    } catch (err) {
      console.warn('[emu] input:', err);
    }
  }

  async function exit() {
    destroyed = true;
    running = false;
    const e = emu;
    emu = null;
    currentGame = null;
    overlay(false);
    if (e) {
      try { await e.destroy(); } catch { /* ok */ }
    }
    const canvas = $('#emuCanvas');
    if (canvas) {
      try {
        const ctx = canvas.getContext('2d');
        if (ctx) { ctx.fillStyle = '#000'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
      } catch { /* ok */ }
    }
  }

  async function retry(coreOverride) {
    const g = currentGame;
    if (!g) return;
    const core = coreOverride || currentCore;
    // destruir lo anterior sin perder el juego actual
    destroyed = true;
    const e = emu;
    emu = null;
    running = false;
    if (e) { try { await e.destroy(); } catch { /* ok */ } }
    await start(g, { core });
  }

  return {
    start,
    exit,
    setButton,
    retry,
    get running() { return running; },
    get core() { return currentCore; },
  };
})();
