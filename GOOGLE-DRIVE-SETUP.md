# Google Drive para Playbox — conectar la biblioteca (admin)

Este es el flujo completo para que Playbox guarde y sirva juegos desde Google
Drive con la cuenta de la empresa (somospopups), mediante el **admin**
(`/admin`, también desde Ajustes → Administrar juegos).

Alcance OAuth: **`drive.file`** — la app solo ve los archivos que ella crea o
que el usuario elige expresamente. No lee ni enumera carpetas existentes.

---

## 1. Variables de entorno (sólo en Render → Environment)

| Variable | Qué es |
|---|---|
| `GOOGLE_CLIENT_ID` | Client ID del OAuth (Google Cloud) |
| `GOOGLE_CLIENT_SECRET` | Client Secret del OAuth |
| `GOOGLE_REDIRECT_URI` | `https://playbox-k815.onrender.com/auth/google/callback` |
| `GOOGLE_REFRESH_TOKEN` | Lo muestra la página de conexión **una sola vez** (ver paso 3) |

Reglas de oro:

- **Nunca** en el repo, en el chat, en logs ni en capturas: sólo en Environment
  de Render (o en tu `.env` local, que está en `.gitignore`).
- El callback tiene que ser **exactamente** el de arriba, carácter por carácter.
- Sin las tres primeras, el botón "Conectar Google" avisa que falta configurar.

## 2. Google Cloud (una sola vez)

1. Crear proyecto en <https://console.cloud.google.com> (ej. `playbox-drive`).
2. **OAuth consent screen**: tipo **Personal**, app name `Playbox`, usuario
   agregado: la cuenta `somospopups…`. Con Personal no hace falta verificar.
3. **Credentials → Create credentials → OAuth client ID → Web application**:
   - Authorized redirect URIs: pegar el callback exacto de la tabla.
4. Copiar Client ID y Client Secret a Render → Environment → Save.

## 3. Conectar desde el admin

1. Entrá a Playbox con la contraseña → Ajustes → **Administrar juegos**.
2. Botón **Conectar Google** → elegís la cuenta → aceptás el alcance
   `drive.file` (pide consentimiento siempre, para garantizar el refresh token).
3. Google te devuelve a una página de Playbox que muestra el
   **refresh token una sola vez**. Copialo a
   **Render → Environment → `GOOGLE_REFRESH_TOKEN`** → Save.
   - Esa página tiene `Cache-Control: no-store` y el token no se guarda en el
     servidor ni se vuelve a mostrar: si lo perdés, repetí el paso 2.
4. En el admin, Estado debe decir **Google Drive: conectado ✓** y aparece la
   carpeta **`Playbox Biblioteca`** (la crea la app sola).

## 4. Subir juegos

Formulario **Nuevo juego** en `/admin`:

- **Título***, **sistema*** (con la extensión permitida y el aviso de si está
  verificado o sin verificar), género, año, jugadores, descripción.
- **ROM***: `.zip`/`.7z` arcade; los demás sistemas usan sus extensiones
  (`.nes`, `.smc/.sfc`, `.md`, `.gb/.gbc`, `.gba`…). Límite 400 MB, se valida
  la magia del archivo (zip/7z reales).
- **Portada*** (jpg/png/webp, máx 8 MB) y hasta **4 capturas**.
- **Set del core** (solo arcade): alias del nombre real para FBNeo
  (ej. `captcomm.zip` para `captcom.zip`).
- Ids se generan del título; se puede pisar a mano (minúsculas y guiones).

Todo se sube primero a Drive y recién después se escribe el `manifest.json`
(los borrados al revés: manifiesto primero). Cada juego queda en
`Playbox Biblioteca/juegos/…` y las imágenes se sirven desde
`/library/<id>/portada.jpg` con caché local.

## 5. Migración de los ROMs actuales (manual)

**No hay migración automática.** Los 5 ROMs del sync viejo siguen intactos y
siguen apareciendo en el launcher: la fuente por defecto **combina** Drive con
el catálogo estático. Si querés mover un juego a la biblioteca de Drive:

1. Conectá Google (paso 3).
2. Subilo **a mano** desde el formulario del admin (alta nueva con su
   portada). Es una acción manual y confirmada: nadie migra nada solo.
3. Si comparte id con uno estático, la versión de Drive pisa la estática en
   el launcher; los ROMs del servidor no se tocan ni se borran.

## 6. Fuente combinada (default) vs legacy

- `PB_CATALOG_SOURCE` **no definido** (o `combined`, o `drive`): por defecto
  el launcher **combina** los juegos del manifiesto de Drive con el catálogo
  estático. Los arcade legacy y la familia siguen apareciendo, sus ROMs siguen
  funcionando, y los juegos nuevos de Drive se agregan al final (pisan uno
  estático sólo si comparten id). Si Drive no responde, quedan sólo los
  estáticos (fallback controlado; nunca dos escrituras en paralelo).
- `PB_CATALOG_SOURCE=legacy`: sólo el catálogo estático de siempre + sync
  scraping — el interruptor para apagar Drive por completo.

En el launcher, los juegos de sistemas **sin verificar** (snes, genesis,
gb, gba) muestran el chip **"sin verificar"** junto a los datos; arcade y
nes están verificados. Que un juego aparezca no significa que ya esté
probado: verificar un core es una etapa aparte.

El **sync scraping viejo** (`syncDriveRoms`) sigue funcionando como fallback
de ROMs en cualquier fuente; se apaga sólo con `PB_DISABLE_DRIVE_SYNC=1`.

## 7. Después de cada redeploy

El disco de Render es efímero: la caché local (`data/` + ROMs) arranca vacía.
En el admin, **Descargar todo al servidor** baja los ROMs e imágenes desde
Drive (también sirve para reparar archivos faltantes). Las imágenes además se
bajan solas bajo demanda al primer render.

## 8. Entorno de tests (nunca toca Drive ni baja ROMs)

- `PB_DRIVE_MOCK=1` → adaptador en memoria (los tests lo usan).
- `PB_DISABLE_DRIVE_SYNC=1` → apaga el sync scraping viejo
  (`syncDriveRoms`) — obligatorio si levantás el server para probar.
- `node --test test/` corre la suite sin red.

## 9. Problemas típicos

| Síntoma | Causa / solución |
|---|---|
| "OAuth sin configurado" | Faltan `GOOGLE_CLIENT_ID/SECRET/REDIRECT_URI` en Environment |
| "Enlace inválido" en el callback | State que no coincide con la sesión (link viejo); repetí desde el admin |
| "Google rechazó el refresh token" | Revocado o expirado: repetí el paso 3 y actualizá Environment |
| Redirect mismatch de Google | El `GOOGLE_REDIRECT_URI` no coincide exacto con el de la consola |
| Estado: "no configurado" con todo puesto | Guardá Environment y esperá el redeploy de Render |
| Imagen 404 en `/library/…` | El juego no existe o la imagen no fue subida; usá "Descargar todo" |
