'use strict';

/* combineCatalog: la fusión que ve el launcher entre /api/catalog (Drive)
   y el catálogo estático de games.js. */

const { test } = require('node:test');
const assert = require('node:assert');
const { STATIC_GAMES, combineCatalog } = require('../public/js/games.js');

const MARIO = {
  id: 'super-mario-bros',
  title: 'Super Mario Bros',
  cat: 'familia',
  verified: false,
  emulator: { system: 'nes', core: 'nestopia', altCore: 'fceumm', rom: 'supermario.nes' },
};

test('sin juegos de Drive mantiene exactamente los estáticos', () => {
  assert.deepStrictEqual(combineCatalog([]), STATIC_GAMES);
  assert.deepStrictEqual(combineCatalog(null), STATIC_GAMES);
  assert.deepStrictEqual(combineCatalog(undefined), STATIC_GAMES);
  assert.strictEqual(STATIC_GAMES.length, 10, 'los 10 juegos estáticos siguen intactos');
});

test('el juego de Drive aparece junto a los estáticos', () => {
  const merged = combineCatalog([MARIO]);
  assert.strictEqual(merged.length, STATIC_GAMES.length + 1);
  const ids = merged.map((g) => g.id);
  for (const s of STATIC_GAMES) assert.ok(ids.includes(s.id), 'falta el estático ' + s.id);
  assert.ok(ids.includes('super-mario-bros'), 'falta Super Mario en el launcher');
  // los estáticos conservan su orden y los de Drive quedan al final
  assert.deepStrictEqual(ids.slice(0, STATIC_GAMES.length), STATIC_GAMES.map((g) => g.id));
  const mario = merged.find((g) => g.id === 'super-mario-bros');
  assert.strictEqual(mario.verified, false, 'NES sigue marcado sin verificar');
});

test('si Drive repite un id, pisa el estático sin duplicar', () => {
  const driveSs = { id: 'ssriders', title: 'Sunset Riders (Drive)', cat: 'arcade', verified: true };
  const merged = combineCatalog([driveSs]);
  assert.strictEqual(merged.length, STATIC_GAMES.length, 'no se duplica el juego');
  assert.strictEqual(merged.filter((g) => g.id === 'ssriders').length, 1);
  assert.strictEqual(merged.find((g) => g.id === 'ssriders').title, 'Sunset Riders (Drive)');
  assert.ok(merged.some((g) => g.id === 'mario'), 'los demás estáticos siguen');
});

test('legacyHidden (quitado desde el admin) lo saca del launcher', () => {
  const merged = combineCatalog([], { hidden: ['ssriders'], overrides: {} });
  assert.strictEqual(merged.length, STATIC_GAMES.length - 1, 'sólo falta el quitado');
  assert.ok(!merged.some((g) => g.id === 'ssriders'), 'ya no aparece en el launcher');
  assert.ok(merged.some((g) => g.id === 'captain'), 'los demás siguen');
  assert.ok(STATIC_GAMES.some((g) => g.id === 'ssriders'), 'el estático original queda intacto');
  // sin legacyState se comporta como antes
  assert.deepStrictEqual(combineCatalog([]), STATIC_GAMES);
});

test('legacyOverrides aplica ediciones del admin sin pisar a Drive', () => {
  const merged = combineCatalog([MARIO], {
    hidden: [],
    overrides: { captain: { title: 'Capitán Commando DX' }, 'super-mario-bros': { title: 'No me ve' } },
  });
  const cap = merged.find((g) => g.id === 'captain');
  assert.strictEqual(cap.title, 'Capitán Commando DX', 'la edición se aplica');
  assert.strictEqual(cap.emulator.core, 'fbneo', 'el emulator no se toca');
  assert.strictEqual(STATIC_GAMES.find((g) => g.id === 'captain').title, 'Capitán Commando', 'el original queda igual');
  // los overrides son para los estáticos: un juego de Drive no los recibe
  assert.strictEqual(merged.find((g) => g.id === 'super-mario-bros').title, 'Super Mario Bros');
  assert.ok(merged.some((g) => g.id === 'mario'), 'el estático sigue');
});
