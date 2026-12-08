/* Playbox — admin de juegos (CRUD sobre el catálogo de Google Drive) */
(() => {
  'use strict';

  const $ = (s, r = document) => r.querySelector(s);
  const msgEl = $('#msg');

  let systems = [];
  let games = [];
  let resyncTimer = null;

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function setMsg(text, kind) {
    msgEl.textContent = text || '';
    msgEl.className = kind || '';
    if (text && kind === 'ok') {
      clearTimeout(setMsg._t);
      setMsg._t = setTimeout(() => { msgEl.textContent = ''; msgEl.className = ''; }, 5000);
    }
  }

  async function api(path, opts) {
    const r = await fetch(path, opts);
    let data = {};
    try { data = await r.json(); } catch { /* respuesta vacía */ }
    if (!r.ok) {
      const detail = Array.isArray(data.errors) && data.errors.length
        ? data.errors.join(' · ')
        : (data.error || ('HTTP ' + r.status));
      throw new Error(detail);
    }
    return data;
  }

  api('/api/health').then((health) => {
    const tag = $('#verTag');
    if (tag) tag.textContent = 'Build ' + (health.v || 'desconocido');
  }).catch(() => {
    const tag = $('#verTag');
    if (tag) tag.textContent = 'Build no disponible';
  });

  function fmtSize(b) {
    const n = Number(b) || 0;
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return Math.round(n / 1024) + ' KB';
    const mb = n / (1024 * 1024);
    return (mb < 10 ? mb.toFixed(1) : Math.round(mb)) + ' MB';
  }

  function sysOf(id) {
    return systems.find((s) => s.id === id) || null;
  }

  /* ---------------- estado ---------------- */
  async function loadStatus() {
    try {
      const [st, cat] = await Promise.all([
        api('/api/admin/drive/status'),
        api('/api/catalog'),
      ]);

      const src = $('#stSource');
      if (cat.source === 'combined' || cat.source === 'drive') {
        src.innerHTML = cat.unavailable
          ? '<span class="warn">combinado — Drive sin conexión (sólo estáticos)</span>'
          : '<span class="ok">combinado (Drive + catálogo estático)</span>';
      } else {
        src.innerHTML = '<span class="muted">legacy (catálogo estático)</span>';
      }

      const dr = $('#stDrive');
      if (!st.configured) {
        dr.innerHTML = '<span class="bad">no configurado</span>';
      } else if (!st.hasRefreshToken) {
        dr.innerHTML = '<span class="warn">configurado — falta conectar</span>';
      } else if (st.connected) {
        dr.innerHTML = '<span class="ok">conectado ✓</span>';
      } else {
        dr.innerHTML = '<span class="warn">configurado — sin verificar</span>';
      }

      $('#stFolder').textContent = st.folderName || '—';
      $('#stGames').textContent = st.games == null ? '—' : String(st.games);
      $('#stSync').textContent = st.lastSyncAt ? new Date(st.lastSyncAt).toLocaleString() : '—';
      const err = $('#stError');
      if (st.lastError) { err.textContent = st.lastError; err.className = 'bad'; }
      else { err.textContent = 'ninguno'; err.className = 'muted'; }

      const note = $('#driveNote');
      if (!st.configured) {
        note.textContent = 'Para conectar Google hacen falta las variables de entorno GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET y GOOGLE_REDIRECT_URI (https://playbox-k815.onrender.com/auth/google/callback). El refresh token aparece una sola vez después de conectar y se pega en GOOGLE_REFRESH_TOKEN.';
      } else if (!st.hasRefreshToken) {
        note.textContent = 'Todavía no hay refresh token en el servidor: apretá "Conectar Google" y copiá el token que se muestra una sola vez a Render → Environment → GOOGLE_REFRESH_TOKEN.';
      } else {
        note.textContent = 'Alcance drive.file: la app solo ve los archivos de Playbox (la carpeta "Playbox Biblioteca" la crea ella).';
      }

      $('#btnConnect').disabled = !st.configured;
      renderResync(st.resync);
    } catch (e) {
      setMsg('No se pudo leer el estado: ' + e.message, 'err');
    }
  }

  function renderResync(rs) {
    const el = $('#resyncInfo');
    if (!rs) { el.textContent = ''; return; }
    if (rs.running) {
      el.textContent = 'Descargando ' + rs.done + '/' + rs.total + '…';
      if (!resyncTimer) {
        resyncTimer = setInterval(async () => {
          try {
            const r = await api('/api/admin/resync');
            renderResync(r.resync);
            if (!r.resync.running) {
              clearInterval(resyncTimer);
              resyncTimer = null;
              if (r.resync.error) setMsg('Descarga falló: ' + r.resync.error, 'err');
              else setMsg('Servidor al día ✓', 'ok');
              loadStatus();
            }
          } catch {
            clearInterval(resyncTimer);
            resyncTimer = null;
          }
        }, 1000);
      }
    } else if (rs.error) {
      el.innerHTML = '<span class="bad">' + esc(rs.error) + '</span>';
    } else if (rs.at) {
      el.textContent = 'Última descarga: ' + new Date(rs.at).toLocaleString() + ' (' + rs.done + '/' + rs.total + ')';
    } else {
      el.textContent = '';
    }
  }

  /* ---------------- sistemas ---------------- */
  function fillSystemSelect(sel, selected) {
    sel.innerHTML = systems.map((s) =>
      '<option value="' + s.id + '"' + (s.id === selected ? ' selected' : '') + '>' +
      esc(s.label) + (s.verified ? '' : ' — sin verificar') + '</option>'
    ).join('');
  }

  function syncSystemNote() {
    const s = sysOf($('#fSystem').value);
    const note = $('#sysNote');
    if (!s) { note.textContent = ''; return; }
    note.innerHTML = (s.verified ? '<span class="ok">Sistema verificado en Playbox.</span> ' : '<span class="warn">Sin verificar en Playbox:</span> ') +
      esc(s.notes) + ' <span class="ext">Extensión: ' + s.exts.join(', ') + '</span>';
    $('#romExts').textContent = '(' + s.exts.join(', ') + ')';
    $('#coreRomRow').classList.toggle('hidden', s.id !== 'arcade');
  }

  /* ---------------- juegos ---------------- */
  function badgesFor(g) {
    let b = g.source === 'drive'
      ? '<span class="badge src-d">drive</span>'
      : '<span class="badge src-l">legacy</span>';
    const s = sysOf(g.system);
    // los legacy sin ROM (placeholders de etapas futuras) no llevan chip de verificación
    if (g.source === 'drive' || (g.files && g.files.rom)) {
      b += s && s.verified ? '<span class="badge v">verificado</span>' : '<span class="badge u">sin verificar</span>';
    }
    if (g.hidden) b += '<span class="badge h">oculta</span>';
    return b;
  }

  function coverSrc(g) {
    if (g.source !== 'drive') return g.coverPath || ''; // legacy: assets/covers/...
    return g.files && g.files.cover && g.files.cover.name
      ? '/library/' + encodeURIComponent(g.id) + '/' + encodeURIComponent(g.files.cover.name)
      : '';
  }

  function renderGames() {
    const list = $('#gamesList');
    if (!games.length) {
      list.innerHTML = '<p class="muted">No hay juegos en el catálogo.</p>';
      return;
    }
    list.innerHTML = games.map((g) => {
      const src = coverSrc(g);
      const thumb = src
        ? '<img src="' + esc(src) + '" alt="" onerror="this.style.visibility=\'hidden\'">'
        : '<div style="width:74px;height:54px;border-radius:7px;background:var(--panel2);display:flex;align-items:center;justify-content:center;color:var(--muted);font-size:10.5px;text-align:center">sin<br>portada</div>';
      const rom = g.files && g.files.rom ? g.files.rom : null;
      const sysLabel = g.system || g.cat || '—';
      const romLabel = rom ? esc(rom.name) + ' · ' + fmtSize(rom.size) : 'sin ROM';
      const extra = [g.genre, g.year].filter(Boolean).map(esc).join(' · ');
      let acts;
      if (g.source === 'drive') {
        acts =
          '<button class="btn mini ghost" data-act="edit">Editar</button>' +
          '<button class="btn mini ghost" data-act="assets">Imágenes</button>' +
          '<button class="btn mini ghost" data-act="rom">ROM</button>' +
          '<button class="btn mini danger" data-act="del">Borrar</button>';
      } else if (g.hidden) {
        acts =
          '<button class="btn mini ghost" data-act="edit">Editar</button>' +
          '<button class="btn mini ghost" data-act="restore">Restaurar</button>';
      } else {
        acts =
          '<button class="btn mini ghost" data-act="edit">Editar</button>' +
          '<button class="btn mini danger" data-act="quit">Quitar</button>';
      }
      return '<div class="game' + (g.hidden ? ' is-hidden-game' : '') + '" data-id="' + esc(g.id) + '">' +
        thumb +
        '<div class="meta"><b>' + esc(g.title) + badgesFor(g) + '</b>' +
        '<small>' + esc(sysLabel) + ' · ' + romLabel + (extra ? ' · ' + extra : '') + '</small></div>' +
        '<div class="acts">' + acts + '</div></div>';
    }).join('');
  }

  async function loadGames() {
    try {
      const d = await api('/api/admin/games');
      games = d.games || [];
      renderGames();
    } catch (e) {
      $('#gamesList').innerHTML = '<p class="bad">' + esc(e.message) + '</p>';
    }
  }

  /* ---------------- acciones ---------------- */
  $('#btnConnect').addEventListener('click', () => { location.href = '/auth/google'; });

  $('#btnResync').addEventListener('click', async () => {
    try {
      const r = await api('/api/admin/resync', { method: 'POST' });
      renderResync(r.resync);
    } catch (e) {
      setMsg(e.message, 'err');
    }
  });

  $('#btnEmptyCatalog').addEventListener('click', async () => {
    if (!confirm('¿Vaciar el catálogo para empezar de cero? Se quitarán todas las fichas del launcher y del administrador. Los ROMs y las imágenes se conservarán en Google Drive.')) return;
    const btn = $('#btnEmptyCatalog');
    btn.disabled = true;
    setMsg('Vaciando el catálogo…', '');
    try {
      const r = await api('/api/admin/catalog/empty', { method: 'POST' });
      setMsg('Catálogo vacío ✓. Los archivos quedan conservados en Drive.', 'ok');
      await Promise.all([loadGames(), loadStatus()]);
    } catch (e) {
      setMsg(e.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  $('#fSystem').addEventListener('change', syncSystemNote);

  $('#createForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('#btnCreate');
    btn.disabled = true;
    setMsg('Subiendo archivos y publicando el manifiesto…', '');
    try {
      const fd = new FormData($('#createForm'));
      const d = await api('/api/admin/games', { method: 'POST', body: fd });
      setMsg('«' + d.game.title + '» creado ✓', 'ok');
      $('#createForm').reset();
      syncSystemNote();
      await Promise.all([loadGames(), loadStatus()]);
    } catch (err) {
      setMsg(err.message, 'err');
    } finally {
      btn.disabled = false;
    }
  });

  $('#gamesList').addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-act]');
    if (!btn) return;
    const id = btn.closest('.game').dataset.id;
    const g = games.find((x) => x.id === id);
    if (!g) return;
    const act = btn.dataset.act;

    if (act === 'edit') {
      const isLegacy = g.source !== 'drive';
      $('#eId').value = g.id;
      $('#eTitle').value = g.title;
      fillSystemSelect($('#eSystem'), g.system || undefined);
      $('#eSystem').disabled = isLegacy;
      $('#eSysNote').classList.toggle('hidden', !isLegacy);
      $('#eGenre').value = g.genre || '';
      $('#eYear').value = g.year || '';
      $('#ePlayers').value = g.players || '';
      $('#eCoreRom').value = (g.emulator && g.emulator.coreRom) || '';
      $('#eCoreRomRow').classList.toggle('hidden', !g.emulator);
      $('#eDesc').value = g.desc || '';
      $('#dlgEdit h3').textContent = isLegacy ? 'Editar juego legacy' : 'Editar juego';
      $('#dlgEdit').showModal();
      return;
    }

    if (act === 'assets') {
      $('#aId').value = g.id;
      $('#assetsForm').reset();
      $('#dlgAssets').showModal();
      return;
    }

    if (act === 'rom') {
      $('#rId').value = g.id;
      $('#romForm').reset();
      $('#rNote').textContent = 'ROM actual: ' + (g.files.rom ? g.files.rom.name : '—') +
        ' — al subir el nuevo se borra el viejo de Drive.';
      $('#dlgRom').showModal();
      return;
    }

    if (act === 'del') {
      if (!confirm('Borrar «' + g.title + '»?\n\nSe borra del manifiesto, de Drive y las copias locales. Esto no se puede deshacer.')) return;
      btn.disabled = true;
      try {
        const d = await api('/api/admin/games/' + encodeURIComponent(id), { method: 'DELETE' });
        setMsg('Borrado ✓' + (d.warnings && d.warnings.length ? ' (' + d.warnings.join(', ') + ')' : ''), 'ok');
        await Promise.all([loadGames(), loadStatus()]);
      } catch (err) {
        setMsg(err.message, 'err');
        btn.disabled = false;
      }
    }

    if (act === 'quit') {
      if (!confirm('Quitar «' + g.title + '» del catálogo?\n\nSólo se oculta la entrada: el archivo ROM y sus imágenes NO se borran.')) return;
      btn.disabled = true;
      try {
        await api('/api/admin/games/' + encodeURIComponent(id), { method: 'DELETE' });
        setMsg('«' + g.title + '» quitado del catálogo ✓ — el ROM sigue en su lugar', 'ok');
        await Promise.all([loadGames(), loadStatus()]);
      } catch (err) {
        setMsg(err.message, 'err');
        btn.disabled = false;
      }
    }

    if (act === 'restore') {
      btn.disabled = true;
      try {
        await api('/api/admin/games/' + encodeURIComponent(id) + '/restore', { method: 'POST' });
        setMsg('«' + g.title + '» volvió al catálogo ✓', 'ok');
        await Promise.all([loadGames(), loadStatus()]);
      } catch (err) {
        setMsg(err.message, 'err');
        btn.disabled = false;
      }
    }
  });

  $('#dlgEdit').addEventListener('close', async () => {
    if ($('#dlgEdit').returnValue !== 'save') return;
    const id = $('#eId').value;
    const g = games.find((x) => x.id === id);
    const isLegacy = !!g && g.source !== 'drive';
    const body = {
      title: $('#eTitle').value.trim(),
      genre: $('#eGenre').value.trim(),
      year: $('#eYear').value ? Number($('#eYear').value) : '',
      players: $('#ePlayers').value.trim(),
      desc: $('#eDesc').value.trim(),
    };
    if (!isLegacy) {
      body.system = $('#eSystem').value;
      body.coreRom = $('#eCoreRom').value.trim();
    } else if (g.emulator) {
      body.coreRom = $('#eCoreRom').value.trim();
    }
    try {
      await api('/api/admin/games/' + encodeURIComponent(id), {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      setMsg('Juego actualizado ✓', 'ok');
      await Promise.all([loadGames(), loadStatus()]);
    } catch (e) {
      setMsg(e.message, 'err');
    }
  });

  $('#dlgAssets').addEventListener('close', async () => {
    if ($('#dlgAssets').returnValue !== 'save') return;
    const id = $('#aId').value;
    const fd = new FormData();
    let n = 0;
    if ($('#aCover').files[0]) { fd.append('cover', $('#aCover').files[0]); n++; }
    for (let i = 1; i <= 4; i++) {
      const f = $('#aShot' + i).files[0];
      if (f) { fd.append('shot' + i, f); n++; }
    }
    if (!n) { setMsg('Elegí al menos una imagen', 'err'); return; }
    try {
      const d = await api('/api/admin/games/' + encodeURIComponent(id) + '/assets', { method: 'POST', body: fd });
      setMsg('Imágenes actualizadas ✓' + (d.warnings && d.warnings.length ? ' (' + d.warnings.join(', ') + ')' : ''), 'ok');
      await Promise.all([loadGames(), loadStatus()]);
    } catch (e) {
      setMsg(e.message, 'err');
    }
  });

  $('#dlgRom').addEventListener('close', async () => {
    if ($('#dlgRom').returnValue !== 'save') return;
    const id = $('#rId').value;
    const file = $('#rFile').files[0];
    if (!file) { setMsg('Elegí un ROM', 'err'); return; }
    const fd = new FormData();
    fd.append('rom', file);
    try {
      const d = await api('/api/admin/games/' + encodeURIComponent(id) + '/rom', { method: 'POST', body: fd });
      setMsg('ROM reemplazado ✓' + (d.warnings && d.warnings.length ? ' (' + d.warnings.join(', ') + ')' : ''), 'ok');
      await Promise.all([loadGames(), loadStatus()]);
    } catch (e) {
      setMsg(e.message, 'err');
    }
  });

  /* ---------------- arranque ---------------- */
  (async function init() {
    try {
      const d = await api('/api/admin/systems');
      systems = d.systems || [];
      fillSystemSelect($('#fSystem'), 'arcade');
      fillSystemSelect($('#eSystem'), 'arcade');
      syncSystemNote();
    } catch (e) {
      setMsg('No se pudieron leer los sistemas: ' + e.message, 'err');
    }
    await Promise.all([loadStatus(), loadGames()]);
  })();
})();
