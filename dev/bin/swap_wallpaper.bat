@echo off
setlocal
cd /d "%~dp0..\.."
if "%~1"=="" (
  echo Usage: swap_wallpaper.bat ^<left^|sidebar^|header^|bottom^|settings^> ^<file-or-url^> [--dim 0.4] [--position "top left"] [--fit cover]
  echo Example: swap_wallpaper.bat left D:\Pictures\sakura.mp4 --dim 0.35
  pause
  exit /b 1
)
node core\theme_engine.js --swap %*
echo.
pause
