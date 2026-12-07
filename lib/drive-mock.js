'use strict';

/*
 * Adaptador mock de Drive para tests (PB_DRIVE_MOCK=1).
 * Mismo contrato que lib/drive.js, todo en memoria, cero red.
 * No persiste nada: cada proceso arranca vacío.
 */

const fs = require('fs');
const { MANIFEST_NAME } = require('./manifest');

const FOLDER_MIME = 'application/vnd.google-apps.folder';

const state = {
  files: new Map(), // id -> {id, name, mime, parent, bytes, appProps}
  seq: 1,
  folderId: '',
  folderName: '',
  manifestId: '',
  uploads: [],
  downloads: [],
  deletes: [],
  failUpload: false,
  failManifest: false,
};

function isConfigured() {
  return true;
}

function hasRefreshToken() {
  return true;
}

function setMemoryRefreshToken() {}

function resetState() {
  state.files.clear();
  state.seq = 1;
  state.folderId = '';
  state.folderName = '';
  state.manifestId = '';
  state.uploads = [];
  state.downloads = [];
  state.deletes = [];
  state.failUpload = false;
  state.failManifest = false;
}

function authUrl(u) {
  return 'https://accounts.google.com/o/oauth2/v2/auth?client_id=mock&state=' + encodeURIComponent(u);
}

async function exchangeCode() {
  return { accessToken: 'mock-access-token', refreshToken: 'mock-refresh-token', expiresIn: 3600 };
}

async function getAccessToken() {
  return 'mock-access-token';
}

async function ensureLibrary() {
  if (!state.folderId) {
    state.folderId = 'folder-' + state.seq++;
    state.folderName = 'Playbox Biblioteca';
  }
  return { id: state.folderId, name: state.folderName };
}

async function getManifestFileId() {
  return state.manifestId;
}

function setManifestFileId(id) {
  state.manifestId = String(id || '');
}

async function readJson(fileId) {
  const f = state.files.get(String(fileId));
  if (!f) return null;
  return JSON.parse(Buffer.from(f.bytes).toString('utf8'));
}

async function writeJson(fileId, obj) {
  if (state.failManifest) { const e = new Error('mock: fallo de manifiesto'); e.code = 'upload-failed'; throw e; }
  const f = state.files.get(String(fileId));
  if (!f) { const e = new Error('mock: manifiesto inexistente'); e.code = 'not-found'; throw e; }
  f.bytes = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  return { id: f.id, name: f.name };
}

async function createJson(folderId, name, obj) {
  if (state.failManifest) { const e = new Error('mock: fallo de manifiesto'); e.code = 'upload-failed'; throw e; }
  const id = 'file-' + state.seq++;
  state.files.set(id, { id, name, mime: 'application/json', parent: String(folderId), bytes: Buffer.from(JSON.stringify(obj, null, 2), 'utf8') });
  state.manifestId = id;
  return { id, name };
}

async function uploadFile(localPath, { name, parentId, mimeType }) {
  if (state.failUpload) { const e = new Error('mock: fallo de subida'); e.code = 'upload-failed'; throw e; }
  const id = 'file-' + state.seq++;
  const bytes = fs.readFileSync(localPath);
  state.files.set(id, { id, name: String(name), mime: mimeType || 'application/octet-stream', parent: String(parentId), bytes });
  state.uploads.push({ id, name: String(name), size: bytes.length });
  return { id, name: String(name), size: bytes.length };
}

async function downloadFile(fileId, destPath) {
  const f = state.files.get(String(fileId));
  if (!f) { const e = new Error('mock: archivo inexistente'); e.code = 'not-found'; throw e; }
  fs.writeFileSync(destPath, f.bytes);
  state.downloads.push({ id: f.id, name: f.name });
  return f.bytes.length;
}

async function deleteFile(fileId) {
  state.files.delete(String(fileId));
  state.deletes.push(String(fileId));
}

async function getFolderName() {
  return state.folderName;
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
  MANIFEST_NAME,
  _state: state,
};
