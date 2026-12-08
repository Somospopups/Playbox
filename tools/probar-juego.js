'use strict';

/* ============================================================
   Prueba real del emulador en navegador (Chrome headless).
   Abre Playbox, entra con la contraseña, arranca un juego y
   espera el evento ready de RetroKit (NexoGame.running).

   Uso:
     node tools/probar-juego.js [url] [idJuego] [alt]

     alt: además verifica el rótulo del botón de core alternativo
          (bloqueando el bundle del core principal para forzar el
          error real) y que el alternativo (fceumm) arranque.

   Requiere Chrome/Chromium del sistema y playwright-core (devDependency).
   Sale con código 0 si todo pasa, 1 si falla.
   ============================================================ */

const { chromium } = require('playwright-core');

const BASE = (process.argv[2] || 'http://localhost:3000').replace(/\/$/, '');
const GAME_ID = process.argv[3] || 'super-mario-bros';
const TEST_ALT = process.argv[4] === 'alt';
const PASSWORD = process.env.PB_PASSWORD || 'playbox';

const ERR_RE = /falló|Falta el ROM|No se pudo|verificación|Error desconocido|no pasa/i;

function watch(page, state) {
  page.on('console', (m) => state.consoleLines.push(`[${m.type()}] ${m.text()}`));
  page.on('pageerror', (e) => state.failures.push('pageerror: ' + e));
  page.on('requestfailed', (r) => {
    const u = r.url();
    if (u.startsWith(BASE)) state.failures.push('request failed: ' + u + ' (' + ((r.failure() || {}).errorText || '?') + ')');
  });
  page.on('response', (r) => {
    const u = r.url();
    if (/\/(emulatorjs-cores|cores)\//.test(u)) state.coreReqs.push(r.status() + ' ' + u.replace(BASE, ''));
  });
}

async function loginAndBoot(page) {
  await page.goto(BASE + '/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.fill('#pw', PASSWORD);
  await page.click('#btn');
  await page.waitForFunction(() => !location.pathname.includes('login'), null, { timeout: 30000 });
  await page.waitForTimeout(2500);
  const bootVisible = await page.evaluate(() => {
    const b = document.getElementById('boot');
    return !!(b && !b.hidden && !b.classList.contains('is-hidden'));
  });
  if (bootVisible) {
    await page.click('#boot', { force: true, timeout: 10000 }).catch(() => {});
    await page.waitForTimeout(600);
  }
  await page.waitForSelector(`[data-game="${GAME_ID}"]`, { timeout: 45000 });
}

async function launchViaUi(page) {
  // El carrusel cover-flow puede tapar el tile para Playwright (hit-testing),
  // así que disparamos el click programático: mismo listener, misma lógica
  // de 2 pasos (1er click enfoca, 2do abre).
  // OJO: #gameOverlay existe desde el load dentro de #gameView — no sirve
  // como indicador de lanzamiento.
  for (let i = 0; i < 5; i++) {
    const launched = await page.evaluate((id) => {
      const gv = document.getElementById('gameView');
      if ((gv && !gv.hidden) || (window.NexoGame && window.NexoGame.core)) return true;
      const tile = document.querySelector('[data-game="' + id + '"]');
      if (tile) tile.click();
      return false;
    }, GAME_ID);
    if (launched) return;
    await page.waitForTimeout(600);
  }
  throw new Error('no se pudo lanzar el juego desde la UI');
}

async function waitReady(page, expectCore, timeout) {
  return page.waitForFunction(({ core }) => {
    const ov = document.getElementById('gameOverlay');
    const title = ((document.getElementById('gameOverlayTitle') || {}).textContent || '');
    if (ov && !ov.hidden && /falló|Falta el ROM|No se pudo|verificación|Error desconocido|no pasa/i.test(title)) {
      return { ok: false, title: title.trim(), sub: (((document.getElementById('gameOverlaySub') || {}).textContent) || '').trim() };
    }
    const g = window.NexoGame;
    if (g && g.running && (!ov || ov.hidden) && (!core || g.core === core)) {
      return { ok: true, core: g.core };
    }
    return false;
  }, { core: expectCore || null }, { timeout: timeout || 120000 }).then((h) => h.jsonValue());
}

(async () => {
  const state = { consoleLines: [], coreReqs: [], failures: [] };
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  let result = 'FALLO';
  let detail = '';
  let phase1 = { cores: 0, failures: 0 };
  try {
    // ---------- 1) arranque normal (core principal) ----------
    const page = await browser.newPage();
    watch(page, state);
    await loginAndBoot(page);
    await launchViaUi(page);
    const st = await waitReady(page, null, 120000);
    // corte de fase: lo que pase después (modo alt) es ruido controlado
    phase1 = { cores: state.coreReqs.length, failures: state.failures.length };
    if (!st.ok) {
      result = 'ERROR EN EL OVERLAY';
      detail = st.title + (st.sub ? ' — ' + st.sub : '');
    } else {
      await page.waitForTimeout(4000);
      const after = await page.evaluate(() => {
        const ov = document.getElementById('gameOverlay');
        const cv = document.getElementById('emuCanvas');
        return {
          running: !!(window.NexoGame && window.NexoGame.running),
          overlayHidden: !ov || ov.hidden,
          canvas: cv ? { w: cv.width, h: cv.height } : null,
        };
      });
      if (after.running && after.overlayHidden) {
        result = 'OK';
        detail = `core=${st.core} canvas=${after.canvas ? after.canvas.w + 'x' + after.canvas.h : 's/n'} — sigue corriendo a los 4s`;
      } else {
        result = 'FALLO POST-READY';
        detail = JSON.stringify(after);
      }
    }

    // ---------- 2) modo alt: página fresca, bundle principal bloqueado ----------
    if (result === 'OK' && TEST_ALT) {
      const page2 = await browser.newPage();
      watch(page2, state);
      await page2.route('**/nestopia-wasm.data', (route) => route.abort());
      await loginAndBoot(page2);
      await launchViaUi(page2);
      const err = await waitReady(page2, null, 60000).catch((e) => ({ ok: false, title: String(e.message || e) }));
      let label = null;
      if (!err.ok) {
        label = await page2.evaluate(() => {
          const btn = document.getElementById('gameAltCore');
          return btn && !btn.hidden ? btn.textContent.trim() : null;
        });
      }
      console.log('[alt] overlay: ' + JSON.stringify(err) + ' rótulo: ' + JSON.stringify(label));
      if (err.ok || label !== 'Probar con FCEUmm') {
        result = 'ROTULO ALT MAL';
        detail = JSON.stringify({ err, label });
      } else {
        await page2.unroute('**/nestopia-wasm.data');
        await page2.click('#gameAltCore', { timeout: 10000 });
        const alt = await waitReady(page2, 'fceumm', 120000).catch((e) => ({ ok: false, title: String(e.message || e) }));
        if (alt.ok) {
          detail += ' | alt OK: rótulo "' + label + '" → fceumm corriendo';
        } else {
          result = 'FALLO CORE ALT';
          detail = JSON.stringify(alt);
        }
      }
    }
  } catch (e) {
    detail = String(e && e.message || e);
  }

  console.log('=== prueba del emulador ===');
  console.log('url:    ' + BASE + '  juego: ' + GAME_ID + (TEST_ALT ? '  (con alt)' : ''));
  console.log('resultado: ' + result + (detail ? ' — ' + detail : ''));
  const p1cores = state.coreReqs.slice(0, phase1.cores);
  const p1fail = state.failures.slice(0, phase1.failures);
  const p2cores = state.coreReqs.slice(phase1.cores);
  console.log('--- peticiones de cores (fase normal) ---');
  console.log(p1cores.length ? [...new Set(p1cores)].join('\n') : '(ninguna)');
  if (p2cores.length) {
    console.log('--- peticiones de cores (fase alt, ruido controlado) ---');
    console.log([...new Set(p2cores)].join('\n'));
  }
  // gate de la fase normal: todo 2xx y nunca la ruta vieja /cores/…_libretro.js
  const bad = p1cores.filter((l) => !/^2\d\d /.test(l));
  const legacy = p1cores.filter((l) => /^4\d\d \/cores\//.test(l));
  const altOk = !TEST_ALT || result === 'OK' || detail.includes('alt OK');
  if (bad.length) console.log('¡cores con status no-200 en fase normal!: ' + bad.join(', '));
  if (legacy.length) console.log('¡sigue pidiendo la ruta vieja /cores/!: ' + legacy.join(', '));
  if (p1fail.length) {
    console.log('--- fallos de red/página (fase normal) ---');
    console.log(p1fail.join('\n'));
  }
  console.log('--- consola (últimas 40) ---');
  console.log(state.consoleLines.slice(-40).join('\n') || '(vacía)');

  await browser.close();
  const good = result === 'OK' && bad.length === 0 && legacy.length === 0 && p1fail.length === 0 && altOk;
  process.exit(good ? 0 : 1);
})().catch((e) => {
  console.error('no se pudo completar la prueba:', e);
  process.exit(1);
});
