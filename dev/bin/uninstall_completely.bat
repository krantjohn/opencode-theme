@echo off
setlocal
cd /d "%~dp0..\.."
node core\theme_engine.js --uninstall-completely %*
echo.
pause
