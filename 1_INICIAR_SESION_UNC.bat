@echo off
cd /d "%~dp0"
echo ============================================================
echo   UNC Monitor Bot - Inicio de sesion inicial en Google UNC
echo ============================================================
echo.
call npm run login
echo.
pause
