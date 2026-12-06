/* Almacén local del ROM en el navegador (IndexedDB).
   Permite restaurar el servidor tras cada despliegue de Render
   sin volver a subir el archivo a mano. */
(function () {
  'use strict';
  const DB_NAME = 'nexo';
  const STORE = 'roms';
  const VERSION = 1;

  function open() {
    return new Promise((res, rej) => {
      const rq = indexedDB.open(DB_NAME, VERSION);
      rq.onupgradeneeded = () => {
        const db = rq.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'name' });
      };
      rq.onsuccess = () => res(rq.result);
      rq.onerror = () => rej(rq.error);
    });
  }

  async function tx(mode, fn) {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(STORE, mode);
      const rq = fn(t.objectStore(STORE));
      t.oncomplete = () => res(rq ? rq.result : undefined);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  }

  window.NexoIDB = {
    /** bytes: ArrayBuffer. pin: PIN de /subir (se guarda para poder restaurar). */
    async saveRom(name, bytes, pin) {
      try {
        const buf = bytes instanceof ArrayBuffer ? bytes : bytes.buffer;
        await tx('readwrite', (s) => s.put({ name, bytes: buf, pin: pin || '', ts: Date.now() }));
        return true;
      } catch (e) {
        console.warn('[idb] no se pudo guardar el ROM:', e);
        return false;
      }
    },
    async getRom(name) {
      try {
        const rec = await tx('readonly', (s) => s.get(name));
        return rec || null;
      } catch {
        return null;
      }
    },
  };
})();
