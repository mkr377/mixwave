@echo off
setlocal EnableExtensions
cd /d "%~dp0.."
set "PORT=37421"
set "APP_URL=http://127.0.0.1:%PORT%"

if not exist "dist-web\index.html" (
  echo [MixWave] dist-web\index.html not found.
  echo [MixWave] Please run: pnpm run build:web
  echo.
  pause
  exit /b 1
)

curl.exe -sf -o NUL "%APP_URL%/__health" >nul 2>&1
if not errorlevel 1 goto open

echo [MixWave] Starting local server at %APP_URL% ...
start "" /b node "%~dp0server.mjs" >nul 2>&1
set /a TRIES=0

:wait
curl.exe -sf -o NUL "%APP_URL%/__health" >nul 2>&1
if not errorlevel 1 goto open
set /a TRIES+=1
if %TRIES% GEQ 50 goto failed
ping -n 2 127.0.0.1 >nul
goto wait

:open
set "BROWSER="
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" set "BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
if not defined BROWSER if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" set "BROWSER=%LocalAppData%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
if not defined BROWSER if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" set "BROWSER=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"

if defined BROWSER (
  start "" "%BROWSER%" --app=%APP_URL% --start-maximized
) else (
  start "" %APP_URL%
)
exit /b 0

:failed
echo [MixWave] Server did not become ready at %APP_URL%.
echo [MixWave] Check whether port %PORT% is available or run: pnpm run desktop
pause
exit /b 1
