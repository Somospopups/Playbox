# NEXO ◈

Consola multiplataforma que corre **en el navegador**. El celular se convierte en mando escaneando un **QR** — sin instalar nada en ningún dispositivo.

> **Uso personal, no comercial.** NEXO no distribuye ROMs: los juegos emulados
> usan copias que vos aportás en la carpeta `roms/` (solo para tu uso).

## Arrancar

```bash
npm install
npm test      # chequeos previos a publicar
npm start
```

Abre `http://localhost:3000` en la pantalla grande (PC, TV con navegador, etc.).

## Publicar cambios (protocolo del dueño)

Entrega = **ZIP con `PUBLICAR.bat`** (como en Oficina-virtual).
Ver [`PUBLICAR_CAMBIOS.md`](PUBLICAR_CAMBIOS.md) y [`AGENTE.md`](AGENTE.md).
Para ponerla en internet: [`DEPLOY.md`](DEPLOY.md) (Render gratis).

## Emparejar un mando (celular)

1. En la consola: toca el chip **SALA** (o pulsa `Q`) → aparece el QR.
2. Con el celular: escanea el QR con la cámara y toca el enlace.
3. ¡Listo! El celular muestra la cruz direccional + botones A/B/Start/Select.

También funciona con **mandos físicos** conectados al navegador (Gamepad API) y con el **teclado**.

## Controles de la consola

| Acción | Teclado | Mando físico | Celular |
|---|---|---|---|
| Navegar | `←↑↓→` o `WASD` | cruceta / stick | cruz táctil |
| Aceptar | `Enter` / `Espacio` | A | A |
| Volver | `Esc` / `←⌫` | B | B |
| Mandos (QR) | `Q` | Start | Start |
| Ajustes | `P` | Select | Select |

## Juegos reales (emulador)

El primero: **Sunset Riders** (arcade Konami, hasta **4 jugadores**).

1. Copiá tu `ssriders.zip` en la carpeta **`roms/`** (uso personal — NEXO no trae ROMs).
2. Recargá la consola y abrí **Sunset Riders → Jugar**.
3. Cada celular emparejado recibe un **Jugador 1…4** automáticamente.
4. En el mando: **A dispara · B salta · SELECT = moneda · START = empezar**.
   En la pantalla: `Esc` o el botón *Salir* vuelve al launcher.

- Emulación: **RetroKit + FinalBurn Neo** (core `fbneo`), con fallback a **MAME 2003+**
  desde la pantalla de error si tu set no lo pasa.
- El core WASM (8 MB) está en `public/emulatorjs-cores/` — funciona sin CDN.
- También andan los mandos físicos (Gamepad API) y el teclado (P1).

## Estructura

```
server.js            servidor (express + ws + qrcode): salas, emparejar, reenviar input
roms/                tus ROMs personales (ssriders.zip, …)
public/
  index.html         consola / launcher
  controller.html    mando para el celular (autocontenido)
  css/style.css      estilos de la consola
  js/games.js        biblioteca (Sunset Riders + ejemplos)
  js/app.js          navegación, favoritos, red, modo juego, jugadores
  js/game.js         runtime del emulador (RetroKit + FBNeo)
  assets/covers/     carátulas
  emulatorjs-cores/  core WASM de FinalBurn Neo (local)
  compression/       descompresores 7z/zip del emulador
```

## API mínima

- `POST /api/room` → crea sala `{ room: "AB12C" }`
- `GET /api/qr?data=<url>` → QR en SVG
- `WS /ws` → mensajes JSON: `hello`, `input`, `kick`, `ping/pong`, `joined`, `controller-joined|left`, `room-closed`, `kicked`

## Próximos pasos

- Juegos reales detrás del botón **Jugar** (HTML5 / emuladores / streaming)
- Estado de batería y latencia por mando
- Salas con PIN y hasta 8 mandos
