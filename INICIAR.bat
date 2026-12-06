@echo off
setlocal
chcp 65001 >nul
title NEXO - Consola local
color 0B
echo.
echo  ==============================================
echo    NEXO - ARRANCAR CONSOLA EN LOCAL
echo  ==============================================
echo.

set "HERE=%~dp0"

where git >nul 2>nul
if errorlevel 1 (
  echo No encuentro Git. Se abrira la pagina oficial para instalarlo.
  start https://git-scm.com/download/win
  echo Instalalo con opciones normales y volve a abrir este archivo.
  pause
  exit /b 1
)

where node >nul 2>nul
if errorlevel 1 (
  echo No encuentro Node.js. Se abrira la pagina oficial para instalarlo.
  echo Elegi la version LTS y instalala con opciones normales.
  start https://nodejs.org/en/download
  echo Despues volve a abrir este archivo.
  pause
  exit /b 1
)

rem ¿ya estoy dentro del proyecto?
if exist "%HERE%server.js" (
  set "APP=%HERE%"
  goto :have
)

set "APP=%HERE%Playbox"
if not exist "%APP%\.git" (
  echo [1/4] Descargando la consola...
  git clone https://github.com/Somospopups/Playbox.git "%APP%"
  if errorlevel 1 goto :error
) else (
  echo [1/4] Actualizando la consola...
  cd /d "%APP%"
  git pull --ff-only origin main >nul 2>nul
)

:have
cd /d "%APP%"
echo [2/4] Preparando dependencias...
if not exist "node_modules" (
  call npm install
  if errorlevel 1 goto :error
)

echo [3/4] Revisando el juego...
if not exist "roms\ssriders.zip" (
  echo.
  echo  ATENCION: falta roms\ssriders.zip
  echo  Copia tu archivo del juego ahi dentro, o despues de arrancar
  echo  subilo en: http://localhost:3000/subir
  echo.
)

rem ¿ya esta corriendo en este momento?
curl -s -o nul -m 2 http://localhost:3000/api/rooms
if not errorlevel 1 (
  echo [4/4] La consola ya estaba corriendo. Abriendo el navegador...
  start "" http://localhost:3000
  pause
  exit /b 0
)

echo [4/4] Arrancando la consola...
echo.
for /f "tokens=1-2 delims=:" %%a in ('ipconfig ^| findstr /i "IPv4"') do set "LAN=%%b"
set "LAN=%LAN: =%"
echo  En este PC:  http://localhost:3000
echo  En la TV:    http://%LAN%:3000
echo  Los celulares escanean el QR de la pantalla.
echo  Para cortar: cierra esta ventana.
echo.
start "" http://localhost:3000
call npm start
exit /b 0

:error
echo.
echo No se pudo arrancar. Mostrale este mensaje a la IA.
pause
exit /b 1
