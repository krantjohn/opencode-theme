@echo off
setlocal
cd /d "%~dp0..\.."
node core\theme_engine.js --restore-original %*
echo.
pause
