'use strict';

/*
 * Catálogo de juegos: manifiesto en Drive + copia local (fallback controlado).
 * - Fuente única del catálogo dinámico; nunca toca el catálogo estático del frontend.
 * - Mutex en proceso: las escrituras se serializan (archivo primero, manifiesto al final).
 * - Almacenamiento: archivos primero en Drive y caché local; el manifiesto se
 *   escribe al final (y en borrados, primero el manifiesto y después los archivos).
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const {
  MANIFEST_NAME,
  emptyManifest,
  validateManifest,
  validateGameInput,
  validateRomFile,
  validateImageFile,
  validateShotFile,
  buildEmulator,
  sanitizeId,
  uniqueId,
  gameToFrontend,
} = require('./manifest');
const { extensionOf } = require('./systems');

function httpError(status, message, errors) {
  const e = new Error(message || (errors && errors[0]) || 'error');
  e.status = status;
  if (errors) e.errors = errors;
  return e;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function magicOk(filePath, name) {
  const ext = extensionOf(name);
  let head;
  try {
    const fd = fs.openSync(filePath, 'r');
    const b = Buffer.alloc(12);
    const n = fs.readSync(fd, b, 0, 12, 0);
    fs.closeSync(fd);
    head = b.slice(0, n);
  } catch {
    return false;
  }
  if (head.length < 2) return false;
  if (ext === 'zip') return head.slice(0, 2).toString('latin1') === 'PK';
  if (ext === '7z') return head.slice(0, 6).equals(Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]));
  if (ext === 'nes') return head.slice(0, 4).toString('latin1') === 'NES\u001a';
  if (ext === 'jpg' || ext === 'jpeg') return head[0] === 0xff && head[1] === 0xd8;
  if (ext === 'png') return head.slice(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
  if (ext === 'webp') return head.slice(0, 4).toString('latin1') === 'RIFF' && head.slice(8, 12).toString('latin1') === 'WEBP';
  return true; // gb/gbc/gba/md/smd/gen/bin/fig/fds/unf: sin magia confiable
}

function fileMissing(p) {
  try {
    const st = fs.statSync(p);
    return !st.isFile() || st.size <= 0;
  } catch {
    return true;
  }
}

function rmrf(p) {
  try { fs.rmSync(p, { recursive: true, force: true }); } catch { /* ya fue */ }
}

function unlinkIfLonely(dir, name, man) {
  if (!name) return;
  const stillUsed = man.games.some((g) => g.files && g.files.rom && g.files.rom.name === name);
  if (stillUsed) return;
  try { fs.unlinkSync(path.join(dir, name)); } catch { /* no estaba */ }
}

function createCatalog(adapter, { cacheDir, romsDir, legacyGames = [] }) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const localManifestPath = path.join(cacheDir, MANIFEST_NAME);
  const legacyList = Array.isArray(legacyGames) ? legacyGames : [];

  let cache = null;
  let lastError = '';
  let lastSyncAt = '';
  let chain = Promise.resolve();
  let resync = { running: false, done: 0, total: 0, error: '', at: '' };

  function withLock(fn) {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  }

  function writeLocal(man) {
    const tmp = localManifestPath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(man, null, 2));
    fs.renameSync(tmp, localManifestPath);
  }

  function readLocal() {
    try {
      const man = JSON.parse(fs.readFileSync(localManifestPath, 'utf8'));
      const v = validateManifest(man);
      if (v.ok) return man;
      lastError = 'copia local inválida: ' + v.error;
    } catch { /* sin copia o JSON roto */ }
    return null;
  }

  function assetPath(gameId, file) {
    return path.join(cacheDir, 'library', String(gameId), String(file));
  }

  function cacheAsset(gameId, file, tmpPath) {
    const dest = assetPath(gameId, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(tmpPath, dest);
  }

  function cacheRom(name, tmpPath) {
    fs.mkdirSync(romsDir, { recursive: true });
    const dest = path.join(romsDir, name);
    fs.copyFileSync(tmpPath, dest);
  }

  async function persist(man) {
    const folder = await adapter.ensureLibrary();
    const fid = await adapter.getManifestFileId(folder.id);
    if (!fid) {
      await adapter.createJson(folder.id, MANIFEST_NAME, man);
    } else {
      try {
        await adapter.writeJson(fid, man);
      } catch (e) {
        const missingManifest = e && (e.code === 'not-found' || (e.code === 'upload-failed' && /HTTP 404/.test(e.message || '')));
        if (!missingManifest || typeof adapter.setManifestFileId !== 'function') throw e;
        // El id cacheado puede apuntar a un manifiesto borrado/traspapelado en Drive.
        adapter.setManifestFileId('');
        const refreshedId = await adapter.getManifestFileId(folder.id);
        if (refreshedId === fid) throw e; // sigue listado: no crear duplicados a ciegas
        if (refreshedId) await adapter.writeJson(refreshedId, man);
        else await adapter.createJson(folder.id, MANIFEST_NAME, man);
      }
    }
    writeLocal(man);
    cache = man;
    lastSyncAt = new Date().toISOString();
    lastError = '';
  }

  async function loadSafe() {
    if (cache) return cache;
    let driveErr = '';
    try {
      const folder = await adapter.ensureLibrary();
      const fid = await adapter.getManifestFileId(folder.id);
      if (fid) {
        const man = await adapter.readJson(fid);
        if (man) {
          const v = validateManifest(man);
          if (v.ok) {
            cache = man;
            writeLocal(man);
            lastSyncAt = new Date().toISOString();
            lastError = '';
            return cache;
          }
          driveErr = 'manifiesto inválido: ' + v.error;
        }
      } else {
        const loc = readLocal();
        if (loc) { cache = loc; return cache; }
        cache = emptyManifest();
        lastError = '';
        return cache;
      }
    } catch (e) {
      driveErr = e.message || String(e);
    }
    lastError = driveErr;
    const loc = readLocal();
    if (loc) { cache = loc; return cache; }
    return null;
  }

  async function requireManifest() {
    const man = await loadSafe();
    if (!man) throw httpError(503, 'Drive no está disponible y no hay copia local del manifiesto');
    return man;
  }

  function findGame(man, id) {
    return man.games.find((g) => g.id === id) || null;
  }

  function takeTmp(upload) {
    if (!upload || !upload.tmp) return null;
    return upload;
  }

  async function createGame(rawInput, upload) {
    const v = validateGameInput(rawInput);
    if (!v.ok) throw httpError(400, 'Revisá los datos del juego', v.errors);
    const input = v.value;

    const rom = takeTmp(upload && upload.rom);
    if (!rom) throw httpError(400, 'Falta el ROM');
    const rv = validateRomFile(rom.filename, input.system, rom.size);
    if (!rv.ok) throw httpError(400, rv.error);
    if (!magicOk(rom.tmp, rv.name)) throw httpError(400, 'El ROM no parece un archivo válido (magia zip/7z)');

    const cover = takeTmp(upload && upload.cover);
    let cv = null;
    if (cover) {
      cv = validateImageFile(cover.filename, cover.size, cover.mime);
      if (!cv.ok) throw httpError(400, 'Portada: ' + cv.error);
      if (!magicOk(cover.tmp, cv.name)) throw httpError(400, 'La portada no es una imagen válida');
    }

    const shotsIn = (upload && Array.isArray(upload.shots) ? upload.shots : []).map(takeTmp).filter(Boolean);
    const shotVals = [];
    for (let i = 0; i < shotsIn.length; i++) {
      const s = shotsIn[i];
      const sv = validateShotFile(s.filename, i, s.size, s.mime);
      if (!sv.ok) throw httpError(400, 'Captura ' + (i + 1) + ': ' + sv.error);
      if (!magicOk(s.tmp, sv.name)) throw httpError(400, 'La captura ' + (i + 1) + ' no es una imagen válida');
      shotVals.push({ file: s, val: sv });
    }

    return withLock(async () => {
      const man = structuredClone(await requireManifest());
      const base = sanitizeId(input.id || input.title);
      if (!base) throw httpError(400, 'No se pudo generar un id válido a partir del título');
      const id = uniqueId(base, man.games.map((g) => g.id));
      const folder = await adapter.ensureLibrary();

      cacheRom(rv.name, rom.tmp);

      const romRef = {
        id: (await adapter.uploadFile(rom.tmp, { name: rv.name, parentId: folder.id, mimeType: rom.mime || 'application/zip' })).id,
        name: rv.name,
        size: rom.size,
        mime: rom.mime || 'application/zip',
      };

      let coverRef = null;
      if (cover && cv) {
        cacheAsset(id, cv.name, cover.tmp);
        const f = await adapter.uploadFile(cover.tmp, { name: cv.name, parentId: folder.id, mimeType: cv.mime });
        coverRef = { id: f.id, name: cv.name, size: cover.size, mime: cv.mime };
      }

      const shotRefs = [];
      for (const { file, val } of shotVals) {
        cacheAsset(id, val.name, file.tmp);
        const f = await adapter.uploadFile(file.tmp, { name: val.name, parentId: folder.id, mimeType: val.mime });
        shotRefs.push({ id: f.id, name: val.name, size: file.size, mime: val.mime });
      }

      const now = new Date().toISOString();
      const game = {
        id,
        title: input.title,
        system: input.system,
        genre: input.genre || '',
        year: input.year == null ? null : input.year,
        players: input.players || '',
        desc: input.desc || '',
        files: { cover: coverRef, shots: shotRefs, rom: romRef },
        emulator: buildEmulator(input.system, rv.name, input.coreRom),
        createdAt: now,
        updatedAt: now,
      };
      man.games.push(game);
      man.updatedAt = now;
      await persist(man);
      return game;
    });
  }

  async function updateGame(id, rawPatch) {
    const patch = { ...(rawPatch || {}) };
    delete patch.id;
    const v = validateGameInput(patch, { partial: true });
    if (!v.ok) throw httpError(400, 'Revisá los datos', v.errors);
    const p = v.value;

    return withLock(async () => {
      const man = structuredClone(await requireManifest());
      const game = findGame(man, id);
      if (!game) throw httpError(404, 'Juego no encontrado');

      if (p.title !== undefined) game.title = p.title;
      if (p.genre !== undefined) game.genre = p.genre;
      if (p.year !== undefined) game.year = p.year;
      if (p.players !== undefined) game.players = p.players;
      if (p.desc !== undefined) game.desc = p.desc;

      const systemChanged = p.system !== undefined && p.system !== game.system;
      if (systemChanged) game.system = p.system;
      if (systemChanged || p.coreRom !== undefined) {
        const coreRom = p.coreRom !== undefined ? p.coreRom : game.emulator.coreRom;
        game.emulator = buildEmulator(game.system, game.files.rom.name, coreRom);
      }
      game.updatedAt = new Date().toISOString();
      man.updatedAt = game.updatedAt;
      await persist(man);
      return game;
    });
  }

  async function deleteGame(id) {
    return withLock(async () => {
      const man = structuredClone(await requireManifest());
      const game = findGame(man, id);
      if (!game) throw httpError(404, 'Juego no encontrado');

      const man2 = {
        ...man,
        games: man.games.filter((g) => g.id !== id),
        updatedAt: new Date().toISOString(),
      };
      await persist(man2); // manifiesto primero

      const warnings = [];
      const refs = [game.files.rom, game.files.cover, ...(game.files.shots || [])].filter((r) => r && r.id);
      for (const r of refs) {
        try { await adapter.deleteFile(r.id); } catch (e) { warnings.push('no se pudo borrar ' + r.name + ' de Drive'); }
      }
      rmrf(path.join(cacheDir, 'library', id));
      unlinkIfLonely(romsDir, game.files.rom && game.files.rom.name, man2);
      return { id, warnings };
    });
  }

  async function setRom(id, upload) {
    const rom = takeTmp(upload && upload.rom);
    if (!rom) throw httpError(400, 'Falta el ROM');

    return withLock(async () => {
      const man = structuredClone(await requireManifest());
      const game = findGame(man, id);
      if (!game) throw httpError(404, 'Juego no encontrado');

      const rv = validateRomFile(rom.filename, game.system, rom.size);
      if (!rv.ok) throw httpError(400, rv.error);
      if (!magicOk(rom.tmp, rv.name)) throw httpError(400, 'El ROM no parece un archivo válido (magia zip/7z)');

      const folder = await adapter.ensureLibrary();
      cacheRom(rv.name, rom.tmp);
      const f = await adapter.uploadFile(rom.tmp, { name: rv.name, parentId: folder.id, mimeType: rom.mime || 'application/zip' });

      const old = game.files.rom;
      game.files.rom = { id: f.id, name: rv.name, size: rom.size, mime: rom.mime || 'application/zip' };
      if (game.emulator) game.emulator.rom = rv.name;
      game.updatedAt = new Date().toISOString();
      man.updatedAt = game.updatedAt;
      await persist(man);

      const warnings = [];
      if (old && old.id && old.id !== f.id) {
        try { await adapter.deleteFile(old.id); } catch { warnings.push('no se pudo borrar el ROM viejo de Drive'); }
      }
      if (old && old.name && old.name !== rv.name) unlinkIfLonely(romsDir, old.name, man);
      return { game, warnings };
    });
  }

  async function setAssets(id, upload) {
    const cover = takeTmp(upload && upload.cover);
    const shotsIn = (upload && Array.isArray(upload.shots) ? upload.shots : []).map(takeTmp).filter(Boolean);

    return withLock(async () => {
      const man = structuredClone(await requireManifest());
      const game = findGame(man, id);
      if (!game) throw httpError(404, 'Juego no encontrado');

      const olds = [];
      let coverRef = game.files.cover;
      const shotRefs = Array.isArray(game.files.shots) ? game.files.shots.slice() : [];

      if (cover) {
        const cv = validateImageFile(cover.filename, cover.size, cover.mime);
        if (!cv.ok) throw httpError(400, 'Portada: ' + cv.error);
        if (!magicOk(cover.tmp, cv.name)) throw httpError(400, 'La portada no es una imagen válida');
        const folder = await adapter.ensureLibrary();
        cacheAsset(id, cv.name, cover.tmp);
        const f = await adapter.uploadFile(cover.tmp, { name: cv.name, parentId: folder.id, mimeType: cv.mime });
        if (coverRef) olds.push(coverRef);
        coverRef = { id: f.id, name: cv.name, size: cover.size, mime: cv.mime };
      }

      for (const s of shotsIn) {
        const idx = /^shot([1-4])$/.exec(String(s.field || ''));
        if (!idx) throw httpError(400, 'Captura con nombre de campo inválido');
        const i = Number(idx[1]) - 1;
        const sv = validateShotFile(s.filename, i, s.size, s.mime);
        if (!sv.ok) throw httpError(400, 'Captura ' + (i + 1) + ': ' + sv.error);
        if (!magicOk(s.tmp, sv.name)) throw httpError(400, 'La captura ' + (i + 1) + ' no es una imagen válida');
        const folder = await adapter.ensureLibrary();
        cacheAsset(id, sv.name, s.tmp);
        const f = await adapter.uploadFile(s.tmp, { name: sv.name, parentId: folder.id, mimeType: sv.mime });
        if (shotRefs[i]) olds.push(shotRefs[i]);
        shotRefs[i] = { id: f.id, name: sv.name, size: s.size, mime: sv.mime };
      }

      game.files.cover = coverRef;
      game.files.shots = shotRefs.filter(Boolean);
      game.updatedAt = new Date().toISOString();
      man.updatedAt = game.updatedAt;
      await persist(man);

      const warnings = [];
      for (const r of olds) {
        const still = (r === coverRef) || game.files.shots.some((s) => s.id === r.id);
        if (still) continue;
        try { await adapter.deleteFile(r.id); } catch { warnings.push('no se pudo borrar ' + r.name + ' de Drive'); }
      }
      return { game, warnings };
    });
  }

  async function ensureAsset(gameId, file) {
    const dest = assetPath(gameId, file);
    if (!fileMissing(dest)) return dest;
    const man = await loadSafe();
    if (!man) return null;
    const game = findGame(man, gameId);
    if (!game) return null;
    const ref = [game.files.cover, ...(game.files.shots || [])].find((r) => r && r.name === file);
    if (!ref) return null;
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      await adapter.downloadFile(ref.id, dest);
      return fileMissing(dest) ? null : dest;
    } catch (e) {
      lastError = e.message || String(e);
      return null;
    }
  }

  async function ensureRom(name) {
    const dest = path.join(romsDir, name);
    if (!fileMissing(dest)) return dest;
    const man = await loadSafe();
    if (!man) return null;
    const game = (man.games || []).find((g) => g.files && g.files.rom && g.files.rom.name === name);
    if (!game) return null;
    try {
      fs.mkdirSync(romsDir, { recursive: true });
      await adapter.downloadFile(game.files.rom.id, dest);
      return fileMissing(dest) ? null : dest;
    } catch (e) {
      lastError = e.message || String(e);
      return null;
    }
  }

  async function resyncStart() {
    if (resync.running) return resync;
    resync = { running: true, done: 0, total: 0, error: '', at: '' };
    (async () => {
      try {
        const man = structuredClone(await requireManifest());
        const tasks = [];
        for (const g of man.games) {
          if (g.files.rom) tasks.push({ ref: g.files.rom, dest: path.join(romsDir, g.files.rom.name) });
          if (g.files.cover) tasks.push({ ref: g.files.cover, dest: assetPath(g.id, g.files.cover.name) });
          for (const s of g.files.shots || []) tasks.push({ ref: s, dest: assetPath(g.id, s.name) });
        }
        resync.total = tasks.length;
        for (const t of tasks) {
          const need = fileMissing(t.dest) || (() => {
            try { return fs.statSync(t.dest).size !== Number(t.ref.size || -1); } catch { return true; }
          })();
          if (need) {
            fs.mkdirSync(path.dirname(t.dest), { recursive: true });
            await adapter.downloadFile(t.ref.id, t.dest);
          }
          resync.done++;
        }
        resync.at = new Date().toISOString();
      } catch (e) {
        resync.error = e.message || String(e);
      } finally {
        resync.running = false;
      }
    })();
    return resync;
  }

  async function status() {
    let folderName = '';
    let folderOk = true;
    try {
      const folder = await adapter.ensureLibrary();
      folderName = folder.name || '';
    } catch {
      folderOk = false;
    }
    if (cache) lastSyncAt = lastSyncAt || new Date().toISOString();
    return {
      configured: adapter.isConfigured(),
      hasRefreshToken: adapter.hasRefreshToken(),
      connected: folderOk && adapter.isConfigured() && adapter.hasRefreshToken(),
      folderName,
      games: cache ? cache.games.length : null,
      lastSyncAt,
      lastError,
      resync: { ...resync },
    };
  }

  function listRaw() {
    return cache ? cache.games.slice() : [];
  }

  async function listGames() {
    const man = structuredClone(await requireManifest());
    return man.games.slice();
  }

  async function listFrontend() {
    const man = structuredClone(await requireManifest());
    return man.games.map(gameToFrontend);
  }

  /* ---------- juegos legacy (catálogo estático del launcher) ----------
   * Se administran desde el admin junto a los de Drive, pero sus archivos
   * NUNCA se tocan: "quitar" sólo oculta la entrada del manifiesto. */
  function isLegacyId(id) {
    return legacyList.some((g) => g.id === id);
  }

  function legacyStatic(id) {
    return legacyList.find((g) => g.id === id) || null;
  }

  function readLegacy(man) {
    const l = man && man.legacy && typeof man.legacy === 'object' ? man.legacy : {};
    return {
      hidden: Array.isArray(l.hidden) ? l.hidden.filter((x) => typeof x === 'string') : [],
      overrides: l.overrides && typeof l.overrides === 'object' && !Array.isArray(l.overrides) ? l.overrides : {},
      resetAll: l.resetAll === true,
    };
  }

  function applyLegacyOverride(staticGame, ov) {
    if (!ov || typeof ov !== 'object') return { ...staticGame };
    const out = { ...staticGame };
    for (const k of ['title', 'genre', 'year', 'players', 'desc']) {
      if (ov[k] !== undefined) out[k] = ov[k];
    }
    if (ov.coreRom !== undefined && out.emulator) out.emulator = { ...out.emulator, coreRom: ov.coreRom };
    return out;
  }

  function legacyEntry(staticGame, st) {
    const merged = applyLegacyOverride(staticGame, st.overrides[staticGame.id]);
    const romName = merged.emulator && merged.emulator.rom;
    let size = 0;
    if (romName) {
      try {
        const s = fs.statSync(path.join(romsDir, romName));
        if (s.isFile()) size = s.size;
      } catch { /* el ROM legacy no está en este entorno */ }
    }
    return {
      id: merged.id,
      title: merged.title,
      system: merged.cat === 'arcade' ? 'arcade' : '',
      cat: merged.cat,
      genre: merged.genre || '',
      year: merged.year || null,
      players: merged.players || '',
      desc: merged.desc || '',
      source: 'legacy',
      hidden: st.hidden.includes(merged.id),
      coverPath: merged.cover || '',
      files: romName ? { rom: { name: romName, size } } : {},
      emulator: merged.emulator || null,
    };
  }

  async function getLegacyState() {
    try {
      return readLegacy(await requireManifest());
    } catch {
      return { hidden: [], overrides: {} };
    }
  }

  /* Lista unificada del admin: lo mismo que ve el launcher (los estáticos
   * primero, los de Drive al final y Drive pisa un id estático), con la
   * fuente marcada y las entradas ocultas visibles para poder restaurarlas. */
  async function listAdminGames() {
    const man = await requireManifest();
    const st = readLegacy(man);
    const drive = man.games.map((g) => ({ ...structuredClone(g), source: 'drive' }));
    const driveIds = new Set(drive.map((g) => g.id));
    const out = [];
    if (!st.resetAll) {
      for (const sg of legacyList) {
        if (driveIds.has(sg.id)) continue; // un juego de Drive pisa al estático
        out.push(legacyEntry(sg, st));
      }
    }
    return out.concat(drive);
  }

  async function updateLegacy(id, rawPatch) {
    const staticGame = legacyStatic(id);
    if (!staticGame) throw httpError(404, 'Juego no encontrado');
    const patch = { ...(rawPatch || {}) };
    delete patch.id;
    if ('system' in patch) throw httpError(400, 'El sistema de un juego legacy no se puede cambiar');
    const v = validateGameInput(patch, { partial: true });
    if (!v.ok) throw httpError(400, 'Revisá los datos', v.errors);
    const p = v.value;
    if (p.coreRom !== undefined && !staticGame.emulator) throw httpError(400, 'Este juego no tiene core que configurar');

    return withLock(async () => {
      const man = structuredClone(await requireManifest());
      const st = readLegacy(man);
      const ov = { ...(st.overrides[id] || {}) };
      for (const k of ['title', 'genre', 'year', 'players', 'desc', 'coreRom']) {
        if (p[k] !== undefined) ov[k] = p[k];
      }
      st.overrides[id] = ov;
      man.legacy = st;
      await persist(man);
      return legacyEntry(staticGame, st);
    });
  }

  // Borra las fichas visibles, pero conserva en Drive los ROMs y las imágenes como respaldo.
  async function clearCatalogForFreshStart() {
    return withLock(async () => {
      const man = structuredClone(await requireManifest());
      const removedDriveEntries = man.games.length;
      const legacyIds = legacyList.map((g) => g.id);
      man.games = [];
      man.legacy = {
        hidden: [...new Set([...readLegacy(man).hidden, ...legacyIds])],
        overrides: {},
        resetAll: true,
      };
      man.updatedAt = new Date().toISOString();
      await persist(man);
      return { removedDriveEntries, hiddenLegacyEntries: legacyIds.length, filesPreserved: true };
    });
  }

  async function hideLegacy(id) {
    if (!isLegacyId(id)) throw httpError(404, 'Juego no encontrado');
    return withLock(async () => {
      const man = structuredClone(await requireManifest());
      const st = readLegacy(man);
      if (!st.hidden.includes(id)) st.hidden.push(id);
      man.legacy = st;
      await persist(man); // sólo la entrada: los archivos ROM no se tocan
      return { id, source: 'legacy', hidden: true, warnings: [] };
    });
  }

  async function restoreLegacy(id) {
    if (!isLegacyId(id)) throw httpError(404, 'Juego no encontrado');
    return withLock(async () => {
      const man = structuredClone(await requireManifest());
      const st = readLegacy(man);
      st.hidden = st.hidden.filter((x) => x !== id);
      man.legacy = st;
      await persist(man);
      return legacyEntry(legacyStatic(id), st);
    });
  }

  function invalidate() {
    cache = null;
  }

  return {
    adapter,
    loadSafe,
    requireManifest,
    listGames,
    listFrontend,
    listRaw,
    listAdminGames,
    clearCatalogForFreshStart,
    isLegacyId,
    getLegacyState,
    updateLegacy,
    hideLegacy,
    restoreLegacy,
    createGame,
    updateGame,
      deleteGame,
      setRom,
      setAssets,
      ensureAsset,
      ensureRom,
      resyncStart,
    status,
    invalidate,
    assetPath,
    magicOk,
    _tmpBase: os.tmpdir(),
    _sleep: sleep,
  };
}

module.exports = { createCatalog, magicOk, httpError };
