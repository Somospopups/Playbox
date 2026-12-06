#!/usr/bin/env python3
"""Construye nexo-preview.html autocontenido (Arena) desde public/."""
import base64, io, re, sys
from pathlib import Path
from PIL import Image

root = Path(__file__).resolve().parent.parent
out = Path('/home/user/nexo-preview.html')

# --- portadas → data URI ---
covers = {}
for p in (root / 'public/assets/covers').glob('ss-*.jpg'):
    im = Image.open(p).convert('RGB')
    buf = io.BytesIO()
    im.save(buf, 'JPEG', quality=76, optimize=True)
    covers[p.name] = 'data:image/jpeg;base64,' + base64.b64encode(buf.getvalue()).decode()

qr_uri = 'data:image/png;base64,' + Path('/tmp/qr.b64').read_text().strip()

# logos POPUPS de la intro
popups = {}
for name in ('logo-wordmark.png', 'logo-mark.png'):
    b = (root / 'public/assets/popups' / name).read_bytes()
    popups[name] = 'data:image/png;base64,' + base64.b64encode(b).decode()

css = (root / 'public/css/style.css').read_text(encoding='utf-8')
# preview: el splash SIEMPRE se reproduce (sin reduced-motion, sin "ya visto")
css = re.sub(r'@media \(prefers-reduced-motion: reduce\) \{\s*\.boot \{ display: none !important; \}\s*\}', '', css)

games = (root / 'public/js/games.js').read_text(encoding='utf-8')
for name, uri in covers.items():
    games = games.replace(f'assets/covers/{name}', uri)

# capturas → data URI
for sp in (root / 'public/assets/shots').glob('*.jpg'):
    b = sp.read_bytes()
    uri = 'data:image/jpeg;base64,' + base64.b64encode(b).decode()
    games = games.replace(f'assets/shots/{sp.name}', uri)

idb = (root / 'public/js/idb.js').read_text(encoding='utf-8')
game = (root / 'public/js/game.js').read_text(encoding='utf-8')
app = (root / 'public/js/app.js').read_text(encoding='utf-8')

# --- patches preview (sin servidor) ---
old_initnet = """  async function initNet() {
    try {
      const res = await fetch('/api/room', { method: 'POST' });
      const data = await res.json();
      state.room = data.room;
      state.wsRetry = 0;
      updateRoomUI();
      wsConnect();
    } catch {
      toast('Sin conexión con el servidor', 'err');
      sfx.err();
      setTimeout(initNet, 3000);
    }
  }"""
new_initnet = """  async function initNet() {
    /* ARENA PREVIEW: sin servidor — sala fija, sin WebSocket */
    state.room = 'NXA2K';
    state.wsRetry = 0;
    updateRoomUI();
  }"""
assert old_initnet in app, 'initNet'
app = app.replace(old_initnet, new_initnet, 1)

app = app.replace(
    "img.src = '/api/qr?data=' + encodeURIComponent(url);",
    "img.src = ARENA_QR;", 1)
assert 'ARENA_QR' in app, 'qr'

old_url = "const url = location.origin + '/controller.html?room=' + state.room;"
assert old_url in app, 'url'
app = app.replace(old_url,
    "const url = 'https://playbox-k815.onrender.com/controller.html?room=' + state.room;", 1)

old_restore = "async function autoRestoreRom() {\n    if (!window.NexoIDB) return;"
assert old_restore in app, 'restore'
app = app.replace(old_restore,
    "async function autoRestoreRom() { return; /* arena preview */\n    if (!window.NexoIDB) return;", 1)

# splash SIEMPRE en el preview: anula "ya visto" y reduced-motion
old_seen = "if (introSeen || reduced) {"
assert old_seen in app, 'intro skip'
app = app.replace(old_seen, "if (false) { /* preview: splash siempre */", 1)

app = "const ARENA_QR = '" + qr_uri + "';\n" + app

# --- shell ---
html = (root / 'public/index.html').read_text(encoding='utf-8')
html = html.replace('<link rel="stylesheet" href="css/style.css">',
                    '<style>\n' + css + '\n</style>')
html = re.sub(
    r'\n  <script src="js/games\.js"></script>\n  <script src="js/idb\.js"></script>'
    r'\n  <script src="js/game\.js"></script>\n  <script src="js/app\.js"></script>',
    '', html)
html = html.replace('</body>',
    f"\n  <script>\n{games}\n  </script>\n  <script>\n{idb}\n  </script>"
    f"\n  <script>\n{game}\n  </script>\n  <script>\n{app}\n  </script>\n</body>", 1)
html = html.replace('<title>Playbox — tu consola en el navegador</title>',
                    '<title>Playbox — preview interactivo (Arena)</title>')
for name, uri in popups.items():
    html = html.replace(f'src="assets/popups/{name}"', f'src="{uri}"')

out.write_text(html, encoding='utf-8')
print(f'OK → {out} ({out.stat().st_size // 1024} KB, {len(covers)} portadas)')
