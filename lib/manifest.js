'use strict';

/*
 * Esquema y validación del manifiesto de la biblioteca de Playbox en Drive.
 * El manifiesto es un JSON chico (metadatos + referencias a archivos de Drive);
 * los archivos pesados viven como hijos de la carpeta de la biblioteca.
 */

const { getSystem, extensionOf } = require('./systems');

const MANIFEST_NAME = 'manifest.json';
const MANIFEST_VERSION = 1;
const LIBRARY_FOLDER_NAME = 'Playbox Biblioteca';
const LIBRARY_APP_PROPS = { playbox: 'biblioteca' };
const GAMES_DIR = 'juegos';

const ID_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const LIMITS = {
  title: 80,
  genre: 40,
  desc: 1000,
  players: 12,
  yearMin: 1970,
  yearMax: 2036,
  shots: 4,
  romBytes: 400 * 1024 * 1024,
  imageBytes: 8 * 1024 * 1024,
};

function emptyManifest() {
  return { version: MANIFEST_VERSION, updatedAt: new Date().toISOString(), games: [] };
}

function sanitizeId(raw) {
  const base = String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return ID_RE.test(base) ? base : '';
}

function uniqueId(base, taken) {
  const set = new Set(taken);
  if (!set.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const cand = (base + '-' + n).slice(0, 64);
    if (!set.has(cand)) return cand;
  }
  return base + '-' + Date.now().toString(36);
}

function str(v, max, { required = false, label = 'campo' } = {}) {
  const s = v == null ? '' : String(v).trim();
  if (!s) return required ? { error: label + ' es obligatorio' } : { value: '' };
  if (s.length > max) return { error: label + ' supera ' + max + ' caracteres' };
  return { value: s };
}

function validateGameInput(input, { partial = false } = {}) {
  const errors = [];
  const out = {};
  const i = input && typeof input === 'object' ? input : {};

  if (i.id !== undefined && i.id !== null && String(i.id).trim() !== '') {
    const id = sanitizeId(i.id);
    if (!id) errors.push('id: usar solo minúsculas, números, guiones');
    else out.id = id;
  }

  const title = str(i.title, LIMITS.title, { required: !partial, label: 'title' });
  if (title.error) errors.push(title.error);
  else if (title.value) out.title = title.value;

  if (i.system !== undefined || !partial) {
    const sys = getSystem(i.system);
    if (!sys) errors.push('system: debe ser uno de ' + ['arcade', 'nes', 'snes', 'genesis', 'gb', 'gba'].join(', '));
    else out.system = sys.id;
  }

  const genre = str(i.genre, LIMITS.genre, { label: 'genre' });
  if (genre.error) errors.push(genre.error);
  else out.genre = genre.value;

  const players = str(i.players, LIMITS.players, { label: 'players' });
  if (players.error) errors.push(players.error);
  else out.players = players.value;

  const desc = str(i.desc, LIMITS.desc, { label: 'desc' });
  if (desc.error) errors.push(desc.error);
  else out.desc = desc.value;

  if (i.year !== undefined && i.year !== '' && i.year != null) {
    const y = Number(i.year);
    if (!Number.isInteger(y) || y < LIMITS.yearMin || y > LIMITS.yearMax) {
      errors.push('year: entero entre ' + LIMITS.yearMin + ' y ' + LIMITS.yearMax);
    } else out.year = y;
  } else if (!partial) out.year = null;

  if (i.coreRom !== undefined && i.coreRom !== '' && i.coreRom != null) {
    const coreRom = str(i.coreRom, 120, { label: 'coreRom' });
    if (coreRom.error) errors.push(coreRom.error);
    else out.coreRom = sanitizeRomName(coreRom.value);
    if (out.coreRom === '') errors.push('coreRom: nombre de archivo inválido');
  }

  return errors.length ? { ok: false, errors } : { ok: true, value: out };
}

function sanitizeRomName(name) {
  const base = String(name || '').trim().replace(/[\\/]/g, '');
  if (!base || base.charCodeAt(0) === 46) return ''; // nada de nombres ocultos ni ".."
  return base.slice(0, 120);
}

function validateRomFile(fileName, systemId, byteLength) {
  const sys = getSystem(systemId);
  if (!sys) return { ok: false, error: 'system inválido' };
  const name = sanitizeRomName(fileName);
  if (!name) return { ok: false, error: 'nombre de archivo inválido' };
  const ext = extensionOf(name);
  if (!sys.exts.includes(ext)) {
    return { ok: false, error: 'extensión .' + ext + ' no corresponde a ' + sys.label + ' (permitidas: ' + sys.exts.join(', ') + ')' };
  }
  if (!(byteLength > 0)) return { ok: false, error: 'archivo vacío' };
  if (byteLength > LIMITS.romBytes) {
    return { ok: false, error: 'ROM mayor a ' + Math.round(LIMITS.romBytes / (1024 * 1024)) + ' MB' };
  }
  return { ok: true, name };
}

function validateImageFile(fileName, byteLength, mime) {
  const name = String(fileName || '').trim();
  if (!name) return { ok: false, error: 'falta el archivo' };
  const ext = extensionOf(name);
  if (!['jpg', 'jpeg', 'png', 'webp'].includes(ext)) {
    return { ok: false, error: 'imagen debe ser jpg, png o webp' };
  }
  if (!(byteLength > 0)) return { ok: false, error: 'archivo vacío' };
  if (byteLength > LIMITS.imageBytes) {
    return { ok: false, error: 'imagen mayor a ' + Math.round(LIMITS.imageBytes / (1024 * 1024)) + ' MB' };
  }
  const okMime = ['image/jpeg', 'image/png', 'image/webp'];
  if (mime && !okMime.includes(mime)) return { ok: false, error: 'tipo de contenido inválido' };
  const m = ext === 'jpeg' ? 'jpg' : ext;
  return { ok: true, name: 'portada.' + m, ext: m, mime: 'image/' + (m === 'jpg' ? 'jpeg' : m) };
}

function validateShotFile(fileName, index, byteLength, mime) {
  const res = validateImageFile(fileName, byteLength, mime);
  if (!res.ok) return res;
  return { ok: true, name: 'shot' + (index + 1) + '.' + res.ext, ext: res.ext, mime: res.mime };
}

function buildEmulator(systemId, romName, coreRom) {
  const sys = getSystem(systemId);
  if (!sys) return null;
  const emu = {
    system: sys.id,
    core: sys.core,
    altCore: sys.altCore,
    rom: romName,
    maxPlayers: sys.maxPlayers,
    controllerProfile: sys.controllerProfile,
  };
  if (coreRom) emu.coreRom = coreRom;
  return emu;
}

function validateManifest(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return { ok: false, error: 'manifiesto no es un objeto' };
  if (obj.version !== MANIFEST_VERSION) return { ok: false, error: 'versión de manifiesto no soportada: ' + String(obj.version) };
  if (!Array.isArray(obj.games)) return { ok: false, error: 'games no es una lista' };
  const ids = new Set();
  for (const g of obj.games) {
    if (!g || typeof g !== 'object') return { ok: false, error: 'entrada de juego inválida' };
    if (!ID_RE.test(String(g.id || ''))) return { ok: false, error: 'id inválido: ' + String(g.id) };
    if (ids.has(g.id)) return { ok: false, error: 'id duplicado: ' + g.id };
    ids.add(g.id);
    if (typeof g.title !== 'string' || !g.title) return { ok: false, error: 'title inválido en ' + g.id };
    if (!getSystem(g.system)) return { ok: false, error: 'system inválido en ' + g.id };
    if (!g.emulator || typeof g.emulator !== 'object') return { ok: false, error: 'emulator inválido en ' + g.id };
    if (!g.files || typeof g.files !== 'object') return { ok: false, error: 'files inválido en ' + g.id };
    if (!g.files.rom || typeof g.files.rom.id !== 'string') return { ok: false, error: 'rom faltante en ' + g.id };
  }
  return { ok: true };
}

function formatSize(bytes) {
  const b = Number(bytes) || 0;
  if (b < 1024) return b + ' B';
  if (b < 1024 * 1024) return Math.round(b / 1024) + ' KB';
  const mb = b / (1024 * 1024);
  return '~' + (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + ' MB';
}

function gameToFrontend(game) {
  const sys = getSystem(game.system) || {};
  const rom = game.files && game.files.rom;
  const cover = game.files && game.files.cover;
  const shots = (game.files && Array.isArray(game.files.shots) ? game.files.shots : [])
    .filter((s) => s && s.name)
    .map((s) => '/library/' + game.id + '/' + s.name);
  return {
    id: game.id,
    title: game.title,
    cat: sys.cat || 'familia',
    genre: game.genre || '',
    year: game.year || null,
    players: game.players || '',
    size: rom ? formatSize(rom.size) : '',
    color1: (sys.colors && sys.colors[0]) || '#fb923c',
    color2: (sys.colors && sys.colors[1]) || '#b91c1c',
    cover: cover && cover.name ? '/library/' + game.id + '/' + cover.name : '',
    shots,
    desc: game.desc || '',
    emulator: game.emulator,
    verified: !!sys.verified,
  };
}

module.exports = {
  MANIFEST_NAME,
  MANIFEST_VERSION,
  LIBRARY_FOLDER_NAME,
  LIBRARY_APP_PROPS,
  GAMES_DIR,
  ID_RE,
  LIMITS,
  emptyManifest,
  sanitizeId,
  uniqueId,
  sanitizeRomName,
  validateGameInput,
  validateRomFile,
  validateImageFile,
  validateShotFile,
  buildEmulator,
  validateManifest,
  formatSize,
  gameToFrontend,
};
