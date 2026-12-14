@echo off
setlocal enabledelayedexpansion
chcp 437 >nul
cd /d "%~dp0"
echo ================================================
echo   Pachat desktop client - CDP probe
echo ================================================
echo.

set PACHAT_EXE=
if not "%~1"=="" if exist "%~1" set "PACHAT_EXE=%~1"

echo [1/5] Looking for the Pachat client ...

rem --- a) ask the running process for its own path ---
if not defined PACHAT_EXE (
  for /f "skip=1 delims=" %%i in ('wmic process where "name='Pachat.exe'" get ExecutablePath 2^>nul') do (
    if not defined PACHAT_EXE for /f "delims=" %%j in ("%%i") do set "PACHAT_EXE=%%j"
  )
)

rem --- b) common install locations ---
if not defined PACHAT_EXE (
  for %%p in (
    "%LOCALAPPDATA%\Programs\pachat\Pachat.exe"
    "%LOCALAPPDATA%\Programs\Pachat\Pachat.exe"
    "%LOCALAPPDATA%\Programs\pachat-desktop\Pachat.exe"
    "%LOCALAPPDATA%\Programs\Pachat Desktop\Pachat.exe"
    "%LOCALAPPDATA%\Pachat\Pachat.exe"
    "%PROGRAMFILES%\Pachat\Pachat.exe"
    "%APPDATA%\Pachat\Pachat.exe"
  ) do if exist "%%~p" if not defined PACHAT_EXE set "PACHAT_EXE=%%~p"
)

rem --- c) last resort: recursive search ---
if not defined PACHAT_EXE (
  echo     deep search, this may take a while ...
  for %%d in ("%LOCALAPPDATA%\Programs" "%LOCALAPPDATA%" "%PROGRAMFILES%") do (
    if exist %%d (
      for /f "delims=" %%i in ('dir /s /b "%%~d\*achat*.exe" 2^>nul') do (
        if not defined PACHAT_EXE set "PACHAT_EXE=%%i"
      )
    )
  )
)

if not defined PACHAT_EXE (
  echo.
  echo [WARN] Not found.
  echo   1^) Right-click the desktop Pachat shortcut - Properties - copy Target
  echo   2^) Run:  probe_pachat.bat "C:\full\path\Pachat.exe"
  echo.
  pause
  exit /b 1
)
echo     exe: %PACHAT_EXE%
echo.

echo [2/5] Closing running instances ...
taskkill /IM Pachat.exe /F >nul 2>nul
timeout /t 2 >nul

echo [3/5] Starting with debug port 9222 ...
set WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222
start "" "%PACHAT_EXE%" --remote-debugging-port=9222 --remote-allow-origins=*

echo [4/5] Waiting for the debug port ...
set READY=
timeout /t 5 >nul
node -e "fetch('http://127.0.0.1:9222/json/version').then(()=>{console.log('PORT OK');process.exit(0)}).catch(()=>{process.exit(1)})" && set READY=1
if not defined READY (
  timeout /t 5 >nul
  node -e "fetch('http://127.0.0.1:9222/json/version').then(()=>{console.log('PORT OK');process.exit(0)}).catch(()=>{process.exit(1)})" && set READY=1
)
if not defined READY (
  echo     still starting, waiting a bit more ...
  timeout /t 10 >nul
  node -e "fetch('http://127.0.0.1:9222/json/version').then(()=>{console.log('PORT OK');process.exit(0)}).catch(()=>{process.exit(1)})" && set READY=1
)
if not defined READY (
  echo.
  echo [FAIL] Port 9222 not reachable.
  echo   This client probably does not use Electron/WebView2.
  echo   Fallback: use the web version - double-click run.bat
  echo.
  pause
  exit /b 1
)
echo     debug port OK
echo.

echo [5/5] Dumping page structure ...
node probe.js
echo.
echo probe_result.txt is ready - send it over.
start "" notepad probe_result.txt
pause
