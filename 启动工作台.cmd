@echo off
rem Daily launcher for the built app (until the T8 installer is ready).
rem Settings live in client\.user-userdata, separate from the tests' client\.dev-userdata.
cd /d "%~dp0client"
if not exist "out\main\index.js" (
  echo Build output not found. Run "npm run build" in the client folder first.
  pause
  exit /b 1
)
set "STUDIO_USER_DATA_DIR=%~dp0client\.user-userdata"
start "" "%~dp0client\node_modules\electron\dist\electron.exe" .
