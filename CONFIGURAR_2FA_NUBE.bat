@echo off
cd /d "%~dp0"
node src/scripts/setupTotp.js
echo.
pause
