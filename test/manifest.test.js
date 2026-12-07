'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const {
  emptyManifest,
  sanitizeId,
  uniqueId,
  validateGameInput,
  validateRomFile,
  validateImageFile,
  buildEmulator,
  validateManifest,
  gameToFrontend,
  formatSize,
} = require('../lib/manifest');

test('sanitizeId: minúsculas, guiones y sin acentos', () => {
  assert.strictEqual(sanitizeId('Sunset Riders'), 'sunset-riders');
  assert.strictEqual(sanitizeId('Capitán Commando'), 'capitan-commando');
  assert.strictEqual(sanitizeId('  --__  '), '');
  assert.strictEqual(sanitizeId(123), '123');
  assert.strictEqual(sanitizeId('../../etc/passwd'), 'etc-passwd');
});

test('uniqueId evita colisiones', () => {
  assert.strictEqual(uniqueId('a', []), 'a');
  assert.strictEqual(uniqueId('a', ['a']), 'a-2');
  assert.strictEqual(uniqueId('a', ['a', 'a-2']), 'a-3');
});

test('validateGameInput: alta válida', () => {
  const r = validateGameInput({
    title: 'Sunset Riders',
    system: 'arcade',
    genre: 'Run & Gun',
    year: '1991',
    players: '1–4',
    desc: 'Choque en el oeste.',
  });
  assert.strictEqual(r.ok, true, r.errors && r.errors.join(', '));
  assert.strictEqual(r.value.title, 'Sunset Riders');
  assert.strictEqual(r.value.system, 'arcade');
  assert.strictEqual(r.value.year, 1991);
});

test('validateGameInput: errores', () => {
  assert.strictEqual(validateGameInput({ system: 'arcade' }).ok, false); // sin title
  assert.strictEqual(validateGameInput({ title: 'x', system: 'atari' }).ok, false); // sistema raro
  const long = validateGameInput({ title: 'x'.repeat(81), system: 'nes' });
  assert.strictEqual(long.ok, false);
  const badYear = validateGameInput({ title: 'x', system: 'nes', year: '1800' });
  assert.strictEqual(badYear.ok, false);
});

test('validateGameInput: parcial (PATCH) admite cambios chicos', () => {
  const r = validateGameInput({ title: 'Otro nombre' }, { partial: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.value.title, 'Otro nombre');
  assert.strictEqual(r.value.system, undefined); // no se toca
});

test('validateRomFile: extensión, tamaño y nombre', () => {
  assert.strictEqual(validateRomFile('ssriders.zip', 'arcade', 2048).ok, true);
  assert.strictEqual(validateRomFile('ssriders.nes', 'arcade', 2048).ok, false);
  assert.strictEqual(validateRomFile('vacio.zip', 'arcade', 0).ok, false);
  assert.strictEqual(validateRomFile('gigante.zip', 'arcade', 500 * 1024 * 1024).ok, false);
  assert.strictEqual(validateRomFile('mario.nes', 'nes', 4096).ok, true);
  assert.strictEqual(validateRomFile('../mario.nes', 'nes', 4096).ok, false);
});

test('validateImageFile: sólo jpg/png/webp con límite de 8 MB', () => {
  assert.strictEqual(validateImageFile('p.jpg', 1000, 'image/jpeg').ok, true);
  assert.strictEqual(validateImageFile('p.gif', 1000, 'image/gif').ok, false);
  assert.strictEqual(validateImageFile('p.jpg', 9 * 1024 * 1024, 'image/jpeg').ok, false);
  const r = validateImageFile('foto.JPEG', 1000, 'image/jpeg');
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.name, 'portada.jpg');
});

test('buildEmulator arma el objeto que consume el launcher', () => {
  const e = buildEmulator('arcade', 'ssriders.zip');
  assert.strictEqual(e.system, 'arcade');
  assert.strictEqual(e.core, 'fbneo');
  assert.strictEqual(e.altCore, 'mame2003_plus');
  assert.strictEqual(e.rom, 'ssriders.zip');
  assert.strictEqual(e.maxPlayers, 4);
  const nes = buildEmulator('nes', 'mario.nes', 'mario-nes.zip');
  assert.strictEqual(nes.core, 'nestopia');
  assert.strictEqual(nes.coreRom, 'mario-nes.zip');
  assert.strictEqual(buildEmulator('atari', 'x.zip'), null);
});

test('validateManifest: acepta vacío y rechaza basura', () => {
  assert.strictEqual(validateManifest(emptyManifest()).ok, true);
  assert.strictEqual(validateManifest(null).ok, false);
  assert.strictEqual(validateManifest({ version: 99, games: [] }).ok, false);
  assert.strictEqual(validateManifest({ version: 1, games: 'no' }).ok, false);
  assert.strictEqual(
    validateManifest({ version: 1, games: [{ id: 'x', title: 't', system: 'nes', files: { rom: { id: 'f' } }, emulator: {} }] }).ok,
    true
  );
  assert.strictEqual(
    validateManifest({ version: 1, games: [{ id: 'Mal Id!', title: 't', system: 'nes', files: { rom: { id: 'f' } }, emulator: {} }] }).ok,
    false
    );
  assert.strictEqual(
    validateManifest({ version: 1, games: [{ id: 'a', title: 't', system: 'nes', files: { rom: { id: 'f' } }, emulator: {} }, { id: 'a', title: 't2', system: 'nes', files: { rom: { id: 'f2' } }, emulator: {} }] }).ok,
    false
  );
});

test('gameToFrontend da la forma que espera app.js', () => {
  const g = {
    id: 'ssriders',
    title: 'Sunset Riders',
    system: 'arcade',
    genre: 'Run & Gun',
    year: 1991,
    players: '1–4',
    desc: 'd',
    files: {
      rom: { id: 'r1', name: 'ssriders.zip', size: 2293760, mime: 'application/zip' },
      cover: { id: 'c1', name: 'portada.jpg', size: 100, mime: 'image/jpeg' },
      shots: [{ id: 's1', name: 'shot1.jpg', size: 50, mime: 'image/jpeg' }],
    },
    emulator: buildEmulator('arcade', 'ssriders.zip'),
  };
  const f = gameToFrontend(g);
  assert.strictEqual(f.cat, 'arcade');
  assert.strictEqual(f.cover, '/library/ssriders/portada.jpg');
  assert.deepStrictEqual(f.shots, ['/library/ssriders/shot1.jpg']);
  assert.strictEqual(f.verified, true);
  assert.ok(/^~/.test(f.size) || /KB|MB/.test(f.size), 'size ilegible: ' + f.size);
  assert.strictEqual(f.emulator.core, 'fbneo');
});

test('formatSize legible', () => {
  assert.strictEqual(formatSize(512), '512 B');
  assert.strictEqual(formatSize(40960), '40 KB');
  assert.strictEqual(formatSize(2293760), '~2.2 MB');
});
