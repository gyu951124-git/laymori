@echo off
setlocal
cd /d "%~dp0"
set ELECTRON_RUN_AS_NODE=
if exist "release\Laymori-win32-x64\Laymori.exe" (
  start "" "release\Laymori-win32-x64\Laymori.exe"
  exit /b 0
)
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required to run from source. Use the packaged Laymori.exe instead.
  pause
  exit /b 1
)
if not exist "node_modules\electron" (
  call npm.cmd install --no-audit --no-fund
  if errorlevel 1 goto failed
)
if not exist "dist\index.html" (
  call npm.cmd run build
  if errorlevel 1 goto failed
)
call npm.cmd start
if errorlevel 1 goto failed
exit /b 0
:failed
echo Laymori could not start. See the message above.
pause
exit /b 1
