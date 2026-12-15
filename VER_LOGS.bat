@echo off
cd /d "%~dp0"
echo ============================================================
echo   Ultimos registros de UNC Monitor Bot
echo ============================================================
powershell -NoProfile -Command "Get-ChildItem .\logs\bot-*.log | Sort-Object LastWriteTime -Descending | Select-Object -First 1 | Get-Content -Tail 40"
echo.
pause
