# 📦 Protocolo obligatorio para entregar cambios con `PUBLICAR.bat`

Este documento explica cómo debe trabajar cualquier IA o agente que modifique
este repositorio para el propietario. El propietario **no programa, no usa
terminal, no copia archivos a mano y no resuelve conflictos**. El agente hace
todo el trabajo técnico y entrega un ZIP que se publica con doble clic.

> **Comportamiento elegido por el propietario** (igual que en Oficina-virtual):
> preparar el BAT directamente. No pedir aprobación previa ni mostrar preview,
> salvo que lo solicite expresamente.

## 1. Regla de seguridad

- **Nunca pedir ni usar tokens, contraseñas, cookies o claves pegadas en el chat.**
- Si aparece un token en una conversación, indicar que se revoque y no usarlo.
- El BAT usa `git push` y deja que Git Credential Manager abra el inicio de
  sesión oficial de GitHub en el navegador del propietario.
- No guardar credenciales en el ZIP, el bundle, los commits ni el repositorio.
- **Los ROMs nunca se suben** (`roms/*.zip` está en `.gitignore`): NEXO es de
  uso personal y no distribuye ROMs.

## 2. Antes de modificar

1. Leer completo este archivo y `AGENTE.md`.
2. Trabajar siempre desde el último `origin/main`:

```bash
git fetch origin main
git reset --hard origin/main   # sólo si el repo local tiene commits sin publicar
```

3. No reescribir, revertir ni mezclar cambios ajenos a la tarea.

## 3. Versionado obligatorio

Cada publicación incrementa la versión **exactamente una vez** (`v001`,
`v002`, …). Deben coincidir:

```html
<!-- index.html -->
<meta name="pb-build" content="vNNN">
```

```js
// public/js/app.js
const PB_VERSION = 'vNNN · DD/MM/AAAA';
```

Usar la fecha local de Argentina. No reutilizar una versión ya publicada.
`npm test` falla si las dos versiones no coinciden.

## 4. Verificaciones antes de entregar

Un solo comando corre todo:

```bash
npm test
```

(`npm test` = `node tools/chequear.js`: sintaxis de todos los JS, coincidencia
de versión, ROMs fuera de git, piezas del emulador y `package.json`.)
**No preparar el ZIP si falla una prueba.**

Si la tarea toca el flujo de salas/input, además correr con el servidor levantado:

```bash
node test-ws.js
```

## 5. Commit limpio

Identidad sólo dentro del repositorio:

```bash
git config user.name "Arena Agent"
git config user.email "arena-agent@users.noreply.github.com"
git add <archivos de la tarea>
git commit -m "tipo(area): descripción breve (vNNN)"
```

## 6. Bundle de la actualización

- **Siempre la rama completa** (sirve para la primera publicación Y para las
  actualizaciones; el BAT se encarga del cherry-pick):

```bash
git bundle create cambio-vNNN.bundle HEAD
```

⚠️ **No uses exclusiones** (`HEAD ^$BASE`): al publicar con cherry-pick, GitHub
guarda hashes propios distintos de los del historial local, y el `git fetch` del
BAT falla con *"Repository lacks these prerequisite commits"*.

⚠️ **Repo privado**: si el repo quedó privado, el fetch anónimo
(`git fetch https://github.com/...`) falla. Construí el commit sobre el último
commit **propio que el propietario confirmó publicado** (la versión que
muestra el bat o el home).

⚠️ **El commit nuevo debe tener como padre el último commit de GitHub**:
primero `git fetch https://github.com/<owner>/<repo> main:gh-main` y armar el
commit con ese padre (p. ej. `git commit-tree <tree> -p gh-main`). Si lo
preparás sobre una base local vieja, el cherry-pick del BAT choca
(*Merge conflict*) y no publica nada.

El bundle permite publicar sin entregar todo el repositorio y sin credenciales.

## 7. Estructura exacta de entrega

Un ZIP con una carpeta de este estilo:

```text
playbox-vNNN/
├── PUBLICAR.bat
├── cambio-vNNN.bundle
└── LEEME.txt
```

## 8. Plantilla de `PUBLICAR.bat`

Sustituir `NNN`. El BAT detecta si el repo está vacío (primera publicación)
o si hay historia (cherry-pick). Mantener las comprobaciones y el manejo de errores:

```bat
@echo off
setlocal
chcp 65001 >nul
title Publicar Playbox vNNN
color 0A
echo.
echo  ==============================================
echo    PLAYBOX - PUBLICAR vNNN
echo  ==============================================
echo.

where git >nul 2>nul
if errorlevel 1 (
  echo No encuentro Git. Se abrira la pagina oficial para instalarlo.
  start https://git-scm.com/download/win
  echo Instalalo con las opciones normales y despues volve a abrir este archivo.
  pause
  exit /b 1
)

set "TMPDIR=%TEMP%\playbox-publicar-vNNN"
if exist "%TMPDIR%" rmdir /s /q "%TMPDIR%"

echo [1/4] Descargando Playbox actual...
git clone https://github.com/Somospopups/Playbox.git "%TMPDIR%"
if errorlevel 1 goto :error

cd /d "%TMPDIR%"
echo [2/4] Aplicando la actualizacion...
git fetch "%~dp0cambio-vNNN.bundle" HEAD
if errorlevel 1 goto :error

git rev-parse --verify HEAD >nul 2>nul
if errorlevel 1 (
  git checkout -B main FETCH_HEAD
  if errorlevel 1 goto :error
) else (
  git -c user.name="Arena Agent" -c user.email="arena-agent@users.noreply.github.com" cherry-pick FETCH_HEAD
  if errorlevel 1 (
    git cherry-pick --abort >nul 2>nul
    echo.
    echo Playbox cambio desde que se preparo esta actualizacion.
    echo No se publico nada. Pedi a la IA que prepare una version nueva.
    pause
    exit /b 1
  )
)

echo [3/4] Publicando en GitHub...
git push origin main
if errorlevel 1 goto :error

echo [4/4] Listo.
echo.
echo La version vNNN fue publicada correctamente.
rmdir /s /q "%TMPDIR%" >nul 2>nul
pause
exit /b 0

:error
echo.
echo No se pudo completar la publicacion. No se perdio ningun archivo.
echo Mostrale este mensaje a la IA para que lo resuelva.
pause
exit /b 1
```

## 9. Qué hace el propietario

La respuesta final debe ser simple:

1. Descargar el ZIP.
2. Extraerlo.
3. Hacer doble clic en `PUBLICAR.bat`.
4. Confirmar la cuenta si GitHub abre el navegador.
5. Esperar el mensaje de publicación correcta.

No pedirle que abra una terminal, ejecute comandos, edite código, cree commits
ni copie archivos dentro del repositorio.

## 10. Si el BAT encuentra un conflicto

- El BAT aborta el cherry-pick y **no publica nada**.
- La IA vuelve a bajar `origin/main`, reaplica la tarea, incrementa a una
  versión nueva si la anterior llegó a publicarse y genera otro ZIP.
- Nunca indicar al propietario que resuelva el conflicto manualmente.
