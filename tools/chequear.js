#!/usr/bin/env node
/* NEXO/Playbox — chequeos previos a publicar (npm test)
   Sale con código != 0 si algo falla. No necesita red. */
'use strict';
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');
const crypto = require('crypto');

const root = path.join(__dirname, '..');
let fallos = 0;
const ok = (m) => console.log('  ✓ ' + m);
const mal = (m) => { console.error('  ✗ ' + m); fallos++; };

function check(nombre, fn) {
  console.log('\n' + nombre);
  try { fn(); } catch (e) { mal(e.message || String(e)); }
}

/* 1. sintaxis de todos los JS propios */
check('Sintaxis JavaScript', () => {
  const archivos = [
    'server.js',
    'test-ws.js',
    'tools/chequear.js',
    'tools/probar-juego.js',
    'public/js/app.js',
    'public/js/game.js',
    'public/js/games.js',
    'public/js/idb.js',
    'public/js/admin.js',
    'lib/systems.js',
    'lib/manifest.js',
    'lib/drive.js',
    'lib/drive-mock.js',
    'lib/catalog.js',
  ];
  const testDir = path.join(root, 'test');
  if (fs.existsSync(testDir)) {
    for (const f of fs.readdirSync(testDir)) {
      if (f.endsWith('.test.js')) archivos.push('test/' + f);
    }
  }
  for (const f of archivos) {
    execSync(`node --check "${path.join(root, f)}"`, { stdio: 'pipe' });
    ok(f);
  }
});

/* 2. la versión de index.html, la de app.js y la de server.js tienen que coincidir */
check('Versión del build (vNNN)', () => {
  const html = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const js = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
  const srv = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const meta = (html.match(/name="pb-build"\s+content="(v\d+)"/) || [])[1];
  const ver = (js.match(/PB_VERSION\s*=\s*'(v\d+)/) || [])[1];
  const build = (srv.match(/PB_BUILD\s*=\s*'(v\d+)'/) || [])[1];
  if (!meta) throw new Error('falta <meta name="pb-build"> en index.html');
  if (!ver) throw new Error('falta PB_VERSION en public/js/app.js');
  if (!build) throw new Error('falta PB_BUILD en server.js');
  if (meta !== ver) throw new Error(`no coinciden: index.html=${meta} vs app.js=${ver}`);
  if (meta !== build) throw new Error(`no coinciden: index.html=${meta} vs server.js=${build}`);
  ok(`index.html, app.js y server.js dicen ${meta}`);
});

/* 3. ROMs: repo privado — sólo roms/ssriders.zip puede estar trackeado */
check('ROMs: sólo ssriders.zip permitido (repo privado)', () => {
  const salidas = execSync('git check-ignore -v roms/otro-juego.zip || true', { cwd: root, encoding: 'utf8' });
  if (!/roms\/\*\.zip/.test(salidas)) throw new Error('roms/*.zip NO está en .gitignore');
  ok('otros .zip de roms/ siguen ignorados');
  const trackeados = execSync('git ls-files "*.zip" "*.7z"', { cwd: root, encoding: 'utf8' })
    .trim().split('\n').filter(Boolean);
  const malos = trackeados.filter((f) => f !== 'roms/ssriders.zip');
  if (malos.length) throw new Error('ROMs prohibidas en git: ' + malos.join(', '));
  ok(trackeados.length
    ? 'único ROM del repo: roms/ssriders.zip (privado, uso personal)'
    : 'ningún .zip trackeado (se agrega con SUBIR-ROM.bat)');
});

/* 4. piezas clave del emulador presentes */
check('Piezas del emulador', () => {
  const piezas = [
    'public/emulatorjs-cores/stable/data/cores/fbneo-wasm.data',
    'public/compression/extract7z.js',
    'public/login.html',
    'roms/README.txt',
  ];
  for (const p of piezas) {
    if (!fs.existsSync(path.join(root, p))) throw new Error('falta ' + p);
    ok(p);
  }

  // bundles .data (7z con js+wasm) de los cores de NES: el loader los pide
  // a /emulatorjs-cores/stable/data/cores/ — tienen que existir en el repo
  // para que Render los sirva (sin ellos, fallback al CDN de EmulatorJS).
  for (const core of ['nestopia', 'fceumm']) {
    const p = 'public/emulatorjs-cores/stable/data/cores/' + core + '-wasm.data';
    const full = path.join(root, p);
    if (!fs.existsSync(full)) throw new Error('falta el bundle del core: ' + p);
    const size = fs.statSync(full).size;
    if (size < 500000) throw new Error(p + ' demasiado chico (' + size + ' bytes)');
    ok(p + ' (' + size + ' bytes)');
  }

  // el loader no debe apuntar a /cores/*_libretro.js (rutas inexistentes)
  const game = fs.readFileSync(path.join(root, 'public/js/game.js'), 'utf8');
  const index = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  if (!game.includes("'nestopia', 'fceumm'")) {
    throw new Error('game.js debe forzar la familia emulatorjs para nestopia y fceumm');
  }
  if (!game.includes("assetPaths: { emulatorjs: '/emulatorjs-cores/stable/data/cores' }")) {
    throw new Error('game.js debe apuntar assetPaths.emulatorjs a los bundles locales');
  }
  if (!game.includes('CORE_LABELS') || !game.includes('altCoreLabel')) {
    throw new Error('game.js debe poner el rótulo del core alternativo según el juego');
  }
  if (index.includes('Probar con MAME 2003+')) {
    throw new Error('el rótulo del core alternativo no debe venir hardcodeado en index.html');
  }
  ok('loader NES por familia emulatorjs + bundles locales + rótulo dinámico');
});

/* 5. package.json saneable para el deploy */
check('package.json', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (!pkg.scripts || !pkg.scripts.start) throw new Error('falta script "start"');
  if (!pkg.scripts.test) throw new Error('falta script "test"');
  ok('scripts start y test presentes');
});

/* 6. perfiles de mando móvil y transporte WebSocket */
check('Perfiles de mando móvil', () => {
  const index = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const controller = fs.readFileSync(path.join(root, 'public/controller.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
  const game = fs.readFileSync(path.join(root, 'public/js/game.js'), 'utf8');
  const games = fs.readFileSync(path.join(root, 'public/js/games.js'), 'utf8');
  const family = fs.readFileSync(path.join(root, 'public/controllers/family-sega.html'), 'utf8');
  const mame = fs.readFileSync(path.join(root, 'public/controllers/mame.html'), 'utf8');
  const css = fs.readFileSync(path.join(root, 'public/css/style.css'), 'utf8');
  for (const f of ['family-sega.html', 'mame.html']) {
    if (!fs.existsSync(path.join(root, 'public/controllers', f))) throw new Error('falta perfil ' + f);
  }
  if (!controller.includes('profileFrame') || !controller.includes("type === 'input'")) throw new Error('falta el puente del mando por WebSocket');
  if (controller.includes('profileMenuBtn') || !controller.includes('menuTouchSurface')) throw new Error('el retorno de juego debe estar integrado en los perfiles, sin botón flotante');
  if (!app.includes("rawBtn === 'menu'") || !app.includes("button1: 'confirm'") || !app.includes("button2: 'back'")) throw new Error('faltan controles de menú en los mandos móviles');
  if (!app.includes("system: controllerProfile(state.game)") || !app.includes("if (/mame|arcade|fbneo|neogeo/.test(source))")) throw new Error('el juego no comunica el perfil del mando');
  for (const key of ['button1:', 'button6:', 'coin:', "a: 'ACTION_RIGHT'", "l: 'L1'"]) if (!game.includes(key)) throw new Error('mapeo RetroKit faltante: ' + key);
  if (!family.includes('skin-sega') || !family.includes('snesExtension') || !family.includes('playboxController:true') || (family.match(/data-action=\"menu\"/g) || []).length < 2) throw new Error('faltan botones MENÚ integrados en Family/Sega o el puente de entrada');
  if (!games.includes("rom: 'captcom.zip', coreRom: 'captcomm.zip'") || !games.includes("rom: 'cadillacs.zip', coreRom: 'dinou.zip'") || !game.includes('(game.emulator && game.emulator.coreRom) || romName')) throw new Error('falta el alias FBNeo correcto (USA) para Cadillacs/Capitán Commando');
  const refShots = ['ssriders-reference-1.jpg','ssriders-reference-2.jpg','ssriders-reference-3.jpg','ssriders-reference-4.jpg'].map((f) => path.join(root,'public/assets/shots/reference',f));
  if (refShots.some((f) => !fs.existsSync(f))) throw new Error('faltan capturas de referencia para Sunset Riders');
  if (new Set(refShots.map((f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'))).size !== 4) throw new Error('las cuatro capturas de Sunset Riders no son distintas');
  if (!games.includes("assets/shots/reference/ssriders-reference-4.jpg")) throw new Error('el carrusel no carga la galería fiel de cuatro capturas');
  if (!mame.includes('arcadeCabinetDeck') || !mame.includes('portraitNotice{display:none!important}') || !mame.includes('playboxController:true') || !mame.includes('returnMenuBtn') || !mame.includes('btn:"menu"')) throw new Error('MAME no ocupa el celular, no tiene transporte adaptado o falta el botón MENÚ integrado');
  if (!app.includes('const step = Math.min(cardWidth * 0.36, stageWidth * 0.16)') || !app.includes('const visible = layer <= 2') || !app.includes('const selectedId = currentTileId()') || !app.includes("desktopPresentation ? '52%' : '50%'") || !app.includes('stageWidth * (desktopPresentation ? 0.58 : 0.46)') || !app.includes('translateZ(${depth}px)') || !css.includes('object-fit: contain !important')) throw new Error('falta el abanico de cinco carátulas o la selección no sigue el juego activo');
  if (!css.includes('v039 — modelo Arcade CRT') || !css.includes('repeating-linear-gradient(0deg,rgba(0,0,0,.13) 0 1px,transparent 1px 4px)')) throw new Error('falta el acabado Arcade CRT y sus scanlines suaves');
  if (!app.includes('const turn = off === 0 ? 0 : (off < 0 ? -1 : 1) * (layer === 1 ? 28 : 38)')) throw new Error('las carátulas del carrusel no tienen rotación espejo');
  if (!css.includes('cf-item .cf-tilt::after') || !css.includes('height:min(37vh,285px)') || !css.includes('.cf-stage, .cf-track { overflow:visible; }')) throw new Error('falta la caja 3D completa y sin recorte');
  if (index.includes('class="masthead-title"') || !index.includes('<time id="clock">') || !app.includes('<span>JUGAR</span>') || !app.includes('<span>VOLVER</span>')) throw new Error('falta retirar el masthead antiguo o la leyenda A/B correcta');
  if (!css.includes('height:78%; background:transparent') || !css.includes('object-fit: contain !important')) throw new Error('las etiquetas de portada conservan bandas oscuras');
  if (!css.includes('.uni-titles { top:10.5%; }') || !css.includes('.screen-body { top:41.5%; }')) throw new Error('falta elevar el contenido y separar el título de las carátulas');
  if (!css.includes('translateY(clamp(-34px,-3.6vh,-18px))')) throw new Error('falta centrar miniaturas/descripción en el espacio de contenido');
  if (!css.includes('height:min(50vh,400px)') || !css.includes('height:min(55vh,430px)') || !css.includes('left:40%; right:auto; bottom:6.5%')) throw new Error('falta agrandar y desplazar a la derecha las cajas sin pisar el QR');
  if (!css.includes('z-index:100; opacity:.66; mix-blend-mode:multiply') || !css.includes('filter:blur(.22px) saturate(.78) brightness(.88)')) throw new Error('falta integrar el logo POPUPS con el filtro CRT dentro de la TV');
  if (!index.includes('assets/popups/logo-mark.png') || !index.includes('assets/popups/logo-wordmark.png') || !index.includes('INSERT COIN')) throw new Error('falta la animación de marca POPUPS o el INSERT COIN');
  if (!app.includes('setTimeout(finishBoot, 2800)') || app.includes("sessionStorage.getItem('nx_intro_seen')")) throw new Error('la intro POPUPS debe mostrarse en cada carga, excepto con movimiento reducido');
  if (!css.includes('animation:bootPulse 1s steps(2,end) infinite;') || !css.includes('.boot-screen .pp-splash-rig .pp-ring { animation:none!important; opacity:1; }') || !css.includes('rgba(12,30,16,.98)') || (css.match(/nexo-tv-shell\.png/g) || []).length < 2) throw new Error('el logo POPUPS debe pulsar como INSERT COIN, sin animación de entrada y con el mismo fondo de TV');
  if (!app.includes("has('layoutEditorPreview')")) throw new Error('la vista previa del editor debe saltar la intro');
  const editorPath = path.join(root,'public/layout-editor.html');
  if (!fs.existsSync(editorPath)) throw new Error('falta el editor de distribución HTML');
  const editorHtml = fs.readFileSync(editorPath,'utf8');
  if (!editorHtml.includes('playbox-layout-ajustes.css') || !editorHtml.includes('playboxCanvasHud') || !editorHtml.includes('Arrastra para moverla') || !editorHtml.includes('tiradores azules') || !editorHtml.includes('data-eye') || !editorHtml.includes("location.protocol === 'file:'") || !editorHtml.includes('playbox-k815.onrender.com/layout-editor.html')) throw new Error('el editor debe mostrar el lienzo en el sitio y permitir mover, redimensionar y ocultar');
  ok('cajas grandes desplazadas, QR despejado, intro POPUPS integrada y editor lienzo directo');
});

/* 7. nada raro staged si hay repo */
check('git status limpio de ROMs', () => {
  try {
    const staged = execSync('git diff --cached --name-only', { cwd: root, encoding: 'utf8' }).trim();
    const malos = staged.split('\n').filter((f) => /\.(zip|7z)$/i.test(f) && f !== 'roms/ssriders.zip');
    if (malos.length) throw new Error('staged con ROMs: ' + malos.join(', '));
    ok('staged sin ROMs');
  } catch (e) {
    if (/staged con ROMs/.test(e.message)) throw e;
    ok('sin staged (ok)');
  }
});

/* 8. admin de juegos + Google Drive cableados y honestos */
check('Admin y Google Drive', () => {
  const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const drive = fs.readFileSync(path.join(root, 'lib/drive.js'), 'utf8');
  const index = fs.readFileSync(path.join(root, 'public/index.html'), 'utf8');
  const app = fs.readFileSync(path.join(root, 'public/js/app.js'), 'utf8');
  const games = fs.readFileSync(path.join(root, 'public/js/games.js'), 'utf8');
  const admin = fs.readFileSync(path.join(root, 'public/admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(root, 'public/js/admin.js'), 'utf8');
  const setup = fs.readFileSync(path.join(root, 'GOOGLE-DRIVE-SETUP.md'), 'utf8');
  const systems = require(path.join(root, 'lib/systems.js'));

  const piezas = [
    'public/admin.html',
    'public/js/admin.js',
    'lib/systems.js',
    'lib/manifest.js',
    'lib/drive.js',
    'lib/drive-mock.js',
    'lib/catalog.js',
    'GOOGLE-DRIVE-SETUP.md',
  ];
  for (const p of piezas) {
    if (!fs.existsSync(path.join(root, p))) throw new Error('falta ' + p);
    ok(p);
  }

  // todo archivo de test debe estar en el script "test" de package.json
  const pkgTest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts.test;
  for (const f of fs.readdirSync(path.join(root, 'test'))) {
    if (f.endsWith('.test.js') && !pkgTest.includes('test/' + f)) {
      throw new Error('test/' + f + ' no está incluido en npm test');
    }
  }
  ok('npm test ejecuta todos los archivos de test/');

  if (!server.includes("'/auth/google/callback'")) throw new Error('falta la ruta /auth/google/callback');
  if (!server.includes('PB_DISABLE_DRIVE_SYNC')) throw new Error('falta el modo de test que apaga syncDriveRoms');
  if (!server.includes('PB_CATALOG_SOURCE')) throw new Error('falta el interruptor de fuente PB_CATALOG_SOURCE');
  if (!server.includes("=== 'legacy' ? 'legacy' : 'combined'")) throw new Error('la fuente por defecto debe ser combined (Drive + estáticos)');
  if (!server.includes("source: 'combined'")) throw new Error('/api/catalog debe anunciar source combined');
  if (!server.includes('games: statics')) throw new Error('/api/games debe conservar los ROMs legacy en la rama combinada');
  if (!server.includes("require.main === module")) throw new Error('server.js debe poder requerirse sin escuchar ni sincronizar');
  if (!drive.includes('drive.file')) throw new Error('el scope de OAuth debe ser drive.file');
  if (!drive.includes("application/json; charset=UTF-8', 'PATCH'")) throw new Error('writeJson debe actualizar el manifiesto de Drive con PATCH');
  if (!adminJs.includes("api('/api/health')") || !adminJs.includes("tag.textContent = 'Build '")) throw new Error('el administrador debe mostrar la versión desplegada');
  if (!drive.includes("prompt', 'consent'") && !drive.includes('prompt=consent')) throw new Error('OAuth debe pedir consent para obtener refresh token');
  if (!setup.includes('https://playbox-k815.onrender.com/auth/google/callback')) throw new Error('GOOGLE-DRIVE-SETUP.md debe citar el callback exacto');
  if (!admin.includes('id="createForm"') || !adminJs.includes('/api/admin/games')) throw new Error('el admin no está cableado a la API');
  if (!adminJs.includes("'combined'")) throw new Error('el admin no muestra la fuente combinada');
  if (!index.includes('data-set="admin"')) throw new Error('falta el acceso al admin desde Ajustes');
  if (!app.includes('loadCatalog()') || !app.includes('combineCatalog(')) throw new Error('falta la carga combinada del catálogo dinámico');
  if (!app.includes("g.verified === false")) throw new Error('falta el chip "sin verificar" en el launcher');
  if (!games.includes('function combineCatalog') || !games.includes('STATIC_GAMES')) throw new Error('falta combineCatalog en games.js');
  if (!games.includes('let GAMES')) throw new Error('GAMES debe ser `let` para poder combinarse');
  if (!fs.existsSync(path.join(root, 'test/combine.test.js'))) throw new Error('falta test/combine.test.js');

  // el disco de Render es efímero: el catálogo de Drive debe restaurar sus
  // archivos solo (resync al arrancar + ensureRom bajo demanda en /roms)
  const catalog = fs.readFileSync(path.join(root, 'lib/catalog.js'), 'utf8');
  if (!catalog.includes('async function ensureRom')) throw new Error('falta ensureRom en lib/catalog.js');
  if (!server.includes('catalog.ensureRom')) throw new Error('falta ensureRom bajo demanda para /roms');
  if (!server.includes('resync de arranque')) throw new Error('falta el resync de arranque que restaura ROMs tras deploy');
  ok('ROMs de Drive se restauran solos tras cada deploy');

  // el admin administra también los legacy del launcher: lista unificada con
  // fuente marcada, quitar = ocultar la entrada sin tocar los ROMs
  if (!catalog.includes('async function listAdminGames')) throw new Error('falta listAdminGames (lista unificada) en lib/catalog.js');
  if (!catalog.includes('async function hideLegacy')) throw new Error('falta hideLegacy en lib/catalog.js');
  if (!server.includes("'/api/admin/games/:id/restore'")) throw new Error('falta la ruta de restaurar un legacy');
  if (!server.includes('catalog.isLegacyId')) throw new Error('falta el despacho legacy en PATCH/DELETE');
  if (!server.includes('legacyHidden')) throw new Error('/api/catalog debe enviar legacyHidden');
  if (!games.includes('legacyState.hidden')) throw new Error('combineCatalog no aplica legacyHidden');
  if (!adminJs.includes('data-act="quit"') || !adminJs.includes('data-act="restore"')) throw new Error('el admin no ofrece quitar/restaurar legacy');
  if (!adminJs.includes('badge src-l') || !adminJs.includes('badge src-d')) throw new Error('el admin no marca la fuente de cada juego');
  if (!fs.existsSync(path.join(root, 'test/admin-api.test.js')) || !fs.readFileSync(path.join(root, 'test/admin-api.test.js'), 'utf8').includes('no borra su ROM')) {
    throw new Error('falta la prueba de que quitar un legacy no borra su ROM');
  }
  ok('admin unificado legacy+drive, quitar sin borrar ROMs, con prueba');

  if (!systems.SYSTEMS.arcade.verified) throw new Error('arcade debe quedar como verificado');
  if (!systems.SYSTEMS.nes.verified) throw new Error('nes debe quedar como verificado (Super Mario arrancó)');
  for (const id of ['snes', 'genesis', 'gb', 'gba']) {
    if (!systems.SYSTEMS[id]) throw new Error('falta el sistema ' + id);
    if (systems.SYSTEMS[id].verified) throw new Error(id + ' está marcado como verificado sin estarlo');
  }
  ok('arcade y nes verificados; snes/genesis/gb/gba sin verificar; OAuth drive.file con callback exacto');
});

console.log('\n' + (fallos ? `FALLÓ: ${fallos} chequeo(s)` : 'TODO OK ✓'));
process.exit(fallos ? 1 : 0);
