'use strict';

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const mock = require('../lib/drive-mock');
const { createCatalog, magicOk } = require('../lib/catalog');

let base;
let cacheDir;
let romsDir;
let catalog;

function zipBuf(n = 2048) {
  return Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(n, 0x41)]);
}
function pngBuf() {
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
}
function up(field, filename, data, mime) {
  const tmp = path.join(base, 'up-' + Math.random().toString(36).slice(2) + '.tmp');
  fs.writeFileSync(tmp, data);
  return { field, filename, mime, tmp, size: data.length };
}

before(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-cat-'));
  cacheDir = path.join(base, 'data');
  romsDir = path.join(base, 'roms');
  mock.resetState();
  catalog = createCatalog(mock, { cacheDir, romsDir });
});

after(() => {
  fs.rmSync(base, { recursive: true, force: true });
});

test('alta: sube archivos, escribe manifiesto y cachea local', async () => {
  const game = await catalog.createGame(
    { title: 'Sunset Riders', system: 'arcade', genre: 'Run & Gun', year: '1991', players: '1–4', desc: 'oeste' },
    {
      rom: up('rom', 'ssriders.zip', zipBuf(), 'application/zip'),
      cover: up('cover', 'foto.png', pngBuf(), 'image/png'),
      shots: [up('shot1', 'cap1.png', pngBuf(), 'image/png')],
    }
  );
  assert.strictEqual(game.id, 'sunset-riders');
  assert.strictEqual(game.files.rom.name, 'ssriders.zip');
  assert.strictEqual(game.files.cover.name, 'portada.png');
  assert.strictEqual(game.files.shots.length, 1);
  assert.strictEqual(game.emulator.core, 'fbneo');

  assert.ok(fs.existsSync(path.join(romsDir, 'ssriders.zip')), 'ROM cacheado local');
  assert.ok(fs.existsSync(path.join(cacheDir, 'library', 'sunset-riders', 'portada.png')), 'portada cacheada');
  assert.ok(fs.existsSync(path.join(cacheDir, 'manifest.json')), 'manifiesto local');

  const front = await catalog.listFrontend();
  assert.strictEqual(front.length, 1);
  assert.strictEqual(front[0].cover, '/library/sunset-riders/portada.png');
  assert.strictEqual(front[0].cat, 'arcade');
  assert.strictEqual(front[0].verified, true);
});

test('alta rechaza extensión y magia inválidas', async () => {
  await assert.rejects(
    catalog.createGame({ title: 'Malo', system: 'arcade' }, { rom: up('rom', 'malo.txt', zipBuf(), 'text/plain') }),
    (e) => e.status === 400
  );
  await assert.rejects(
    catalog.createGame({ title: 'Malo2', system: 'arcade' }, { rom: up('rom', 'malo.zip', Buffer.from('NOESZIP'), 'application/zip') }),
    (e) => e.status === 400 && /magia/.test(e.message)
  );
  await assert.rejects(
    catalog.createGame({ title: 'SinRom', system: 'nes' }, {}),
    (e) => e.status === 400
  );
  const games = await catalog.listGames();
  assert.strictEqual(games.length, 1, 'los rechazos no alteran el manifiesto');
});

test('edición de metadatos (PATCH) y cambio de sistema', async () => {
  const g = await catalog.updateGame('sunset-riders', { title: 'Sunset Riders!', genre: 'Run' });
  assert.strictEqual(g.title, 'Sunset Riders!');
  assert.strictEqual(g.genre, 'Run');
  const g2 = await catalog.updateGame('sunset-riders', { system: 'nes' });
  assert.strictEqual(g2.system, 'nes');
  assert.strictEqual(g2.emulator.core, 'nestopia');
  const front = await catalog.listFrontend();
  assert.strictEqual(front[0].cat, 'familia');
  assert.strictEqual(front[0].verified, true, 'nes está verificada: el verified viene del sistema');
  await catalog.updateGame('sunset-riders', { system: 'arcade' }); // volver a arcade para el resto
  await assert.rejects(catalog.updateGame('no-existe', { title: 'x' }), (e) => e.status === 404);
  await assert.rejects(catalog.updateGame('sunset-riders', { year: '1800' }), (e) => e.status === 400);
});

test('reemplazo de ROM y de imágenes', async () => {
  const r = await catalog.setRom('sunset-riders', { rom: up('rom', 'ssriders-new.zip', zipBuf(4096), 'application/zip') });
  assert.strictEqual(r.game.files.rom.name, 'ssriders-new.zip');
  assert.ok(fs.existsSync(path.join(romsDir, 'ssriders-new.zip')));
  assert.ok(!fs.existsSync(path.join(romsDir, 'ssriders.zip')), 'el ROM viejo se borró local');
  assert.ok(mock._state.deletes.length >= 1, 'el archivo viejo se borró de Drive');

  const a = await catalog.setAssets('sunset-riders', {
    cover: up('cover', 'nueva.png', pngBuf(), 'image/png'),
    shots: [up('shot2', 'cap2.png', pngBuf(), 'image/png')],
  });
  assert.strictEqual(a.game.files.cover.name, 'portada.png');
  assert.strictEqual(a.game.files.shots.length, 2, 'la captura 1 sigue en su slot y la 2 se agrega');
  assert.strictEqual(a.game.files.shots[1].name, 'shot2.png');
});

test('resync repara archivos locales desde Drive', async () => {
  fs.unlinkSync(path.join(romsDir, 'ssriders-new.zip'));
  fs.rmSync(path.join(cacheDir, 'library', 'sunset-riders'), { recursive: true, force: true });

  await catalog.resyncStart();
  let st;
  for (let i = 0; i < 100; i++) {
    st = (await catalog.status()).resync;
    if (!st.running) break;
    await new Promise((r) => setTimeout(r, 10));
  }
  assert.strictEqual(st.running, false, 'el resync termina');
  assert.strictEqual(st.error, '');
  assert.ok(st.total >= 2, 'había archivos que reparar');
  assert.ok(fs.existsSync(path.join(romsDir, 'ssriders-new.zip')), 'ROM reparado');
  assert.ok(fs.existsSync(path.join(cacheDir, 'library', 'sunset-riders', 'portada.png')), 'portada reparada');
});

test('fallo al escribir el manifiesto no ensucia el catálogo', async () => {
  mock._state.failManifest = true;
  await assert.rejects(
    catalog.createGame({ title: 'Otro', system: 'arcade' }, { rom: up('rom', 'otro.zip', zipBuf(), 'application/zip') }),
    /fallo de manifiesto/
  );
  mock._state.failManifest = false;
  const games = await catalog.listGames();
  assert.strictEqual(games.length, 1, 'sigue el juego anterior, sin altas parciales');
});

test('borrado: manifiesto primero, después archivos', async () => {
  const before = mock._state.files.size;
  const r = await catalog.deleteGame('sunset-riders');
  assert.strictEqual(r.id, 'sunset-riders');
  const games = await catalog.listGames();
  assert.strictEqual(games.length, 0);
  assert.ok(mock._state.files.size < before, 'archivos de Drive borrados');
  assert.ok(!fs.existsSync(path.join(cacheDir, 'library', 'sunset-riders')), 'caché local borrada');
  assert.ok(!fs.existsSync(path.join(romsDir, 'ssriders-new.zip')), 'ROM local borrado');
  await assert.rejects(catalog.deleteGame('sunset-riders'), (e) => e.status === 404);
});

test('fallback controlado: Drive caído con copia local buena', async () => {
  // manifiesto local ya escrito por el alta inicial (y actualizado por cada persist)
  const localPath = path.join(cacheDir, 'manifest.json');
  assert.ok(fs.existsSync(localPath));
  const failing = {
    ...mock,
    ensureLibrary: async () => { throw new Error('Drive caído'); },
  };
  const cat2 = createCatalog(failing, { cacheDir, romsDir });
  const man = await cat2.loadSafe();
  assert.ok(man, 'cae a la copia local');
  assert.strictEqual(man.version, 1);

  const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-cat-empty-'));
  const cat3 = createCatalog(failing, { cacheDir: emptyDir, romsDir });
  assert.strictEqual(await cat3.loadSafe(), null, 'sin Drive y sin copia → null');
  await assert.rejects(cat3.requireManifest(), (e) => e.status === 503);
  fs.rmSync(emptyDir, { recursive: true, force: true });
});

test('magicOk: zip/7z/png/jpg reales vs basura', () => {
  const z = path.join(base, 'm.zip');
  fs.writeFileSync(z, zipBuf());
  assert.strictEqual(magicOk(z, 'a.zip'), true);
  fs.writeFileSync(z, Buffer.from('XX'));
  assert.strictEqual(magicOk(z, 'a.zip'), false);

  const s = path.join(base, 'm.7z');
  fs.writeFileSync(s, Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 0]));
  assert.strictEqual(magicOk(s, 'a.7z'), true);

  const p = path.join(base, 'm.png');
  fs.writeFileSync(p, pngBuf());
  assert.strictEqual(magicOk(p, 'a.png'), true);
  fs.writeFileSync(p, Buffer.from([0xff, 0xd8, 0xff, 0xe0]));
  assert.strictEqual(magicOk(p, 'a.png'), false);

  const j = path.join(base, 'm.jpg');
  fs.writeFileSync(j, Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]));
  assert.strictEqual(magicOk(j, 'a.jpg'), true);

  const g = path.join(base, 'm.gb');
  fs.writeFileSync(g, Buffer.from([0x00, 0x01]));
  assert.strictEqual(magicOk(g, 'a.gb'), true, 'gb sin magia confiable se acepta');
});
