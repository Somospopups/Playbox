'use strict';

/* Integración HTTP del admin con el adaptador mock (PB_DRIVE_MOCK=1).
 * El sync scraping queda apagado (PB_DISABLE_DRIVE_SYNC=1): cero red. */

process.env.PB_DRIVE_MOCK = '1';
process.env.PB_DISABLE_DRIVE_SYNC = '1';
process.env.PB_CATALOG_SOURCE = 'combined';
process.env.PB_DATA_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'pb-api-data-'));
process.env.PB_ROMS_DIR = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'pb-api-roms-'));

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { server, driveAdapter } = require('../server');

let base = '';
let cookie = '';

function zipBuf(n = 2048) {
  return Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(n, 0x41)]);
}
function pngBuf() {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
}

async function req(p, opts = {}) {
  const r = await fetch(base + p, opts);
  let body = null;
  const ct = r.headers.get('content-type') || '';
  if (ct.includes('application/json')) body = await r.json();
  else if (ct.includes('text/html')) body = await r.text();
  return { status: r.status, headers: r.headers, body };
}

function multipart(fields, files) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) {
    if (v !== undefined && v !== null && v !== '') fd.append(k, String(v));
  }
  for (const [k, f] of Object.entries(files)) {
    if (f) fd.append(k, new Blob([f.data], { type: f.type }), f.name);
  }
  return fd;
}

before(async () => {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + server.address().port;
  const r = await fetch(base + '/api/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ password: 'playbox' }),
  });
  assert.strictEqual(r.status, 200);
  cookie = (r.headers.get('set-cookie') || '').split(';')[0];
  assert.ok(cookie, 'sin cookie de sesión');
});

after(() => {
  if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
  server.close();
  fs.rmSync(process.env.PB_DATA_DIR, { recursive: true, force: true });
  fs.rmSync(process.env.PB_ROMS_DIR, { recursive: true, force: true });
});

const H = () => ({ cookie });

test('el portal exige sesión en todo lo del admin', async () => {
  assert.strictEqual((await req('/api/admin/games')).status, 401);
  assert.strictEqual((await req('/api/admin/catalog/empty', { method: 'POST' })).status, 401);
  assert.strictEqual((await req('/api/catalog')).status, 401);
  assert.strictEqual((await req('/api/admin/drive/status')).status, 401);
  const adminPage = await req('/admin', { headers: { accept: 'text/html' }, redirect: 'manual' });
  assert.strictEqual(adminPage.status, 302, '/admin sin sesión redirige al login');
  assert.match(adminPage.headers.get('location') || '', /\/login/);
});

test('con sesión: página, sistemas y estado del drive', async () => {
  const page = await req('/admin', { headers: H() });
  assert.strictEqual(page.status, 200);
  assert.match(page.body, /id="createForm"/);
  assert.match(page.body, /id="btnEmptyCatalog"/);

  const sys = await req('/api/admin/systems', { headers: H() });
  assert.strictEqual(sys.status, 200);
  assert.strictEqual(sys.body.systems.length, 6);
  const arcade = sys.body.systems.find((s) => s.id === 'arcade');
  assert.strictEqual(arcade.verified, true);
  assert.strictEqual(sys.body.systems.find((s) => s.id === 'nes').verified, true, 'nes verificada con Super Mario');

  const st = await req('/api/admin/drive/status', { headers: H() });
  assert.strictEqual(st.status, 200);
  assert.strictEqual(st.body.configured, true, 'mock siempre configurado');
  assert.strictEqual(st.body.connected, true);
});

test('catálogo combinado: drive arranca vacío y los estáticos siguen en /api/games', async () => {
  const cat = await req('/api/catalog', { headers: H() });
  assert.strictEqual(cat.status, 200);
  assert.strictEqual(cat.body.source, 'combined');
  assert.deepStrictEqual(cat.body.games, [], 'el manifiesto de Drive empieza vacío');

  const games = await req('/api/games', { headers: H() });
  assert.strictEqual(games.status, 200);
  assert.ok(Array.isArray(games.body.games), '/api/games siempre responde');
  for (const id of ['ssriders', 'captain', 'cadillacs', 'mslug3', 'simpsons']) {
    assert.ok(games.body.games.some((g) => g.id === id), 'el ROM legacy ' + id + ' sigue en /api/games');
  }
});

test('alta de juego con portada, captura y ROM', async () => {
  const fd = multipart(
    { title: 'Sunset Riders', system: 'arcade', genre: 'Run & Gun', year: '1991', players: '1–4', desc: 'oeste' },
    {
      rom: { name: 'ssriders.zip', type: 'application/zip', data: zipBuf() },
      cover: { name: 'foto.png', type: 'image/png', data: pngBuf() },
      shot1: { name: 'cap1.png', type: 'image/png', data: pngBuf() },
    }
  );
  const r = await req('/api/admin/games', { method: 'POST', headers: H(), body: fd });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.strictEqual(r.body.game.id, 'sunset-riders');
  assert.strictEqual(r.body.game.files.rom.name, 'ssriders.zip');
  assert.strictEqual(r.body.game.emulator.core, 'fbneo');

  const list = await req('/api/admin/games', { headers: H() });
  const soloDrive = list.body.games.filter((g) => g.source === 'drive');
  assert.strictEqual(soloDrive.length, 1, 'lista unificada: sólo el recién creado como drive');
  assert.strictEqual(soloDrive[0].id, 'sunset-riders');
  assert.strictEqual(list.body.games.filter((g) => g.source === 'legacy').length, 10, 'los 10 legacy están en la lista');

  const cat = await req('/api/catalog', { headers: H() });
  assert.strictEqual(cat.body.games.length, 1);
  assert.strictEqual(cat.body.games[0].cover, '/library/sunset-riders/portada.png');
  assert.strictEqual(cat.body.games[0].verified, true);
  assert.strictEqual(cat.body.games[0].emulator.altCore, 'mame2003_plus');

  const apiGames = await req('/api/games', { headers: H() });
  const entry = apiGames.body.games.find((g) => g.id === 'sunset-riders');
  assert.ok(entry, 'el juego entra en /api/games');
  assert.strictEqual(entry.rom, 'ssriders.zip');
  assert.strictEqual(entry.ready, true, 'la ROM quedó en ROMS_DIR');
  assert.deepStrictEqual(entry.cores, ['fbneo', 'mame2003_plus']);
  for (const id of ['ssriders', 'captain', 'cadillacs', 'mslug3', 'simpsons']) {
    assert.ok(apiGames.body.games.some((g) => g.id === id), 'los ROMs legacy siguen junto a ' + id);
  }
});

test('la portada se sirve desde /library y lo demás da 404', async () => {
  const img = await fetch(base + '/library/sunset-riders/portada.png', { headers: H() });
  assert.strictEqual(img.status, 200);
  assert.match(img.headers.get('content-type') || '', /image\/png/);

  assert.strictEqual((await req('/library/sunset-riders/roms.zip', { headers: H() })).status, 404);
  assert.strictEqual((await req('/library/sunset-riders/../../server.js', { headers: H() })).status, 404);
  assert.strictEqual((await req('/library/BAD%20ID/portada.jpg', { headers: H() })).status, 404);
});

test('altas inválidas: extensión, magia y campos', async () => {
  const badExt = await req('/api/admin/games', {
    method: 'POST',
    headers: H(),
    body: multipart({ title: 'X', system: 'arcade' }, { rom: { name: 'x.txt', type: 'text/plain', data: zipBuf() } }),
  });
  assert.strictEqual(badExt.status, 400);

  const badMagic = await req('/api/admin/games', {
    method: 'POST',
    headers: H(),
    body: multipart({ title: 'X', system: 'arcade' }, { rom: { name: 'x.zip', type: 'application/zip', data: Buffer.from('NOESZIP') } }),
  });
  assert.strictEqual(badMagic.status, 400);
  assert.match(badMagic.body.error, /magia/);

  const noTitle = await req('/api/admin/games', {
    method: 'POST',
    headers: H(),
    body: multipart({ system: 'arcade' }, { rom: { name: 'x.zip', type: 'application/zip', data: zipBuf() } }),
  });
  assert.strictEqual(noTitle.status, 400);

  const list = await req('/api/admin/games', { headers: H() });
  assert.strictEqual(list.body.games.filter((g) => g.source === 'drive').length, 1, 'los rechazos no crean juegos');
  assert.strictEqual(list.body.games.length, 11, 'lista unificada: 10 legacy + 1 de Drive');
});

test('edición por PATCH y rechazo de datos malos', async () => {
  const ok = await req('/api/admin/games/sunset-riders', {
    method: 'PATCH',
    headers: { ...H(), 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Sunset Riders (USA)', genre: 'Run and Gun' }),
  });
  assert.strictEqual(ok.status, 200);
  assert.strictEqual(ok.body.game.title, 'Sunset Riders (USA)');

  const bad = await req('/api/admin/games/sunset-riders', {
    method: 'PATCH',
    headers: { ...H(), 'content-type': 'application/json' },
    body: JSON.stringify({ year: '1800' }),
  });
  assert.strictEqual(bad.status, 400);

  const missing = await req('/api/admin/games/no-existe', {
    method: 'PATCH',
    headers: { ...H(), 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'x' }),
  });
  assert.strictEqual(missing.status, 404);
});

test('reemplazo de ROM y de portada', async () => {
  const rom = await req('/api/admin/games/sunset-riders/rom', {
    method: 'POST',
    headers: H(),
    body: multipart({}, { rom: { name: 'ssriders-v2.zip', type: 'application/zip', data: zipBuf(4096) } }),
  });
  assert.strictEqual(rom.status, 200, JSON.stringify(rom.body));
  assert.strictEqual(rom.body.game.files.rom.name, 'ssriders-v2.zip');
  assert.ok(fs.existsSync(path.join(process.env.PB_ROMS_DIR, 'ssriders-v2.zip')));
  assert.ok(!fs.existsSync(path.join(process.env.PB_ROMS_DIR, 'ssriders.zip')), 'ROM viejo borrado');

  const assets = await req('/api/admin/games/sunset-riders/assets', {
    method: 'POST',
    headers: H(),
    body: multipart({}, { cover: { name: 'nueva.png', type: 'image/png', data: pngBuf() } }),
  });
  assert.strictEqual(assets.status, 200, JSON.stringify(assets.body));
  assert.strictEqual(assets.body.game.files.cover.name, 'portada.png');

  const img = await fetch(base + '/library/sunset-riders/portada.png', { headers: H() });
  assert.strictEqual(img.status, 200);
});

test('resync descarga todo al servidor (sin red real: mock)', async () => {
  const libDir = path.join(process.env.PB_DATA_DIR, 'library', 'sunset-riders');
  fs.rmSync(libDir, { recursive: true, force: true });
  fs.unlinkSync(path.join(process.env.PB_ROMS_DIR, 'ssriders-v2.zip'));

  const start = await req('/api/admin/resync', { method: 'POST', headers: H() });
  assert.strictEqual(start.status, 200);

  let rs = start.body.resync;
  for (let i = 0; i < 200 && rs.running; i++) {
    await new Promise((r) => setTimeout(r, 10));
    const poll = await req('/api/admin/resync', { headers: H() });
    rs = poll.body.resync;
  }
  assert.strictEqual(rs.running, false, 'termina');
  assert.strictEqual(rs.error, '');
  assert.ok(fs.existsSync(path.join(process.env.PB_ROMS_DIR, 'ssriders-v2.zip')), 'ROM reparado');
  assert.ok(fs.existsSync(path.join(libDir, 'portada.png')), 'portada reparada');
});

test('flujo OAuth: state, sesión y refresh token una sola vez', async () => {
  const start = await req('/auth/google', { headers: H(), redirect: 'manual' });
  assert.strictEqual(start.status, 302);
  const loc = start.headers.get('location') || '';
  assert.match(loc, /accounts\.google\.com/);
  const state = new URL(loc).searchParams.get('state');
  assert.ok(state, 'la URL de Google lleva state');

  // sin sesión → 401 (el state no salva)
  const noSesion = await req('/auth/google/callback?state=' + encodeURIComponent(state) + '&code=c');
  assert.strictEqual(noSesion.status, 401);

  // state ya consumido / inválido → 400
  const malState = await req('/auth/google/callback?state=otro&code=c', { headers: H() });
  assert.strictEqual(malState.status, 400);

  // state bueno con sesión → muestra el refresh token una vez
  const ok = await req('/auth/google/callback?state=' + encodeURIComponent(state) + '&code=codigo-bueno', { headers: H() });
  assert.strictEqual(ok.status, 200);
  assert.match(ok.headers.get('cache-control') || '', /no-store/);
  assert.match(ok.body, /mock-refresh-token/, 'el refresh token se muestra en la página');

  // el mismo state no se puede reusar
  const reuso = await req('/auth/google/callback?state=' + encodeURIComponent(state) + '&code=c', { headers: H() });
  assert.strictEqual(reuso.status, 400);

  // error de Google (cancelado)
  const cancel = await req('/auth/google/callback?error=access_denied&state=x', { headers: H() });
  assert.strictEqual(cancel.status, 200);
  assert.match(cancel.body, /cancelada/i);
});

test('borrado del juego deja todo limpio', async () => {
  const del = await req('/api/admin/games/sunset-riders', { method: 'DELETE', headers: H() });
  assert.strictEqual(del.status, 200, JSON.stringify(del.body));

  const list = await req('/api/admin/games', { headers: H() });
  assert.strictEqual(list.body.games.filter((g) => g.source === 'drive').length, 0, 'el juego de Drive desapareció');
  assert.strictEqual(list.body.games.filter((g) => g.source === 'legacy').length, 10, 'borrar un drive no toca los legacy');

  const cat = await req('/api/catalog', { headers: H() });
  assert.deepStrictEqual(cat.body.games, []);

  const again = await req('/api/admin/games/sunset-riders', { method: 'DELETE', headers: H() });
  assert.strictEqual(again.status, 404);

  assert.ok(!fs.existsSync(path.join(process.env.PB_ROMS_DIR, 'ssriders-v2.zip')), 'ROM local borrado');
});

test('Super Mario de Drive aparece junto a los estáticos (NES ya verificada)', async () => {
  const nes = Buffer.concat([Buffer.from('NES\x1a'), Buffer.alloc(2048, 0)]);
  const fd = multipart(
    { title: 'Super Mario Bros', system: 'nes', genre: 'Plataformas', year: '1985', players: '1–2', desc: 'plataformas NES' },
    {
      rom: { name: 'supermario.nes', type: 'application/octet-stream', data: nes },
      cover: { name: 'mario.png', type: 'image/png', data: pngBuf() },
    }
  );
  const r = await req('/api/admin/games', { method: 'POST', headers: H(), body: fd });
  assert.strictEqual(r.status, 201, JSON.stringify(r.body));
  assert.strictEqual(r.body.game.id, 'super-mario-bros');

  // el launcher lo recibe desde /api/catalog, marcado sin verificar (NES sin core comprobado)
  const cat = await req('/api/catalog', { headers: H() });
  assert.strictEqual(cat.body.source, 'combined');
  const mario = cat.body.games.find((g) => g.id === 'super-mario-bros');
  assert.ok(mario, 'Super Mario entra en /api/catalog');
  assert.strictEqual(mario.verified, true, 'NES ya está verificada (nestopia y fceumm arrancaron)');
  assert.strictEqual(mario.cat, 'familia');
  assert.strictEqual(mario.emulator.core, 'nestopia');
  assert.match(mario.cover, /^\/library\/super-mario-bros\//);

  // y en /api/games convive con los ROMs legacy, sin migrar ni borrar nada
  const games = await req('/api/games', { headers: H() });
  const ids = games.body.games.map((g) => g.id);
  assert.ok(ids.includes('super-mario-bros'), 'Super Mario entra en /api/games');
  for (const id of ['ssriders', 'captain', 'cadillacs', 'mslug3', 'simpsons']) {
    assert.ok(ids.includes(id), 'el ROM legacy ' + id + ' sigue funcionando junto a Drive');
  }
  const entry = games.body.games.find((g) => g.id === 'super-mario-bros');
  assert.strictEqual(entry.rom, 'supermario.nes');
  assert.strictEqual(entry.ready, true, 'el ROM quedó en ROMS_DIR al subirlo');
  assert.deepStrictEqual(entry.cores, ['nestopia', 'fceumm']);
});

test('lista unificada del admin: legacy y drive con su fuente', async () => {
  const list = await req('/api/admin/games', { headers: H() });
  assert.strictEqual(list.status, 200, JSON.stringify(list.body));
  const games = list.body.games;

  // los 10 juegos del launcher marcados como legacy (los 5 arcade + los placeholders)
  const legacyIds = ['ssriders', 'captain', 'cadillacs', 'mslug3', 'simpsons', 'islander', 'mario', 'circus', 'excitebike', 'bomberman'];
  for (const id of legacyIds) {
    const g = games.find((x) => x.id === id);
    assert.ok(g, 'falta el legacy ' + id);
    assert.strictEqual(g.source, 'legacy', id + ' debe decir source legacy');
  }
  const cap = games.find((x) => x.id === 'captain');
  assert.strictEqual(cap.files.rom.name, 'captcom.zip', 'el legacy arcade declara su ROM');
  assert.ok(String(cap.coverPath).startsWith('assets/covers/'), 'la portada legacy apunta a assets/covers');
  const placeholder = games.find((x) => x.id === 'islander');
  assert.ok(!placeholder.files.rom, 'los placeholders no tienen ROM');

  // y los de Drive marcados como drive
  const mario = games.find((x) => x.id === 'super-mario-bros');
  assert.ok(mario, 'falta Super Mario (Drive)');
  assert.strictEqual(mario.source, 'drive');
  assert.strictEqual(games.length, 11, '10 legacy + 1 de Drive');
});

test('quitar un legacy lo saca del catálogo pero no borra su ROM', async () => {
  const romPath = path.join(process.env.PB_ROMS_DIR, 'captcom.zip');
  const contenido = zipBuf(4096);
  fs.writeFileSync(romPath, contenido);

  const del = await req('/api/admin/games/captain', { method: 'DELETE', headers: H() });
  assert.strictEqual(del.status, 200, JSON.stringify(del.body));
  assert.strictEqual(del.body.source, 'legacy');
  assert.strictEqual(del.body.hidden, true);

  // el ROM queda byte a byte igual: ni borrado ni modificado, sin migración
  assert.ok(fs.existsSync(romPath), 'el ROM legacy NO se borra');
  assert.deepStrictEqual(fs.readFileSync(romPath), contenido, 'el ROM legacy NO se modifica');

  // desaparece de lo que ve el launcher...
  const games = await req('/api/games', { headers: H() });
  assert.ok(!games.body.games.some((g) => g.id === 'captain'), 'ya no aparece en /api/games');
  const cat = await req('/api/catalog', { headers: H() });
  assert.ok(Array.isArray(cat.body.legacyHidden) && cat.body.legacyHidden.includes('captain'), 'legacyHidden lo lista');
  const list = await req('/api/admin/games', { headers: H() });
  const entry = list.body.games.find((g) => g.id === 'captain');
  assert.ok(entry, 'el admin lo sigue mostrando para poder restaurarlo');
  assert.strictEqual(entry.hidden, true, 'marcado como oculto');

  // ...y se puede restaurar
  const back = await req('/api/admin/games/captain/restore', { method: 'POST', headers: H() });
  assert.strictEqual(back.status, 200, JSON.stringify(back.body));
  assert.strictEqual(back.body.game.hidden, false);
  const games2 = await req('/api/games', { headers: H() });
  assert.ok(games2.body.games.some((g) => g.id === 'captain'), 'vuelve a /api/games tras restaurar');
  assert.ok(fs.existsSync(romPath), 'el ROM siguió intacto durante todo el proceso');
  assert.deepStrictEqual(fs.readFileSync(romPath), contenido, 'el ROM sigue byte a byte igual');
});

test('editar un legacy cambia metadatos sin mover archivos', async () => {
  const romPath = path.join(process.env.PB_ROMS_DIR, 'cadillacs.zip');
  fs.writeFileSync(romPath, zipBuf(2048));

  const ok = await req('/api/admin/games/cadillacs', {
    method: 'PATCH',
    headers: { ...H(), 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Cadillacs and Dinosaurs (DX)', genre: 'Beat em up' }),
  });
  assert.strictEqual(ok.status, 200, JSON.stringify(ok.body));
  assert.strictEqual(ok.body.game.source, 'legacy');
  assert.strictEqual(ok.body.game.title, 'Cadillacs and Dinosaurs (DX)');

  // el admin lo ve editado y el launcher lo recibiría vía legacyOverrides
  const list = await req('/api/admin/games', { headers: H() });
  assert.strictEqual(list.body.games.find((g) => g.id === 'cadillacs').title, 'Cadillacs and Dinosaurs (DX)');
  const cat = await req('/api/catalog', { headers: H() });
  assert.strictEqual(cat.body.legacyOverrides.cadillacs.title, 'Cadillacs and Dinosaurs (DX)');

  // el sistema de un legacy no se cambia (rompería el core del launcher)
  const sys = await req('/api/admin/games/cadillacs', {
    method: 'PATCH',
    headers: { ...H(), 'content-type': 'application/json' },
    body: JSON.stringify({ system: 'nes' }),
  });
  assert.strictEqual(sys.status, 400);

  // los archivos no se tocaron
  assert.ok(fs.existsSync(romPath), 'el ROM legacy sigue ahí');
  assert.deepStrictEqual(fs.readFileSync(romPath), zipBuf(2048), 'el ROM no se modificó');

  // volver a como estaba
  const undo = await req('/api/admin/games/cadillacs', {
    method: 'PATCH',
    headers: { ...H(), 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Cadillacs and Dinosaurs', genre: 'Beat-em-up' }),
  });
  assert.strictEqual(undo.status, 200, JSON.stringify(undo.body));
});


test('vaciar catálogo repara un manifiesto Drive obsoleto y conserva sus archivos', async () => {
  const staleManifestId = driveAdapter._state.manifestId;
  assert.ok(staleManifestId, 'hay un manifiesto Drive creado');
  driveAdapter._state.files.delete(staleManifestId); // simula el HTTP 404 de Drive
  const filesBefore = driveAdapter._state.files.size;
  const preservedFileIds = [...driveAdapter._state.files.keys()];
  const deletesBefore = driveAdapter._state.deletes.length;
  assert.ok(filesBefore > 0, 'hay ROM e imágenes para preservar');
  const emptied = await req('/api/admin/catalog/empty', { method: 'POST', headers: H() });
  assert.strictEqual(emptied.status, 200, JSON.stringify(emptied.body));
  assert.strictEqual(emptied.body.filesPreserved, true);
  assert.notStrictEqual(driveAdapter._state.manifestId, staleManifestId, 'se creó un manifiesto nuevo tras el 404');
  const admin = await req('/api/admin/games', { headers: H() });
  assert.deepStrictEqual(admin.body.games, [], 'admin queda vacío');
  const catalog = await req('/api/catalog', { headers: H() });
  assert.deepStrictEqual(catalog.body.games, [], 'catálogo dinámico vacío');
  const legacyIds = require('../public/js/games').STATIC_GAMES.map((g) => g.id);
  assert.deepStrictEqual(catalog.body.legacyHidden.slice().sort(), legacyIds.slice().sort());
  const launcher = await req('/api/games', { headers: H() });
  assert.deepStrictEqual(launcher.body.games, [], 'launcher sin juegos viejos');
  for (const id of preservedFileIds) assert.ok(driveAdapter._state.files.has(id), 'el archivo Drive sigue guardado: ' + id);
  assert.strictEqual(driveAdapter._state.deletes.length, deletesBefore, 'no se borraron archivos de Drive');
});
