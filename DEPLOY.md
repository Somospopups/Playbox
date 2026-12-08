# 🌐 DEPLOY — usar Playbox desde cualquier navegador

El repo en GitHub guarda el código, pero para **abrirla en cualquier
navegador** hace falta un host que corra el servidor Node (salas WebSocket,
QR, emulador). El más fácil y gratis: **Render**.

## Render (gratis) — pasos

1. **Publicá el código primero** con `PUBLICAR.bat` (ver `PUBLICAR_CAMBIOS.md`).
2. Entrá a [render.com](https://render.com) con tu cuenta de GitHub.
3. **New → Web Service** → conectá el repo `Somospopups/Playbox`.
4. Render detecta `render.yaml`; si no, completá a mano:
   - **Name:** `playbox`
   - **Runtime:** Node
   - **Build Command:** `npm ci`
   - **Start Command:** `npm start`
   - **Plan:** Free
5. **Create Web Service** y esperar el primer deploy (unos minutos).
6. Te queda una URL tipo `https://playbox-xxxx.onrender.com` — **esa es la
   consola**: abrila en la PC/TV y escaneá el QR desde los celulares.

## Detalles a tener en cuenta

- **Se duerme con inactividad:** el plan gratis duerme la instancia tras un
  rato sin visitas; al abrirla tarda ~30–50 s en despertar (aparece cargando
  y después anda normal).
- **HTTPS + WSS** funcionan directo (el launcher detecta `https:` y usa `wss:`).
- Cada push a `main` (o sea, cada `PUBLICAR.bat`) **re-despliega solo**.
- El `PORT` lo inyecta Render; `server.js` ya lo respeta
  (`process.env.PORT || 3000`).

## Alternativas

Cualquier host con Node 18+ y soporte de WebSockets sirve: un VPS propio,
Railway, Fly.io, etc. El comando es siempre `npm ci && npm start`.

## Chequeo post-deploy

1. Abrí la URL en la PC → debe verse el arranque de NEXO.
2. Tocá **SALA** (o `Q`) → aparece el QR.
3. Escanealo con el celular → el mando se conecta y aparece el contador 🎮.
4. Sunset Riders → Jugar (con tu `ssriders.zip` — ver abajo).

## Subir el ROM a la nube (Sunset Riders en Render)

El ROM **nunca va al repo**. Para jugarlo desde la nube:

1. Entrá a `https://TU-SERVIDOR.onrender.com/subir`
2. PIN: **`nexo2026`** (o el que defina la variable de entorno `ROM_PIN`)
3. Elegí tu `ssriders.zip` → **Subir**
4. Volvé a la consola → Sunset Riders → **Jugar**

Ojo: el disco de Render Free es **efímero** — al re-desplegar (cada
`PUBLICAR.bat`) se borra y hay que subirlo de nuevo (~5 segundos).

## Repo privado + ROM persistente (modo definitivo)

Para que el ROM **sobreviva a cada despliegue** sin volver a subirlo:

1. En GitHub: **Settings → Danger Zone → Change visibility → Private**
   (escribe el nombre del repo para confirmar)
2. Publicar la versión que habilite esto (v009+)
3. Ejecutar **SUBIR-ROM.bat** con tu `ssriders.zip` al lado — una sola vez
4. Listo: Render clona el repo en cada despliegue, ROM incluido

Si Render falla al desplegar tras hacer el repo privado, volvé a conectar la
integración GitHub desde el dashboard de Render (autorizá repo privados).



## Contraseña de acceso (v010+)

Todo el sitio (consola, mandos, ROMs, /subir) pide contraseña. Sin sesión no
entra nadie — ni siquiera desde otro celular o red.

- **Contraseña por defecto:** `playbox`
- **Cambiarla (recomendado):** en Render → **Environment** → agregar
  `AUTH_PASSWORD` = la que quieras → **Save** (Render redeploya solo)
- **Nunca** la pongas en el código ni en el repo: va sólo en Environment
- Al cambiarla, las sesiones abiertas se invalidan (hay que volver a entrar)
- ¿La olvidaste? Cambiala en Environment por una nueva; si nunca la pusiste,
  la actual es la default `playbox`

El login vive en `/login`. Las cookies duran30 días en el mismo dispositivo.


## Admin de juegos + Google Drive (v030+)

`/admin` (Ajustes → Administrar juegos) da de alta juegos con portada,
capturas, descripción y ROM, guardados en Google Drive con OAuth `drive.file`.
Setup completo paso a paso: **[GOOGLE-DRIVE-SETUP.md](GOOGLE-DRIVE-SETUP.md)**.

- Por defecto la fuente es **combinada**: los juegos de Drive aparecen junto
  al catálogo estático (los arcade legacy siguen funcionando, sin migración).
  Para volver al sólo-estático: `PB_CATALOG_SOURCE=legacy` en Environment.
- El disco de Render Free es **efímero**: cada deploy borra los ROMs y assets
  cacheados de Drive. No hace falta subirlos a mano — al arrancar corre un
  resync que los restaura desde Drive, y `/roms/` también los baja bajo
  demanda si faltan (las portadas ya se restauraban vía `/library`).
- Variables nuevas (sólo en Environment): `GOOGLE_CLIENT_ID`,
  `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `GOOGLE_REFRESH_TOKEN`.
- Para levantar el server en pruebas sin bajar ROMs:
  `PB_DISABLE_DRIVE_SYNC=1 PB_DRIVE_MOCK=1 npm start`.
- Prueba end-to-end del emulador (Chrome headless, verifica cores y arranque):
  `node tools/probar-juego.js https://TU-SERVER super-mario-bros alt`.
