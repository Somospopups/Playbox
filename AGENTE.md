# 🤝 Reglas de la casa — Playbox / NEXO

Para quien toque este código (humano o agente). Leelo antes de meter mano.

## 📦 Entrega al propietario: ZIP + `PUBLICAR.bat`

El propietario no programa ni usa terminal: el agente hace el cambio completo,
corre los chequeos y entrega un ZIP con `PUBLICAR.bat` y un bundle Git.
Protocolo completo en [`PUBLICAR_CAMBIOS.md`](PUBLICAR_CAMBIOS.md).

- **Nunca se piden ni se guardan tokens o contraseñas** en el chat ni en los archivos.
- Se prepara el BAT directamente; sólo se muestra preview si él lo pide.

## 🕹️ Qué es este proyecto

Consola de juegos en el navegador (NEXO) con:

- **Mandos por QR**: el celular escanea y se vuelve mando (WebSocket + salas).
- **Juegos emulados reales** (RetroKit + FinalBurn Neo, fallback MAME 2003+),
  empezando por Sunset Riders con hasta 4 jugadores (P1–P4).
- **Uso personal, nada comercial.**

## ⛔ REGLAS DE ORO

1. **Los ROMs sólo en repo PRIVADO y sólo `roms/ssriders.zip`.** El propietario
   declaró uso estrictamente personal: el repo funciona como su almacenamiento
   privado para que el ROM sobreviva a los despliegues de Render. `npm test`
   permite únicamente ese archivo trackeado; cualquier otro .zip/.7z está
   prohibido. **Nunca** subir ROMs a un repo público ni distribuirlas.
2. **Nada de credenciales** en commits, ZIPs, bundles, docs ni chat.
3. **Versión en dos lugares** (`<meta name="pb-build">` + `PB_VERSION` en
   `public/js/app.js`), idénticas; `npm test` las compara. Cada publicación
   suma una versión (`v001`, `v002`, …).
4. **`npm test` en verde antes de preparar cualquier ZIP.**
5. El servidor escucha `process.env.PORT` (lo inyecta Render/u otro host):
   no hardcodear puertos alternativos en producción.

## 🗂️ Mapa rápido

| Archivo | Qué tiene |
|---|---|
| `server.js` | salas WS, QR, relay de input, API de ROMs |
| `public/index.html` + `js/app.js` | launcher, pairing, modo juego, jugadores |
| `public/js/game.js` | runtime del emulador (RetroKit) |
| `public/controller.html` | mando del celular (autocontenido) |
| `public/js/games.js` | biblioteca (Sunset Riders + ejemplos) |
| `roms/` | sólo el README viva acá; los .zip del dueño, nunca del repo |
| `tools/chequear.js` | `npm test` |
| `DEPLOY.md` | cómo publicarla en internet (Render gratis) |
