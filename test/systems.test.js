'use strict';

const { test } = require('node:test');
const assert = require('node:assert');
const { SYSTEMS, getSystem, listSystems, isRomExtension, extensionOf } = require('../lib/systems');

test('arcade y nes verificados; el resto sigue sin verificar', () => {
  assert.strictEqual(SYSTEMS.arcade.verified, true);
  assert.strictEqual(SYSTEMS.nes.verified, true, 'NES arrancó con Super Mario (nestopia + fceumm)');
  assert.match(SYSTEMS.nes.notes, /Verificado/, 'nes debe decir verificado');
  for (const id of ['snes', 'genesis', 'gb', 'gba']) {
    assert.ok(SYSTEMS[id], 'falta ' + id);
    assert.strictEqual(SYSTEMS[id].verified, false, id + ' no puede estar verificado');
    assert.match(SYSTEMS[id].notes, /Sin verificar/, id + ' debe decir sin verificar');
  }
});

test('arcade trae fbneo con fallback mame2003_plus', () => {
  assert.strictEqual(SYSTEMS.arcade.core, 'fbneo');
  assert.strictEqual(SYSTEMS.arcade.altCore, 'mame2003_plus');
  assert.strictEqual(SYSTEMS.arcade.family, 'emulatorjs');
});

test('nes corre por familia emulatorjs con nestopia y fceumm', () => {
  assert.strictEqual(SYSTEMS.nes.core, 'nestopia');
  assert.strictEqual(SYSTEMS.nes.altCore, 'fceumm');
  assert.strictEqual(SYSTEMS.nes.family, 'emulatorjs');
  assert.strictEqual(SYSTEMS.nes.verified, true);
});

test('cada sistema tiene núcleo, extensiones y perfil de mando', () => {
  for (const s of listSystems()) {
    assert.ok(s.core, s.id + ' sin core');
    assert.ok(Array.isArray(s.exts) && s.exts.length, s.id + ' sin extensiones');
    assert.ok(s.maxPlayers >= 1, s.id + ' sin maxPlayers');
    assert.ok(['mame', 'sega', 'snes', 'gameboy', 'family'].includes(s.controllerProfile), s.id + ' perfil raro');
    assert.ok(s.colors && s.colors.length === 2, s.id + ' sin paleta');
  }
});

test('getSystem e isRomExtension', () => {
  assert.strictEqual(getSystem('ARCADE').id, 'arcade');
  assert.strictEqual(getSystem('playstation'), null);
  assert.strictEqual(getSystem(null), null);
  assert.strictEqual(isRomExtension('arcade', 'ssriders.zip'), true);
  assert.strictEqual(isRomExtension('arcade', 'ssriders.nes'), false);
  assert.strictEqual(isRomExtension('nes', 'mario.nes'), true);
  assert.strictEqual(isRomExtension('nes', 'mario.zip'), false);
  assert.strictEqual(extensionOf('A.ZIP'), 'zip');
  assert.strictEqual(extensionOf('sin-extension'), '');
});
