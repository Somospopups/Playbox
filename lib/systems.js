'use strict';

/*
 * Registro de sistemas de Playbox (lado servidor).
 * Fuente: @grimmdev/retrokit 0.4.22 (CoreRegistry).
 * verified: true  → probado en Playbox con ROM real.
 * verified: false → declarado en RetroKit pero todavía sin verificar acá.
 */

const SYSTEMS = {
  arcade: {
    id: 'arcade',
    label: 'Arcade',
    cat: 'arcade',
    core: 'fbneo',
    altCore: 'mame2003_plus',
    family: 'emulatorjs',
    verified: true,
    notes: 'Verificado en Playbox: fbneo con bundle local en /emulatorjs-cores/ y fallback a mame2003_plus.',
    exts: ['zip', '7z'],
    maxPlayers: 4,
    controllerProfile: 'mame',
    colors: ['#fb923c', '#b91c1c'],
  },
  nes: {
    id: 'nes',
    label: 'Nintendo NES',
    cat: 'familia',
    core: 'nestopia',
    altCore: 'fceumm',
    family: 'emulatorjs',
    verified: true,
    notes: 'Verificado en Playbox: nestopia arrancó con Super Mario Bros (bundle local en /emulatorjs-cores/) y fceumm probado como alternativa el 07/12/2026.',
    exts: ['nes', 'fds', 'unf'],
    maxPlayers: 4,
    controllerProfile: 'family',
    colors: ['#ef4444', '#1d4ed8'],
  },
  snes: {
    id: 'snes',
    label: 'Super Nintendo',
    cat: 'familia',
    core: 'snes9x',
    altCore: 'snes9x',
    family: 'libretro',
    verified: false,
    notes: 'Sin verificar en Playbox: RetroKit lo registra como familia libretro y todavía no se probó con una ROM real acá.',
    exts: ['smc', 'sfc', 'fig'],
    maxPlayers: 4,
    controllerProfile: 'snes',
    colors: ['#a855f7', '#2563eb'],
  },
  genesis: {
    id: 'genesis',
    label: 'Sega Genesis / Mega Drive',
    cat: 'familia',
    core: 'genesis_plus_gx',
    altCore: 'picodrive',
    family: 'libretro',
    verified: false,
    notes: 'Sin verificar en Playbox: RetroKit lo registra como familia libretro y todavía no se probó con una ROM real acá.',
    exts: ['md', 'smd', 'gen', 'bin'],
    maxPlayers: 4,
    controllerProfile: 'sega',
    colors: ['#60a5fa', '#1e3a8a'],
  },
  gb: {
    id: 'gb',
    label: 'Game Boy / Color',
    cat: 'familia',
    core: 'gambatte',
    altCore: 'gambatte',
    family: 'libretro',
    verified: false,
    notes: 'Sin verificar en Playbox: RetroKit lo registra como familia libretro y todavía no se probó con una ROM real acá.',
    exts: ['gb', 'gbc'],
    maxPlayers: 2,
    controllerProfile: 'gameboy',
    colors: ['#22c55e', '#166534'],
  },
  gba: {
    id: 'gba',
    label: 'Game Boy Advance',
    cat: 'familia',
    core: 'mgba',
    altCore: 'mgba',
    family: 'libretro',
    verified: false,
    notes: 'Sin verificar en Playbox: RetroKit lo registra como familia libretro y todavía no se probó con una ROM real acá.',
    exts: ['gba'],
    maxPlayers: 4,
    controllerProfile: 'gameboy',
    colors: ['#f97316', '#7c3aed'],
  },
};

function getSystem(id) {
  if (typeof id !== 'string') return null;
  return SYSTEMS[id.toLowerCase()] || null;
}

function listSystems() {
  return Object.keys(SYSTEMS).map((k) => SYSTEMS[k]);
}

function allowedExtensions(systemId) {
  const s = getSystem(systemId);
  return s ? s.exts.slice() : [];
}

function extensionOf(fileName) {
  const m = /\.([A-Za-z0-9]+)$/.exec(String(fileName || ''));
  return m ? m[1].toLowerCase() : '';
}

function isRomExtension(systemId, fileName) {
  const ext = extensionOf(fileName);
  return !!ext && allowedExtensions(systemId).includes(ext);
}

module.exports = { SYSTEMS, getSystem, listSystems, allowedExtensions, extensionOf, isRomExtension };
