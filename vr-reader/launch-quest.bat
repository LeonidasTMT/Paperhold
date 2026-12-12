@echo off
setlocal EnableDelayedExpansion
cd /d "%~dp0"

rem ---------------------------------------------------------------------------
rem Paperhold launcher (Windows) — double-click and done.
rem
rem   launch-quest.bat                      demo mode (mock library)
rem   launch-quest.bat D:\Manga             local folder mode (your manga)
rem   launch-quest.bat http://192.168.1.10:4567   live mode (your server)
rem   launch-quest.bat <target> notunnel    skip the https tunnel
rem
rem Defaults to the zero-setup flow:
rem   1. starts the server
rem   2. starts an https tunnel (WebXR needs a secure context) and prints the URL
rem   3. if adb is installed, ALSO runs `adb reverse` so http://localhost:<port>
rem      works directly on the Quest (no tunnel needed there at all)
rem   4. if config.json names a gh-pages repo, publishes the tunnel URL there
rem      so a bookmarked launcher page auto-redirects to this session
rem Nothing is published unless you configure it; URLs are only printed here.
rem ---------------------------------------------------------------------------

set PORT=8090
set TARGET=%~1
set MODEOPT=%~2

set MODE=demo
if not "%TARGET%"=="" (
  if "%TARGET:~0,4%"=="http" (
    set MODE=live
    echo [live mode] proxying /api/* to %TARGET%
  ) else (
    set MODE=local
    echo [local mode] serving manga from folder: %TARGET%
  )
) else (
  echo [demo mode] no target given - serving the MOCK library
  echo             usage: launch-quest.bat D:\Manga ^|  launch-quest.bat http://192.168.1.10:4567  [notunnel]
)

rem refuse to start into a port something else already holds (the confusing
rem EADDRINUSE crash): tell the human instead
netstat -ano | findstr ":8090" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
  echo   [WARN] port 8090 is already in use - a previous session is still running.
  echo          Close its two windows first, then re-run.
  pause
  exit /b 1
)
start "paperhold-server" cmd /k "node quest-server.mjs %PORT% %TARGET%"
ping -n 3 127.0.0.1 >nul

rem --- adb reverse: makes http://localhost:PORT on the QUEST reach this PC ---
where adb >nul 2>&1
if not errorlevel 1 (
  adb reverse tcp:%PORT% tcp:%PORT% >nul 2>&1
  echo [adb] reverse tunnel set: on the Quest open  http://localhost:%PORT%/
)

rem --- https tunnel (on by default; "notunnel" skips it) ---
set TUNNELURL=
if /i not "%MODEOPT%"=="notunnel" (
  if not exist tools\cloudflared.exe (
    echo Downloading cloudflared.exe, one-time ~55 MB...
    powershell -NoProfile -Command "New-Item -ItemType Directory -Force tools ^| Out-Null; Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile 'tools\cloudflared.exe'"
  )
  if exist tunnel.log del tunnel.log
  rem stale URL from a previous session must never masquerade as this one
  if exist qr-url.txt del qr-url.txt
  start "cloudflared-tunnel" cmd /k "tools\cloudflared.exe tunnel --url http://localhost:%PORT% > tunnel.log 2>&1"
  echo Waiting for the https tunnel URL, 10-20s...
  powershell -NoProfile -Command "$url=$null; for($i=0; $i -lt 60; $i++){ if((Test-Path tunnel.log)){ $m=Select-String -Path tunnel.log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -List; if($m){ $url=$m.Matches[0].Value; break } }; Start-Sleep -Milliseconds 500 }; if($url){ Set-Content -Path qr-url.txt -Value $url -NoNewline }"
  if not exist qr-url.txt (
    echo Tunnel did not answer yet - retrying once...
    start "cloudflared-tunnel-retry" cmd /k "tools\cloudflared.exe tunnel --url http://localhost:%PORT% >> tunnel.log 2>&1"
  powershell -NoProfile -Command "$url=$null; for($i=0; $i -lt 60; $i++){ if((Test-Path tunnel.log)){ $m=Select-String -Path tunnel.log -Pattern 'https://[a-z0-9-]+\.trycloudflare\.com' -List; if($m){ $url=$m.Matches[0].Value; break } }; Start-Sleep -Milliseconds 500 }; if($url){ Set-Content -Path qr-url.txt -Value $url -NoNewline }"
  )
  if exist qr-url.txt set /p TUNNELURL=<qr-url.txt
  if not defined TUNNELURL (
    echo.
    echo   [WARN] the https tunnel did not start - check the tunnel window / tunnel.log.
    echo          localhost still serves on this PC; on the Quest use adb reverse,
    echo          or re-run the bat once the tunnel window shows a URL.
    if exist tunnel.log type tunnel.log
    findstr /C:"429" tunnel.log >nul 2>&1 && echo   [INFO] Cloudflare is rate-limiting quick tunnels from this IP: wait a few minutes and re-run, or use adb reverse / the LAN address.
  )
)

rem --- pick the best URL, copy it to the clipboard, and show a QR of it so
rem --- the Quest's built-in scanner (Settings > General > Quick Controls >
rem --- QR code) can open this session without typing anything
set BESTURL=http://localhost:%PORT%/
if not "!TUNNELURL!"=="" set BESTURL=!TUNNELURL!
echo !BESTURL! | clip
node "%~dp0tools\make-qr.mjs" "!BESTURL!" "%~dp0qr-session.png" --open

echo.
echo   ==================================================
if not "!TUNNELURL!"=="" echo    TUNNEL URL (any device):  !TUNNELURL!
if not "!TUNNELURL!"=="" echo    or with adb:            http://localhost:%PORT%/
if "!TUNNELURL!"=="" echo    OPEN ON YOUR QUEST:       http://localhost:%PORT%/  ^(adb reverse^)
echo    (a QR window just opened with this URL - scan it with the
echo     Quest's built-in reader, Settings ^> General ^> Quick Controls
echo     ^> QR code; or paste from the clipboard / your bookmarked
echo     launcher page, which picks this session up automatically.)
echo   ==================================================
echo.

rem --- optional gh-pages link publishing (config.json: publishRepo) ---
if exist config.json (
  for /f "usebackq tokens=*" %%R in (`powershell -NoProfile -Command "try { (Get-Content config.json -Raw | ConvertFrom-Json).publishRepo } catch { '' }"`) do set PUBREPO=%%R
  set PUBPATH=
  for /f "usebackq tokens=*" %%R in (`powershell -NoProfile -Command "try { (Get-Content config.json -Raw | ConvertFrom-Json).publishPath } catch { '' }"`) do set PUBPATH=%%R
  if defined PUBREPO if not "!PUBREPO!"=="" (
    if not "!TUNNELURL!"=="" (
      powershell -NoProfile -ExecutionPolicy Bypass -File tools\publish-link.ps1 -Repo !PUBREPO! -Url !TUNNELURL! -SubPath "!PUBPATH!"
    )
  )
)

if exist session-key.txt (
  set /p SESSIONKEY=<session-key.txt
  echo   SESSION KEY: !SESSIONKEY!
  echo   Enter it once when the app asks - it is remembered on the device.
  echo   ^(Or set your own: create session-password.txt with your password.^)
  echo.
)


echo Keep the windows open while using the headset. Close them to stop.
pause