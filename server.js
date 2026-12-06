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
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const QRCode = require('qrcode');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');

const PORT = process.env.PORT || 3000;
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
const AUTH_PUBLIC = new Set(['/login', '/api/login', '/api/logout', '/api/health']);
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

// Juegos emulados que este servidor puede servir (el detalle vive en public/js/games.js)
const EMU_GAMES = [
  { id: 'ssriders', rom: 'ssriders.zip', cores: ['fbneo', 'mame2003_plus'] },
  { id: 'captain', rom: 'captcom.zip', cores: ['fbneo', 'mame2003_plus'] },
  { id: 'cadillacs', rom: 'cadillacs.zip', cores: ['fbneo', 'mame2003_plus'] },
  { id: 'mslug3', rom: 'mslug3.zip', cores: ['fbneo', 'mame2003_plus'] },
  { id: 'simpsons', rom: 'simpsons.zip', cores: ['fbneo', 'mame2003_plus'] },
];

app.use('/roms', express.static(ROMS_DIR, { dotfiles: 'ignore' }));
app.use('/vendor/retrokit', express.static(RETROKIT_DIST));

// Estado de los ROMs: la consola pregunta qué está listo para jugar
app.get('/api/games', (req, res) => {
  const games = EMU_GAMES.map((g) => {
    let ready = false;
    let size = 0;
    try {
      const st = fs.statSync(path.join(ROMS_DIR, g.rom));
      ready = st.isFile() && st.size > 1024;
      size = st.size;
    } catch { /* no está todavía */ }
    return { id: g.id, rom: g.rom, cores: g.cores, ready, size };
  });
  res.json({ games });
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
  res.json({ ok: true, rooms: rooms.size });
});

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
wss.on('close', () => clearInterval(heartbeat));

// GC de salas huérfanas (creadas sin consola)
setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (!room.console && now - room.lastSeen > ROOM_TTL_MS) rooms.delete(code);
  }
}, 60000);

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

server.listen(PORT, '0.0.0.0', () => {
  console.log(`NEXO escuchando en http://0.0.0.0:${PORT}`);
  try { fs.mkdirSync(ROMS_DIR, { recursive: true }); } catch { /* ya existe */ }
  syncDriveRoms();
  setInterval(syncDriveRoms, DRIVE_SYNC_MS);
});
