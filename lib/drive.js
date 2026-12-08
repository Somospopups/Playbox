'use strict';

/*
 * Adaptador real de Google Drive (OAuth 2.0 + API REST, scope drive.file).
 * - Sin SDK: fetch + https de Node (los ROM pesados suben por resumable chunked).
 * - Nunca imprime ni registra tokens: los mensajes de error son genéricos.
 * - La carpeta de la biblioteca la crea/encuentra la app por appProperties
 *   (con drive.file sólo se ve lo que la app creó o el usuario eligió).
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { LIBRARY_FOLDER_NAME, LIBRARY_APP_PROPS, MANIFEST_NAME } = require('./manifest');

const AUTH_ENDPOINT = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const API_BASE = 'https://www.googleapis.com/drive/v3';
const UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const CHUNK_BYTES = 8 * 1024 * 1024;
const FOLDER_MIME = 'application/vnd.google-apps.folder';

function driveError(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

let memoryRefreshToken = '';
let tokenCache = { token: '', exp: 0 };
let libraryCache = null;
let manifestFileId = '';

function cfg() {
  return {
    clientId: process.env.GOOGLE_CLIENT_ID || '',
    clientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    redirectUri: process.env.GOOGLE_REDIRECT_URI || '',
    refreshToken: process.env.GOOGLE_REFRESH_TOKEN || memoryRefreshToken,
  };
}

function isConfigured() {
  const c = cfg();
  return !!(c.clientId && c.clientSecret && c.redirectUri);
}

function hasRefreshToken() {
  return !!cfg().refreshToken;
}

function setMemoryRefreshToken(tok) {
  memoryRefreshToken = String(tok || '');
}

function resetState() {
  memoryRefreshToken = '';
  tokenCache = { token: '', exp: 0 };
  libraryCache = null;
  manifestFileId = '';
}

async function tokenRequest(params) {
  let res;
  try {
    res = await fetch(TOKEN_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw driveError('network', 'No se pudo contactar a Google (red)');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    if (data.error === 'invalid_grant') {
      throw driveError('invalid-grant', 'Google rechazó el refresh token (revocado o expirado)');
    }
    throw driveError('token-failed', 'Google rechazó el intercambio de token (HTTP ' + res.status + ')');
  }
  return data;
}

async function getAccessToken() {
  const c = cfg();
  if (!c.clientId || !c.clientSecret) {
    throw driveError('not-configured', 'Faltan GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET');
  }
  if (!c.refreshToken) {
    throw driveError('no-refresh-token', 'Falta GOOGLE_REFRESH_TOKEN: conectá Google desde el admin');
  }
  const now = Date.now();
  if (tokenCache.token && tokenCache.exp > now + 60000) return tokenCache.token;
  const data = await tokenRequest({
    grant_type: 'refresh_token',
    client_id: c.clientId,
    client_secret: c.clientSecret,
    refresh_token: c.refreshToken,
  });
  tokenCache = { token: data.access_token, exp: now + (Number(data.expires_in) || 300) * 1000 };
  return tokenCache.token;
}

function authUrl(state) {
  const c = cfg();
  const u = new URL(AUTH_ENDPOINT);
  u.searchParams.set('client_id', c.clientId);
  u.searchParams.set('redirect_uri', c.redirectUri);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', SCOPE);
  u.searchParams.set('access_type', 'offline');
  u.searchParams.set('prompt', 'consent');
  u.searchParams.set('state', state);
  return u.toString();
}

async function exchangeCode(code) {
  const c = cfg();
  if (!isConfigured()) throw driveError('not-configured', 'OAuth no está configurado');
  const data = await tokenRequest({
    grant_type: 'authorization_code',
    code,
    client_id: c.clientId,
    client_secret: c.clientSecret,
    redirect_uri: c.redirectUri,
  });
  tokenCache = { token: data.access_token, exp: Date.now() + (Number(data.expires_in) || 300) * 1000 };
  if (data.refresh_token) setMemoryRefreshToken(data.refresh_token);
  return {
    accessToken: data.access_token || '',
    refreshToken: data.refresh_token || '',
    expiresIn: Number(data.expires_in) || 0,
  };
}

async function apiJson(method, url, bodyObj) {
  const token = await getAccessToken();
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json',
      },
      body: bodyObj ? JSON.stringify(bodyObj) : undefined,
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw driveError('network', 'No se pudo contactar a Drive (red)');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data && data.error && data.error.message ? String(data.error.message).slice(0, 140) : '';
    throw driveError('api-failed', 'Drive respondió HTTP ' + res.status + (msg ? ': ' + msg : ''));
  }
  return data;
}

async function findLibraryFolder() {
  const q =
    "appProperties has { key='playbox' and value='biblioteca' } and " +
    "mimeType='" + FOLDER_MIME + "' and trashed=false";
  const url = API_BASE + '/files?' + new URLSearchParams({ q, fields: 'files(id,name)', pageSize: '10' });
  const data = await apiJson('GET', url);
  return (data.files && data.files[0]) || null;
}

async function ensureLibrary() {
  if (libraryCache) return libraryCache;
  const found = await findLibraryFolder();
  if (found) {
    libraryCache = found;
    return found;
  }
  const created = await apiJson('POST', API_BASE + '/files', {
    name: LIBRARY_FOLDER_NAME,
    mimeType: FOLDER_MIME,
    appProperties: LIBRARY_APP_PROPS,
  });
  libraryCache = { id: created.id, name: created.name || LIBRARY_FOLDER_NAME };
  return libraryCache;
}

async function findManifest(folderId) {
  const q =
    "'" + String(folderId).replace(/'/g, "\\'") + "' in parents and name='" + MANIFEST_NAME +
    "' and trashed=false";
  const url = API_BASE + '/files?' + new URLSearchParams({ q, fields: 'files(id,name)', pageSize: '5' });
  const data = await apiJson('GET', url);
  return (data.files && data.files[0]) || null;
}

async function getManifestFileId(folderId) {
  if (manifestFileId) return manifestFileId;
  const found = await findManifest(folderId);
  manifestFileId = found ? found.id : '';
  return manifestFileId;
}

function setManifestFileId(id) {
  manifestFileId = String(id || '');
}

async function readJson(fileId) {
  const token = await getAccessToken();
  const url = API_BASE + '/files/' + encodeURIComponent(fileId) + '?alt=media';
  let res;
  try {
    res = await fetch(url, { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(30000) });
  } catch {
    throw driveError('network', 'No se pudo leer el manifiesto (red)');
  }
  if (res.status === 404) return null;
  if (!res.ok) throw driveError('read-failed', 'Manifiesto ilegible (HTTP ' + res.status + ')');
  return res.json();
}

function multipartBody(metadata, contentType, dataBuf) {
  const boundary = 'pb-' + crypto.randomBytes(8).toString('hex');
  const head = Buffer.from(
    '--' + boundary + '\r\n' +
    'content-type: application/json; charset=UTF-8\r\n\r\n' +
    JSON.stringify(metadata) + '\r\n' +
    '--' + boundary + '\r\n' +
    'content-type: ' + contentType + '\r\n\r\n'
  );
  const tail = Buffer.from('\r\n--' + boundary + '--\r\n');
  return { body: Buffer.concat([head, dataBuf, tail]), contentType: 'multipart/related; boundary=' + boundary };
}

async function uploadMedia(url, buf, contentType, method) {
  const token = await getAccessToken();
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: { authorization: 'Bearer ' + token, 'content-type': contentType },
      body: buf,
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw driveError('network', 'No se pudo subir a Drive (red)');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw driveError('upload-failed', 'Drive rechazó el archivo (HTTP ' + res.status + ')');
  return data;
}

async function writeJson(fileId, obj) {
  const buf = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  const url = UPLOAD_BASE + '/files/' + encodeURIComponent(fileId) + '?uploadType=media';
  return uploadMedia(url, buf, 'application/json; charset=UTF-8', 'PATCH');
}

async function createJson(folderId, name, obj) {
  const meta = { name, parents: [folderId], mimeType: 'application/json' };
  const mp = multipartBody(meta, 'application/json; charset=UTF-8', Buffer.from(JSON.stringify(obj, null, 2), 'utf8'));
  const url = UPLOAD_BASE + '/files?uploadType=multipart';
  const created = await uploadMedia(url, mp.body, mp.contentType, 'POST');
  manifestFileId = created.id || '';
  return created;
}

function httpsPutBuffer(urlStr, headers, buf) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlStr);
    const req = https.request(
      {
        hostname: u.hostname,
        path: u.pathname + u.search,
        method: 'PUT',
        headers: { ...headers, 'content-length': buf.length },
        timeout: 300000,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', reject);
    req.end(buf);
  });
}

async function uploadFile(localPath, { name, parentId, mimeType }) {
  const token = await getAccessToken();
  const st = fs.statSync(localPath);
  const meta = {
    name: String(name),
    parents: [String(parentId)],
    mimeType: mimeType || 'application/octet-stream',
  };
  let start;
  try {
    start = await fetch(UPLOAD_BASE + '/files?uploadType=resumable', {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + token,
        'content-type': 'application/json; charset=UTF-8',
        'x-upload-content-type': meta.mimeType,
        'x-upload-content-length': String(st.size),
      },
      body: JSON.stringify(meta),
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    throw driveError('network', 'No se pudo iniciar la subida a Drive (red)');
  }
  if (!start.ok) throw driveError('upload-failed', 'Drive no inició la subida (HTTP ' + start.status + ')');
  const location = start.headers.get('location');
  if (!location) throw driveError('upload-failed', 'Drive no devolvió la sesión de subida');

  const fd = fs.openSync(localPath, 'r');
  try {
    let offset = 0;
    while (offset < st.size) {
      const end = Math.min(offset + CHUNK_BYTES, st.size) - 1;
      const len = end - offset + 1;
      const buf = Buffer.alloc(len);
      fs.readSync(fd, buf, 0, len, offset);
      let attempt = 0;
      for (;;) {
        let put;
        try {
          put = await httpsPutBuffer(location, { 'content-range': 'bytes ' + offset + '-' + end + '/' + st.size }, buf);
        } catch (err) {
          if (attempt < 2) { attempt++; await sleep(1000 * attempt); continue; }
          throw driveError('upload-failed', 'Subida interrumpida: ' + err.message);
        }
        if (put.status === 308) break;
        if (put.status >= 200 && put.status < 300) {
          let fin = {};
          try { fin = JSON.parse(put.body); } catch { /* metadata vacía */ }
          return { id: fin.id || '', name: fin.name || name, size: Number(fin.size) || st.size };
        }
        if ((put.status === 429 || put.status >= 500) && attempt < 2) {
          attempt++;
          await sleep(1000 * attempt);
          continue;
        }
        throw driveError('upload-failed', 'Drive rechazó un tramo de la subida (HTTP ' + put.status + ')');
      }
      offset = end + 1;
    }
  } finally {
    fs.closeSync(fd);
  }
  throw driveError('upload-failed', 'La subida terminó incompleta');
}

async function downloadFile(fileId, destPath) {
  const token = await getAccessToken();
  const url = API_BASE + '/files/' + encodeURIComponent(fileId) + '?alt=media';
  let res;
  try {
    res = await fetch(url, { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(600000) });
  } catch {
    throw driveError('network', 'No se pudo descargar de Drive (red)');
  }
  if (res.status === 404) throw driveError('not-found', 'El archivo ya no existe en Drive');
  if (!res.ok || !res.body) throw driveError('download-failed', 'Descarga rechazada (HTTP ' + res.status + ')');
  const tmp = destPath + '.pbtmp-' + process.pid;
  try {
    await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp));
    fs.renameSync(tmp, destPath);
  } catch (err) {
    try { fs.unlinkSync(tmp); } catch { /* ya fue */ }
    throw driveError('download-failed', 'No se pudo guardar la descarga: ' + err.message);
  }
  return fs.statSync(destPath).size;
}

async function deleteFile(fileId) {
  const token = await getAccessToken();
  const url = API_BASE + '/files/' + encodeURIComponent(fileId);
  let res;
  try {
    res = await fetch(url, { method: 'DELETE', headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(30000) });
  } catch {
    throw driveError('network', 'No se pudo borrar de Drive (red)');
  }
  if (res.status === 404) return;
  if (!res.ok) throw driveError('delete-failed', 'Drive no borró el archivo (HTTP ' + res.status + ')');
}

async function getFolderName(folderId) {
  try {
    const data = await apiJson('GET', API_BASE + '/files/' + encodeURIComponent(folderId) + '?fields=name');
    return data.name || '';
  } catch {
    return '';
  }
}

module.exports = {
  isConfigured,
  hasRefreshToken,
  setMemoryRefreshToken,
  resetState,
  authUrl,
  exchangeCode,
  getAccessToken,
  ensureLibrary,
  getManifestFileId,
  setManifestFileId,
  readJson,
  writeJson,
  createJson,
  uploadFile,
  downloadFile,
  deleteFile,
  getFolderName,
};
