@echo off
chcp 437 >nul
cd /d "%~dp0"
echo ================================================
echo   Pachat client agent - start
echo ================================================
echo.
echo Checking debug port 9222 ...
node -e "fetch('http://127.0.0.1:9222/json/version').then(r=>r.json()).then(j=>{console.log('OK ->',j.Browser);process.exit(0)}).catch(()=>{console.log('PORT CLOSED');process.exit(1)})"
if errorlevel 1 (
  echo.
  echo [ERROR] The Pachat client is not running with a debug port.
  echo         Double-click probe_pachat.bat first, then run this again.
  echo.
  pause
  exit /b 1
)
echo.
if exist "%~dp0llm_config.bat" call "%~dp0llm_config.bat"
echo Starting client agent ...
node "%~dp0client_agent.cjs" %*
echo.
echo Agent stopped. Press any key to close.
pause
