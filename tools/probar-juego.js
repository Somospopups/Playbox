'use strict';

/* ============================================================
   Prueba real del emulador en navegador (Chrome headless).
   Abre Playbox, entra con la contraseña, arranca un juego y
   espera el evento ready de RetroKit (NexoGame.running).

   Uso:
     node tools/probar-juego.js [url] [idJuego]
     node tools/probar-juego.js https://playbox-k815.onrender.com super-mario-bros

   Requiere Chrome/Chromium del sistema y playwright-core (devDependency).
   Sale con código 0 si el juego arranca, 1 si falla.
   ============================================================ */

const { chromium } = require('playwright-core');

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const GAME_ID = process.argv[3] || 'super-mario-bros';
const PASSWORD = process.env.PB_PASSWORD || 'playbox';

const ERR_RE = /falló|Falta el ROM|No se pudo|verificación|Error desconocido|no pasa/i;

(async () => {
  const consoleLines = [];
  const coreReqs = [];
  const failures = [];
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  const page = await browser.newPage();

  page.on('console', (m) => consoleLines.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => failures.push('pageerror: ' + e));
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (u.startsWith(BASE)) failures.push('request failed: ' + u + ' (' + ((r.failure() || {}).errorText || '?') + ')');
  });
  page.on('response', (r) => {
    const u = r.url();
    if (/\/(emulatorjs-cores|cores)\//.test(u)) {
      coreReqs.push(r.status() + ' ' + u.replace(BASE, ''));
    }
  });

  let result = 'FALLO';
  let detail = '';
  try {
    // 1) login
    await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.fill('#pw', PASSWORD);
    await page.click('#btn');
    await page.waitForFunction(() => !location.pathname.includes('login'), null, { timeout: 30000 });

    // 2) intro POPUPS: saltar si está visible
    await page.waitForSelector('#boot, [data-game]', { timeout: 30000 });
    const bootVisible = await page.evaluate(() => {
      const b = document.getElementById('boot');
      return !!(b && !b.hidden && !b.classList.contains('is-hidden'));
    });
    if (bootVisible) {
      await page.click('#boot', { force: true, timeout: 10000 }).catch(() => {});
      await page.waitForTimeout(600);
    }

    // 3) tile del juego (llega con /api/catalog combinado)
    await page.waitForSelector(`[data-game="${GAME_ID}"]`, { timeout: 45000 });

    // 4) clic hasta que aparezca el overlay del emulador
    //    (1er clic puede ser sólo enfocar si la columna no está activa)
    for (let i = 0; i < 4; i++) {
      const shown = await page.evaluate(() => {
        const ov = document.getElementById('gameOverlay');
        return !!(ov && !ov.hidden);
      });
      if (shown) break;
      await page.click(`[data-game="${GAME_ID}"]`, { timeout: 10000 });
      await page.waitForTimeout(500);
    }

    // 5) esperar ready (running + overlay oculto) o error del overlay
    const state = await page.waitForFunction(({ errRe }) => {
      const ov = document.getElementById('gameOverlay');
      const title = ((document.getElementById('gameOverlayTitle') || {}).textContent || '');
      if (ov && !ov.hidden && new RegExp(errRe, 'i').test(title)) {
        return { ok: false, title: title.trim(), sub: (((document.getElementById('gameOverlaySub') || {}).textContent) || '').trim() };
      }
      if (window.NexoGame && window.NexoGame.running && (!ov || ov.hidden)) {
        return { ok: true, core: window.NexoGame.core };
      }
      return false;
    }, { errRe: ERR_RE.source }, { timeout: 120000 }).then((h) => h.jsonValue());

    if (!state.ok) {
      result = 'ERROR EN EL OVERLAY';
      detail = state.title + (state.sub ? ' — ' + state.sub : '');
    } else {
      // 6) estabilidad: 4s después sigue corriendo y el canvas existe
      await page.waitForTimeout(4000);
      const after = await page.evaluate(() => {
        const ov = document.getElementById('gameOverlay');
        const cv = document.getElementById('emuCanvas');
        return {
          running: !!(window.NexoGame && window.NexoGame.running),
          overlayHidden: !ov || ov.hidden,
          canvas: cv ? { w: cv.width, h: cv.height } : null,
          errorTitle: ov && !ov.hidden ? (((document.getElementById('gameOverlayTitle') || {}).textContent) || '') : '',
        };
      });
      if (after.running && after.overlayHidden) {
        result = 'OK';
        detail = `core=${state.core} canvas=${after.canvas ? after.canvas.w + 'x' + after.canvas.h : 's/n'} — sigue corriendo a los 4s`;
      } else {
        result = 'FALLO POST-READY';
        detail = JSON.stringify(after);
      }
    }
  } catch (e) {
    detail = String(e && e.message || e);
  }

  console.log('=== prueba del emulador ===');
  console.log('url:    ' + BASE + '  juego: ' + GAME_ID);
  console.log('resultado: ' + result + (detail ? ' — ' + detail : ''));
  console.log('--- peticiones de cores ---');
  console.log(coreReqs.length ? coreReqs.join('\n') : '(ninguna)');
  const bad = coreReqs.filter((l) => !/^2\d\d /.test(l));
  if (bad.length) console.log('¡cores con status no-200!: ' + bad.join(', '));
  const legacy = coreReqs.filter((l) => /\/cores\/.+_libretro\.js/.test(l));
  if (legacy.length) console.log('¡sigue pidiendo la ruta vieja /cores/!: ' + legacy.join(', '));
  console.log('--- consola (últimas 40) ---');
  console.log(consoleLines.slice(-40).join('\n') || '(vacía)');
  if (failures.length) {
    console.log('--- fallos de red/página ---');
    console.log(failures.join('\n'));
  }

  await browser.close();
  const good = result === 'OK' && bad.length === 0 && legacy.length === 0;
  process.exit(good ? 0 : 1);
})().catch((e) => {
  console.error('no se pudo completar la prueba:', e);
  process.exit(1);
});
