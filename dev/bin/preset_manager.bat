@echo off
setlocal
cd /d "%~dp0..\.."
if "%~1"=="" (
  node core\theme_engine.js --list-presets
  echo.
  echo Usage: preset_manager.bat save^|apply^|delete^|export^|import ^<name-or-file^>
  echo Example: preset_manager.bat save sakura-night
  pause
  exit /b 0
)
if /i "%~1"=="save" (
  node core\theme_engine.js --save-preset "%~2"
) else if /i "%~1"=="apply" (
  node core\theme_engine.js --apply-preset "%~2"
) else if /i "%~1"=="delete" (
  node core\theme_engine.js --delete-preset "%~2"
) else if /i "%~1"=="export" (
  node core\theme_engine.js --export-preset "%~2" "%~3"
) else if /i "%~1"=="import" (
  node core\theme_engine.js --import-preset "%~2"
) else (
  echo Unknown action: %~1
)
echo.
pause
