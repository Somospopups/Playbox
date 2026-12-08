/**
 * NEXO — servidor de la consola
 * - Sirve la consola (launcher) y la página del mando (celular)
 * - Crea salas con código + QR para emparejar mandos por WebSocket
 * - Entra la telemetría de mandos (input) de los celulares hacia la consola
 */
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const busboy = require('busboy');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { createCatalog } = require('./lib/catalog');
const { listSystems } = require('./lib/systems');
const { LIMITS } = require('./lib/manifest');

const PORT = process.env.PORT || 3000;
const PB_BUILD = 'v039'; // coincide con PB_VERSION (app.js) y pb-build (index.html)
const ROOM_TTL_MS = 1000 * 60 * 60 * 6;      // sala viva hasta 6 h sin consola
const MAX_CONTROLLERS = 8;                    // mandos por sala
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // sin 0/O ni 1/I/L
const CODE_LEN = 5;

const app = express();
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

app.use(express.json());

/* ---------------- contraseña de acceso (uso personal) ---------------- */
const AUTH_PASSWORD = process.env.AUTH_PASSWORD || 'playbox';
const AUTH_COOKIE = 'pb_auth';
const AUTH_DAYS = 30;

function authSecret() {
  return crypto.createHmac('sha256', AUTH_PASSWORD).update('nexo-auth-v1').digest();
}
function authSign(val) {
  return crypto.createHmac('sha256', authSecret()).update(val).digest('base64url');
}
function authMakeCookie() {
  const exp = String(Date.now() + AUTH_DAYS * 86400000);
  return exp + '.' + authSign(exp);
}
function authCookieOk(raw) {
  if (!raw) return false;
  const i = raw.lastIndexOf('.');
  if (i < 1) return false;
  const exp = raw.slice(0, i);
  const sig = raw.slice(i + 1);
  try {
    const want = authSign(exp);
    if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(want))) return false;
  } catch { return false; }
  return Number(exp) > Date.now();
}
function authGetCookie(req) {
  const h = req.headers.cookie;
  if (!h) return null;
  for (const part of h.split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === AUTH_COOKIE) return v.join('=');
  }
  return null;
}
function authPasswordOk(input) {
  const a = crypto.createHash('sha256').update(String(input || '')).digest();
  const b = crypto.createHash('sha256').update(AUTH_PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}
function authSetCookie(res) {
  res.cookie(AUTH_COOKIE, authMakeCookie(), {
    httpOnly: true,
    sameSite: 'Lax',
    secure: Boolean(reqIsTls(res.req)),
    path: '/',
    maxAge: AUTH_DAYS * 86400000,
  });
}
function reqIsTls(req) {
  return req.secure || req.headers['x-forwarded-proto'] === 'https';
}

app.get('/login', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'login.html'));
});
app.post('/api/login', (req, res) => {
  const delay = () => setTimeout(() => res.status(401).json({ error: 'Contraseña incorrecta' }), 400);
  if (!authPasswordOk(req.body && req.body.password)) return delay();
  authSetCookie(res);
  res.json({ ok: true });
});
app.get('/api/logout', (req, res) => {
  res.clearCookie(AUTH_COOKIE, { path: '/' });
  res.redirect('/login');
});

/* Portal: todo lo demás exige la cookie de sesión */
// /auth/google/callback queda público en el portal porque llega desde Google;
// la ruta misma exige la sesión admin y valida el state (ver abajo).
const AUTH_PUBLIC = new Set(['/login', '/api/login', '/api/logout', '/api/health', '/auth/google/callback']);
app.use((req, res, next) => {
  if (AUTH_PUBLIC.has(req.path)) return next();
  if (authCookieOk(authGetCookie(req))) return next();
  const accept = String(req.headers.accept || '');
  const wantsHtml = accept.includes('text/html');
  if (!wantsHtml) return res.status(401).json({ error: 'No autenticado' });
  res.redirect('/login?next=' + encodeURIComponent(req.originalUrl));
});

app.use(express.static(path.join(__dirname, 'public')));

/** @type {Map<string, Room>} */
const rooms = new Map();

function makeCode() {
  let code;
  do {
    code = Array.from(crypto.randomBytes(CODE_LEN), (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join('');
  } while (rooms.has(code));
  return code;
}

function validCode(code) {
  return typeof code === 'string' && new RegExp(`^[${CODE_ALPHABET}]{${CODE_LEN}}$`).test(code);
}

function getRoom(code) {
  const room = rooms.get(code);
  if (!room) return null;
  room.lastSeen = Date.now();
  return room;
}

function send(ws, msg) {
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
}

function roomControllers(room) {
  return [...room.controllers.values()].map((c) => ({ id: c.id, name: c.name }));
}

/* ---------------- HTTP ---------------- */

/* ---------- ROMs y emulador (uso personal) ---------- */
const ROMS_DIR = process.env.PB_ROMS_DIR || path.join(__dirname, 'roms');
// Copia parcheada y commiteada (public/vendor): el delete de EJS_Runtime del
// original sin try/catch rompía la segunda partida (var global = non-configurable).
const RETROKIT_DIST = path.join(__dirname, 'public', 'vendor', 'retrokit');

/* ---------- Catálogo dinámico (Google Drive, con fallback) ----------
 * PB_DRIVE_MOCK=1        → adaptador en memoria (tests, cero red).
 * PB_CATALOG_SOURCE      → 'combined' (default: los juegos de Drive se
 *                          combinan con los estáticos; los legacy nunca
 *                          desaparecen) | 'legacy' (sólo catálogo estático +
 *                          sync scraping) | 'drive' → alias de combined.
 * PB_DISABLE_DRIVE_SYNC  → apaga el sync scraping viejo (tests / migración). */
const driveAdapter = process.env.PB_DRIVE_MOCK === '1'
  ? require('./lib/drive-mock')
  : require('./lib/drive');
const DATA_DIR = process.env.PB_DATA_DIR || path.join(__dirname, 'data');
// El catálogo estático del launcher (public/js/games.js) se administra desde
// /admin junto a los de Drive; "quitar" un legacy sólo oculta su entrada.
const { STATIC_GAMES } = require('./public/js/games');
const catalog = createCatalog(driveAdapter, { cacheDir: DATA_DIR, romsDir: ROMS_DIR, legacyGames: STATIC_GAMES });
const CATALOG_SOURCE = String(process.env.PB_CATALOG_SOURCE || '').toLowerCase() === 'legacy' ? 'legacy' : 'combined';
const DRIVE_SYNC_DISABLED = !!process.env.PB_DISABLE_DRIVE_SYNC;

// Juegos emulados que este servidor puede servir (el detalle vive en public/js/games.js)
const EMU_GAMES = [
  { id: 'ssriders', rom: 'ssriders.zip', cores: ['fbneo', 'mame2003_plus'] },
  { id: 'captain', rom: 'captcom.zip', cores: ['fbneo', 'mame2003_plus'] },
  { id: 'cadillacs', rom: 'cadillacs.zip', cores: ['fbneo', 'mame2003_plus'] },
  { id: 'mslug3', rom: 'mslug3.zip', cores: ['fbneo', 'mame2003_plus'] },
  { id: 'simpsons', rom: 'simpsons.zip', cores: ['fbneo', 'mame2003_plus'] },
];

/* El disco de Render Free es efímero: cada deploy borra los ROMs cacheados
 * desde Drive (las portadas ya se restauran solas vía /library). Si falta uno,
 * lo volvemos a bajar bajo demanda desde el manifiesto antes de responder. */
app.get('/roms/:name', async (req, res, next) => {
  const name = String(req.params.name);
  if (!name || path.basename(name) !== name) return next();
  const dest = path.join(ROMS_DIR, name);
  let falta = false;
  try { falta = fs.statSync(dest).size === 0; } catch { falta = true; }
  if (!falta) return next();
  try {
    const p = await catalog.ensureRom(name);
    if (p) return res.sendFile(p);
  } catch { /* sin Drive disponible: 404 normal */ }
  next();
});
app.use('/roms', express.static(ROMS_DIR, { dotfiles: 'ignore' }));
app.use('/vendor/retrokit', express.static(RETROKIT_DIST));

// Estado de los ROMs: la consola pregunta qué está listo para jugar.
// En fuente combinada responden los estáticos Y los de Drive (Drive pisa
// si comparten id): los ROMs legacy siguen funcionando sin migración.
app.get('/api/games', async (req, res) => {
  // los legacy que el admin quitó no aparecen (sus archivos siguen en pie)
  const hidden = new Set((await catalog.getLegacyState()).hidden);
  const statics = EMU_GAMES.filter((g) => !hidden.has(g.id)).map((g) => {
    let ready = false;
    let size = 0;
    try {
      const st = fs.statSync(path.join(ROMS_DIR, g.rom));
      ready = st.isFile() && st.size > 1024;
      size = st.size;
    } catch { /* no está todavía */ }
    return { id: g.id, rom: g.rom, cores: g.cores, ready, size };
  });
  if (CATALOG_SOURCE === 'legacy') return res.json({ games: statics });
  try {
    const man = await catalog.requireManifest();
    const byId = new Map(statics.map((g) => [g.id, g]));
    for (const g of man.games) {
      let ready = false;
      let size = 0;
      try {
        const st = fs.statSync(path.join(ROMS_DIR, g.files.rom.name));
        ready = st.isFile() && st.size > 1024;
        size = st.size;
      } catch { /* falta bajarlo al servidor */ }
      byId.set(g.id, {
        id: g.id,
        rom: g.files.rom.name,
        cores: [g.emulator.core, g.emulator.altCore].filter(Boolean),
        ready,
        size,
      });
    }
    return res.json({ games: [...byId.values()] });
  } catch {
    return res.json({ games: statics }); // Drive caído: los legacy siguen respondiendo
  }
});

/* Subir un ROM a la nube (uso personal, con PIN) — ver DEPLOY.md */
const ROM_PIN = process.env.ROM_PIN || 'nexo2026';
app.get('/subir', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'subir.html'));
});
app.post('/api/rom-upload', express.raw({ type: () => true, limit: '40mb' }), (req, res) => {
  const pin = String(req.headers['x-rom-pin'] || '');
  if (pin !== ROM_PIN) return res.status(401).json({ error: 'PIN incorrecto' });
  const rawName = String(req.query.name || '');
  const name = path.basename(rawName);
  if (name !== rawName || !/^[A-Za-z0-9][A-Za-z0-9._-]*\.(zip|7z)$/i.test(name)) {
    return res.status(400).json({ error: 'Nombre inválido (usá .zip o .7z)' });
  }
  if (!req.body || req.body.length < 1024) {
    return res.status(400).json({ error: 'Archivo vacío o demasiado chico' });
  }
  try {
    fs.writeFileSync(path.join(ROMS_DIR, name), req.body);
    res.json({ ok: true, name, size: req.body.length });
  } catch (e) {
    res.status(500).json({ error: 'No se pudo guardar el archivo' });
  }
});

// Crear sala (la consola la pide al cargar)
app.post('/api/room', (req, res) => {
  const code = makeCode();
  const room = {
    code,
    console: null,
    controllers: new Map(),
    createdAt: Date.now(),
    lastSeen: Date.now(),
    gc: null,
  };
  rooms.set(code, room);
  res.json({ room: code });
});

// QR en SVG para cualquier URL (la consola arma la URL con su propio origin)
app.get('/api/qr', async (req, res) => {
  const data = String(req.query.data || '');
  if (!/^https?:\/\//i.test(data) || data.length > 600) {
    return res.status(400).json({ error: 'data inválida' });
  }
  try {
    const svg = await QRCode.toString(data, {
      type: 'svg',
      margin: 1,
      width: 512,
      errorCorrectionLevel: 'M',
      color: { dark: '#10121c', light: '#ffffff' },
    });
    res.type('image/svg+xml').send(svg);
  } catch (err) {
    res.status(500).json({ error: 'no se pudo generar el QR' });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ ok: true, rooms: rooms.size, v: PB_BUILD });
});

/* ================= OAuth de Google (admin, scope drive.file) ================= */
const oauthStates = new Map();
const OAUTH_STATE_MS = 10 * 60 * 1000;

function htmlEsc(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}
function cookieHash(raw) {
  return crypto.createHash('sha256').update(String(raw || '')).digest('hex');
}
function localOkReq(req) {
  return reqIsTls(req) || /^(localhost|127\.0\.0\.1|\[?::1\]?)$/.test(String(req.hostname || ''));
}
function newOAuthState(req) {
  const st = crypto.randomBytes(16).toString('base64url');
  oauthStates.set(st, { exp: Date.now() + OAUTH_STATE_MS, cookie: cookieHash(authGetCookie(req)) });
  const now = Date.now();
  for (const [k, v] of oauthStates) if (v.exp < now) oauthStates.delete(k);
  return st;
}
function consumeOAuthState(req, st) {
  const key = String(st || '');
  const rec = oauthStates.get(key);
  if (!rec) return false;
  oauthStates.delete(key);
  if (rec.exp < Date.now()) return false;
  const cur = Buffer.from(cookieHash(authGetCookie(req)));
  const got = Buffer.from(rec.cookie);
  return cur.length === got.length && crypto.timingSafeEqual(cur, got);
}
function renderOAuthPage(res, { title, lines = [], token = '', status = 200 }) {
  res.status(status);
  res.set('Cache-Control', 'no-store');
  const items = lines.map((l) => '<li>' + htmlEsc(l) + '</li>').join('');
  const tokenBlock = token
    ? '<p><b>Refresh token (se muestra una sola vez):</b></p>' +
      '<input id="tok" readonly value="' + htmlEsc(token) + '" style="width:100%;font-family:monospace;padding:8px;box-sizing:border-box">' +
      '<p>Copialo ahora a <b>Render → Environment → GOOGLE_REFRESH_TOKEN</b>. ' +
      'No lo compartas: el servidor no lo guarda en disco y esta página no se vuelve a mostrar.</p>' +
      '<button onclick="navigator.clipboard.writeText(document.getElementById(\'tok\').value).then(()=>this.textContent=\'Copiado \u2713\')">Copiar token</button>'
    : '';
  res.type('html').send(
    '<!doctype html><html lang="es"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Playbox · ' + htmlEsc(title) + '</title>' +
    '<style>body{background:#0b0f14;color:#d7ffe2;font-family:system-ui,sans-serif;max-width:560px;margin:40px auto;padding:0 20px;line-height:1.5}' +
    'h1{color:#72ff8c;font-size:20px}li{margin:6px 0}button{background:#10b981;color:#04120a;border:0;border-radius:8px;padding:10px 16px;font-weight:700;cursor:pointer}' +
    'a{color:#72ff8c}</style></head><body><h1>' + htmlEsc(title) + '</h1>' +
    '<ul>' + items + '</ul>' + tokenBlock +
    '<p><a href="/admin">Volver al admin</a></p></body></html>'
  );
}

app.get('/auth/google', (req, res) => {
  if (!driveAdapter.isConfigured()) {
    return res.status(400).json({ error: 'OAuth sin configurar: faltan GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET / GOOGLE_REDIRECT_URI' });
  }
  if (!localOkReq(req)) return res.status(400).json({ error: 'Conexión insegura: usá HTTPS (o localhost)' });
  res.redirect(driveAdapter.authUrl(newOAuthState(req)));
});

app.get('/auth/google/callback', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!authCookieOk(authGetCookie(req))) {
    return renderOAuthPage(res, {
      title: 'Falta la sesión',
      status: 401,
      lines: ['Este enlace solo funciona con la sesión del admin abierta.', 'Entrá a Playbox y abrí "Conectar Google" desde el admin.'],
    });
  }
  if (!localOkReq(req)) {
    return renderOAuthPage(res, { title: 'Conexión insegura', status: 400, lines: ['Usá HTTPS (o localhost) para conectar Google.'] });
  }
  if (req.query.error) {
    const denied = String(req.query.error) === 'access_denied';
    return renderOAuthPage(res, {
      title: denied ? 'Conexión cancelada' : 'Error de Google',
      status: denied ? 200 : 400,
      lines: [denied ? 'Cancelaste el permiso en Google. Nada cambió.' : 'Google devolvió: ' + String(req.query.error).slice(0, 120)],
    });
  }
  if (!consumeOAuthState(req, req.query.state)) {
    return renderOAuthPage(res, {
      title: 'Enlace inválido',
      status: 400,
      lines: ['El state no coincide con esta sesión (enlace viejo o manipulado). Volvé a intentar desde el admin.'],
    });
  }
  const code = String(req.query.code || '');
  if (!code) {
    return renderOAuthPage(res, { title: 'Falta el código', status: 400, lines: ['Google no devolvió el código de autorización.'] });
  }
  try {
    const tok = await driveAdapter.exchangeCode(code);
    let folderLine = '';
    try {
      const f = await driveAdapter.ensureLibrary();
      folderLine = 'Carpeta de la biblioteca lista: "' + f.name + '".';
    } catch (e) {
      folderLine = 'Atención: no se pudo crear la carpeta de la biblioteca (' + (e.message || e) + ').';
    }
    if (tok.refreshToken) {
      renderOAuthPage(res, {
        title: 'Google conectado ✓',
        lines: [folderLine, 'El servidor ya puede usar Drive con alcance drive.file (solo archivos de Playbox).'],
        token: tok.refreshToken,
      });
    } else {
      renderOAuthPage(res, {
        title: 'Google conectado ✓',
        lines: [folderLine, 'Google no devolvió un refresh token nuevo; si ya tenés GOOGLE_REFRESH_TOKEN en Render, queda todo listo.'],
      });
    }
  } catch (e) {
    renderOAuthPage(res, { title: 'No se pudo conectar', lines: [e.message || String(e)] });
  }
});

/* ================= API del admin (sesión exigida por el portal) ================= */
function sendErr(res, e) {
  const status = e && e.status ? e.status : 500;
  res.status(status).json({ error: (e && e.message) || 'Error interno', errors: (e && e.errors) || undefined });
}

function receiveUpload(req, { maxFileBytes, maxFiles }) {
  return new Promise((resolve, reject) => {
    let bb;
    try {
      bb = busboy({ headers: req.headers, limits: { fileSize: maxFileBytes, files: maxFiles, fields: 30, fieldSize: 8192 } });
    } catch (e) {
      reject({ status: 400, message: 'subida inválida: ' + e.message });
      return;
    }
    const fields = {};
    const files = [];
    let pending = 0;
    let parsingDone = false;
    let failed = '';
    let settled = false;

    function cleanup() {
      for (const f of files) {
        if (f && f.tmp) { try { fs.unlinkSync(f.tmp); } catch { /* ya fue */ } }
      }
      files.length = 0;
    }
    function finish(err) {
      if (settled) return;
      settled = true;
      if (err) { cleanup(); reject(err); }
      else resolve({ fields, files, cleanup });
    }
    function maybe() {
      if (parsingDone && pending === 0) finish(failed ? { status: 400, message: failed } : null);
    }

    bb.on('field', (name, value) => { fields[String(name)] = String(value).slice(0, 8000); });
    bb.on('filesLimit', () => { failed = failed || 'demasiados archivos en la subida'; });
    bb.on('fieldsLimit', () => { failed = failed || 'demasiados campos en la subida'; });
    bb.on('file', (name, stream, info) => {
      pending++;
      const field = String(name);
      const tmp = path.join(os.tmpdir(), 'pb-up-' + crypto.randomBytes(6).toString('hex') + '.tmp');
      const out = fs.createWriteStream(tmp);
      let size = 0;
      let tooBig = false;
      stream.on('data', (c) => { size += c.length; });
      stream.on('limit', () => { tooBig = true; });
      stream.on('error', () => { failed = failed || 'error al recibir un archivo'; });
      out.on('error', () => { failed = failed || 'no se pudo escribir el archivo temporal'; });
      out.on('close', () => {
        pending--;
        if (tooBig) {
          try { fs.unlinkSync(tmp); } catch { /* ya fue */ }
          failed = failed || ('el archivo "' + (info.filename || field) + '" supera ' + Math.round(maxFileBytes / (1024 * 1024)) + ' MB');
        } else if (failed) {
          try { fs.unlinkSync(tmp); } catch { /* ya fue */ }
        } else {
          files.push({ field, filename: String(info.filename || ''), mime: String(info.mimeType || ''), tmp, size });
        }
        maybe();
      });
      stream.pipe(out);
    });
    bb.on('error', (e) => finish({ status: 400, message: 'subida inválida: ' + e.message }));
    bb.on('close', () => { parsingDone = true; maybe(); });
    req.on('aborted', () => finish({ status: 400, message: 'subida cancelada' }));
    req.pipe(bb);
  });
}

function pickUploadFiles(files) {
  const byField = { shots: [] };
  for (const f of files) {
    if (f.field === 'rom') byField.rom = f;
    else if (f.field === 'cover') byField.cover = f;
    else if (/^shot[1-4]$/.test(f.field)) byField.shots.push(f);
  }
  byField.shots.sort((a, b) => a.field.localeCompare(b.field));
  return byField;
}

app.get('/api/admin/systems', (req, res) => {
  res.json({ systems: listSystems() });
});

app.get('/api/admin/drive/status', async (req, res) => {
  try { res.json(await catalog.status()); } catch (e) { sendErr(res, e); }
});

app.get('/api/admin/games', async (req, res) => {
  try { res.json({ games: await catalog.listAdminGames() }); } catch (e) { sendErr(res, e); }
});

app.post('/api/admin/catalog/empty', async (req, res) => {
  try { res.json(await catalog.clearCatalogForFreshStart()); } catch (e) { sendErr(res, e); }
});

app.post('/api/admin/games', async (req, res) => {
  let up;
  try {
    up = await receiveUpload(req, { maxFileBytes: LIMITS.romBytes, maxFiles: 6 });
  } catch (e) { return sendErr(res, e); }
  try {
    const by = pickUploadFiles(up.files);
    if (!by.rom) return res.status(400).json({ error: 'Falta el ROM' });
    const game = await catalog.createGame(up.fields, { rom: by.rom, cover: by.cover || null, shots: by.shots });
    res.status(201).json({ game });
  } catch (e) {
    sendErr(res, e);
  } finally {
    up.cleanup();
  }
});

app.patch('/api/admin/games/:id', async (req, res) => {
  try {
    let game;
    try {
      game = await catalog.updateGame(req.params.id, req.body || {});
    } catch (e) {
      // no está en Drive: si es un legacy del launcher, se edita su entrada
      if (e.status !== 404 || !catalog.isLegacyId(req.params.id)) throw e;
      game = await catalog.updateLegacy(req.params.id, req.body || {});
    }
    res.json({ game });
  } catch (e) { sendErr(res, e); }
});

app.delete('/api/admin/games/:id', async (req, res) => {
  try {
    let r;
    try {
      r = await catalog.deleteGame(req.params.id);
    } catch (e) {
      // un legacy se quita del catálogo sin tocar sus archivos ROM
      if (e.status !== 404 || !catalog.isLegacyId(req.params.id)) throw e;
      r = await catalog.hideLegacy(req.params.id);
    }
    res.json(r);
  } catch (e) { sendErr(res, e); }
});

app.post('/api/admin/games/:id/restore', async (req, res) => {
  try { res.json({ game: await catalog.restoreLegacy(req.params.id) }); } catch (e) { sendErr(res, e); }
});

app.post('/api/admin/games/:id/rom', async (req, res) => {
  let up;
  try {
    up = await receiveUpload(req, { maxFileBytes: LIMITS.romBytes, maxFiles: 1 });
  } catch (e) { return sendErr(res, e); }
  try {
    const by = pickUploadFiles(up.files);
    if (!by.rom) return res.status(400).json({ error: 'Falta el ROM' });
    const r = await catalog.setRom(req.params.id, { rom: by.rom });
    res.json({ game: r.game, warnings: r.warnings });
  } catch (e) {
    sendErr(res, e);
  } finally {
    up.cleanup();
  }
});

app.post('/api/admin/games/:id/assets', async (req, res) => {
  let up;
  try {
    up = await receiveUpload(req, { maxFileBytes: LIMITS.imageBytes, maxFiles: 5 });
  } catch (e) { return sendErr(res, e); }
  try {
    const by = pickUploadFiles(up.files);
    if (!by.cover && by.shots.length === 0) {
      return res.status(400).json({ error: 'Falta la portada o alguna captura' });
    }
    const r = await catalog.setAssets(req.params.id, { cover: by.cover || null, shots: by.shots });
    res.json({ game: r.game, warnings: r.warnings });
  } catch (e) {
    sendErr(res, e);
  } finally {
    up.cleanup();
  }
});

app.post('/api/admin/resync', async (req, res) => {
  try { res.json({ resync: await catalog.resyncStart() }); } catch (e) { sendErr(res, e); }
});

app.get('/api/admin/resync', async (req, res) => {
  try {
    const s = await catalog.status();
    res.json({ resync: s.resync });
  } catch (e) { sendErr(res, e); }
});

/* ================= Catálogo para el launcher ================= */
// /admin como archivo explícito: sin esto el fallback SPA devuelve index.html
app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.get('/api/catalog', async (req, res) => {
  // legacyHidden/legacyOverrides: lo que el admin cambió sobre los estáticos
  const st = await catalog.getLegacyState();
  if (CATALOG_SOURCE === 'legacy') {
    return res.json({ source: 'legacy', legacyHidden: st.hidden, legacyOverrides: st.overrides });
  }
  try {
    const games = await catalog.listFrontend();
    // el frontend combina estos juegos con los estáticos (combineCatalog)
    res.json({ source: 'combined', games, legacyHidden: st.hidden, legacyOverrides: st.overrides });
  } catch (e) {
    // sin Drive ni copia local: el frontend conserva su catálogo estático
    res.json({ source: 'combined', unavailable: true, error: e.message || String(e) });
  }
});

/* Assets del catálogo: caché local + descarga bajo demanda desde Drive */
app.get('/library/:id/:file', async (req, res) => {
  const id = String(req.params.id);
  const file = String(req.params.file);
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(id) || !/^(portada|shot[1-4])\.(jpg|jpeg|png|webp)$/.test(file)) {
    return res.status(404).json({ error: 'no existe' });
  }
  try {
    const p = await catalog.ensureAsset(id, file);
    if (!p) return res.status(404).json({ error: 'no existe' });
    res.sendFile(p);
  } catch {
    res.status(404).json({ error: 'no existe' });
  }
});

/* ============================================================ */

// SPA fallback: sólo rutas "de página" (sin extensión). Los archivos que no
// existen (p.ej. /roms/ssriders.zip) tienen que caer en 404 de verdad — si no,
// el launcher devuelve el HTML y el emulador recibe basura en vez de un 404.
app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
  if (req.path !== '/' && req.path.includes('.')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

/* ---------------- WebSocket ---------------- */

wss.on('connection', (ws, req) => {
  // misma sesión que el HTTP: sin cookie válida no hay sala
  if (!authCookieOk(authGetCookie({ headers: req.headers }))) {
    ws.close(4401, 'no autenticado');
    return;
  }
  ws.isAlive = true;
  ws.role = null;
  ws.roomCode = null;
  ws.ctrlId = null;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }
    if (!msg || typeof msg.t !== 'string') return;

    if (msg.t === 'hello') {
      handleHello(ws, msg);
    } else if (msg.t === 'input') {
      handleInput(ws, msg);
    } else if (msg.t === 'kick') {
      handleKick(ws, msg);
    } else if (msg.t === 'to-controller') {
      // la consola le escribe a un mando concreto (p.ej. "sos el jugador 2")
      if (ws.role !== 'console' || !ws.roomCode) return;
      const room = getRoom(ws.roomCode);
      if (!room || !msg.msg || typeof msg.msg !== 'object') return;
      const target = room.controllers.get(String(msg.id || ''));
      if (target) send(target.ws, msg.msg);
    } else if (msg.t === 'to-controllers') {
      if (ws.role !== 'console' || !ws.roomCode) return;
      const room = getRoom(ws.roomCode);
      if (!room || !msg.msg || typeof msg.msg !== 'object') return;
      for (const c of room.controllers.values()) send(c.ws, msg.msg);
    } else if (msg.t === 'ping') {
      send(ws, { t: 'pong', ts: typeof msg.ts === 'number' ? msg.ts : Date.now() });
    } else if (msg.t === 'bye') {
      leave(ws);
    }
  });

  ws.on('close', () => leave(ws));
  ws.on('error', () => {});
});

function handleHello(ws, msg) {
  const code = String(msg.room || '').toUpperCase();
  if (!validCode(code)) return send(ws, { t: 'error', code: 'bad-code' });
  const room = getRoom(code);
  if (!room) return send(ws, { t: 'error', code: 'no-room' });

  // Re-saludo: limpiar instancia anterior del mismo rol
  leave(ws);

  if (msg.role === 'console') {
    if (room.console && room.console !== ws) {
      send(room.console, { t: 'replaced' });
      if (room.console.readyState === room.console.OPEN) room.console.close();
    }
    if (room.gc) { clearTimeout(room.gc); room.gc = null; }
    room.console = ws;
    ws.role = 'console';
    ws.roomCode = code;
    send(ws, { t: 'joined', role: 'console', room: code, controllers: roomControllers(room) });
    return;
  }

  if (msg.role === 'controller') {
    if (!room.console) return send(ws, { t: 'error', code: 'no-console' });
    if (room.controllers.size >= MAX_CONTROLLERS) return send(ws, { t: 'error', code: 'full' });

    // Un mismo socket no puede entrar dos veces
    if (ws.role === 'controller') leave(ws);

    const id = crypto.randomBytes(4).toString('hex');
    let name = String(msg.name || '').slice(0, 40).trim();
    if (!name) name = 'Mando ' + (room.controllers.size + 1);

    ws.role = 'controller';
    ws.roomCode = code;
    ws.ctrlId = id;
    room.controllers.set(id, { ws, id, name, joinedAt: Date.now() });

    send(ws, { t: 'joined', role: 'controller', room: code, id, controllers: roomControllers(room) });
    send(room.console, { t: 'controller-joined', id, name, controllers: roomControllers(room) });
  }
}

function handleInput(ws, msg) {
  if (ws.role !== 'controller' || !ws.roomCode) return;
  const room = getRoom(ws.roomCode);
  if (!room || !room.console) return;
  const btn = String(msg.btn || '').slice(0, 16);
  const phase = msg.phase === 'up' ? 'up' : 'down';
  if (!btn) return;
  send(room.console, { t: 'input', btn, phase, from: ws.ctrlId, name: '' });
}

function handleKick(ws, msg) {
  if (ws.role !== 'console' || !ws.roomCode) return;
  const room = getRoom(ws.roomCode);
  if (!room) return;
  const target = room.controllers.get(String(msg.id || ''));
  if (!target) return;
  send(target.ws, { t: 'kicked' });
  target.ws.close();
}

function leave(ws) {
  const code = ws.roomCode;
  const role = ws.role;
  const ctrlId = ws.ctrlId;
  if (!code) return;
  const room = rooms.get(code);
  ws.role = null; ws.roomCode = null; ws.ctrlId = null;
  if (!room) return;

  if (role === 'console') {
    // Solo liberar la sala si esta consola sigue siendo la dueña
    if (room.console !== ws) return;
    room.console = null;
    // Cerrar la sala si la consola se fue
    room.gc = setTimeout(() => {
      const r = rooms.get(code);
      if (r && !r.console) {
        for (const c of r.controllers.values()) send(c.ws, { t: 'room-closed' });
        r.controllers.clear();
        rooms.delete(code);
      }
    }, 30000);
    // Los mandos esperan: si la consola vuelve en 30 s, la sala sigue viva
    return;
  }

  if (role === 'controller' && ctrlId) {
    const ctrl = room.controllers.get(ctrlId);
    if (ctrl && ctrl.ws === ws) {
      room.controllers.delete(ctrlId);
      send(room.console, { t: 'controller-left', id: ctrlId, controllers: roomControllers(room) });
    }
  }
}

// latidos: purgar sockets muertos
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30000);
heartbeat.unref();
wss.on('close', () => clearInterval(heartbeat));

// GC de salas huérfanas (creadas sin consola)
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (!room.console && now - room.lastSeen > ROOM_TTL_MS) rooms.delete(code);
  }
}, 60000).unref();

/* ---------- Sync de ROMs desde la carpeta de Drive del dueño ----------
 * El dueño sube zips a su carpeta compartida; el servidor los baja solo al
 * arrancar y cada 2 min, y los escribe directo en ROMS_DIR (sin pasar por
 * /api/rom-upload: así no pesa el límite de 40 MB — mslug3 = 80 MB).
 * Fuente permanente: la carpeta que el dueño compartió con la IA. */
const DRIVE_FOLDER_ID = '16DwFj3XYlIMl7GQT1uHj2-EXVcoaEWAk';
const DRIVE_ROM_MAP = [
  { re: /sunset\s*riders/i, rom: 'ssriders.zip' },
  { re: /captain\s*commando|capitan\s*comando/i, rom: 'captcom.zip' },
  { re: /cadillacs/i, rom: 'cadillacs.zip' },
  { re: /metal\s*slug\s*3/i, rom: 'mslug3.zip' },
  { re: /simpsons/i, rom: 'simpsons.zip' },
];
const DRIVE_SYNC_MS = 120000; // cada 2 min
const SYNC_MANIFEST = path.join(ROMS_DIR, '.drive-sync.json');

async function listDriveFiles() {
  const url = `https://drive.google.com/embeddedfolderview?id=${DRIVE_FOLDER_ID}#list`;
  const res = await fetch(url, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error('listado HTTP ' + res.status);
  const html = await res.text();
  const ids = [...html.matchAll(/id="entry-([A-Za-z0-9_-]+)"/g)].map((m) => m[1]);
  const titles = [...html.matchAll(/flip-entry-title">([^<]+)<\/div>/g)].map((m) => m[1]);
  return ids.map((id, i) => ({ id, title: titles[i] || '' }));
}

async function downloadDriveZip(fileId, dest) {
  const url = `https://drive.usercontent.google.com/download?id=${fileId}&export=download&confirm=t`;
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(600000) });
  if (!res.ok || !res.body) throw new Error('descarga HTTP ' + res.status);
  const tmp = path.join(path.dirname(dest), '.' + path.basename(dest) + '.tmp');
  await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
  const st = fs.statSync(tmp);
  const fd = fs.openSync(tmp, 'r');
  const magic = Buffer.alloc(2);
  fs.readSync(fd, magic, 0, 2, 0);
  fs.closeSync(fd);
  if (st.size < 1024 || magic.toString('latin1') !== 'PK') {
    fs.unlinkSync(tmp);
    throw new Error('el archivo bajado no es un zip válido');
  }
  fs.renameSync(tmp, dest);
  return st.size;
}

let driveSyncBusy = false;
async function syncDriveRoms() {
  if (DRIVE_SYNC_DISABLED) return;
  if (driveSyncBusy) return;
  driveSyncBusy = true;
  try {
    const files = await listDriveFiles();
    let manifest = {};
    try { manifest = JSON.parse(fs.readFileSync(SYNC_MANIFEST, 'utf8')); } catch { /* primera vez */ }
    let bajados = 0;
    for (const { re, rom } of DRIVE_ROM_MAP) {
      const entry = files.find((f) => re.test(f.title) && /\.zip$/i.test(f.title));
      if (!entry) continue; // todavía no lo subió
      const dest = path.join(ROMS_DIR, rom);
      let local = 0;
      try { local = fs.statSync(dest).size; } catch { /* falta */ }
      const man = manifest[rom];
      if (local > 1024 && man && man.id === entry.id && man.size === local) continue; // al día
      console.log(`[drive] bajando ${rom} ← "${entry.title}"…`);
      try {
        const size = await downloadDriveZip(entry.id, dest);
        manifest[rom] = { id: entry.id, size, at: new Date().toISOString() };
        bajados++;
        console.log(`[drive] ${rom} listo (${size} bytes)`);
      } catch (e) {
        console.warn(`[drive] no se pudo bajar ${rom}: ${e.message}`);
      }
    }
    if (bajados) fs.writeFileSync(SYNC_MANIFEST, JSON.stringify(manifest, null, 2));
    console.log(`[drive] sync ok (${bajados} bajados, ${Object.keys(manifest).length} en manifiesto)`);
  } catch (e) {
    console.warn('[drive] sync falló:', e.message);
  } finally {
    driveSyncBusy = false;
  }
}

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`NEXO escuchando en http://0.0.0.0:${PORT}`);
    try { fs.mkdirSync(ROMS_DIR, { recursive: true }); } catch { /* ya existe */ }
    if (DRIVE_SYNC_DISABLED) {
      console.log('[drive] sync scraping desactivado (PB_DISABLE_DRIVE_SYNC)');
    } else {
      syncDriveRoms();
      setInterval(syncDriveRoms, DRIVE_SYNC_MS);
    }
    // Resync del manifiesto de Drive: restaura ROMs y assets que el deploy
    // borró del disco efímero (sólo descarga lo que falta o está incompleto).
    if (CATALOG_SOURCE !== 'legacy' && !DRIVE_SYNC_DISABLED && driveAdapter.isConfigured() && driveAdapter.hasRefreshToken()) {
      setTimeout(() => {
        catalog.resyncStart()
          .then(() => console.log('[catalogo] resync de arranque en marcha (restaura ROMs tras deploy)'))
          .catch((e) => console.warn('[catalogo] resync de arranque falló:', e.message));
      }, 2000);
    }
    console.log(`[catalogo] fuente: ${CATALOG_SOURCE}${driveAdapter.isConfigured() ? ' (OAuth configurado)' : ''}`);
  });
}

module.exports = { app, server, catalog, EMU_GAMES, driveAdapter };
