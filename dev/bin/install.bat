@echo off
setlocal
cd /d "%~dp0..\.."
node core\theme_engine.js --install %*
echo.
pause
