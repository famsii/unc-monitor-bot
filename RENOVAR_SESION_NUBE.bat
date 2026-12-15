@echo off
cd /d "%~dp0"
echo ============================================================
echo   UNC Monitor Bot - Renovar sesion de Google UNC en la nube
echo ============================================================
echo.
echo [1/4] Abriendo Chrome para iniciar sesion con tu correo UNC...
call npm run login
if errorlevel 1 goto :error

echo.
echo [2/4] Exportando nueva sesion portable...
call npm run export-session
if errorlevel 1 goto :error

echo.
echo [3/4] Subiendo nueva sesion encriptada a GitHub Actions...
powershell -NoProfile -Command "Get-Content -Raw storage-state.b64.txt | ForEach-Object { $_.Trim() } | gh secret set STORAGE_STATE_B64 --repo famsii/unc-monitor-bot"
if errorlevel 1 goto :error

powershell -NoProfile -Command "$pass = (Get-Content .env | Where-Object { $_ -match '^UNC_PASS=(.+)$' } | ForEach-Object { $matches[1].Trim() } | Select-Object -First 1); if ($pass) { $pass | gh secret set UNC_PASS --repo famsii/unc-monitor-bot; Write-Host 'Secret UNC_PASS tambien actualizado.' }"
powershell -NoProfile -Command "$totp = (Get-Content .env | Where-Object { $_ -match '^GOOGLE_TOTP_SECRET=(.+)$' } | ForEach-Object { $matches[1].Trim() } | Select-Object -First 1); if ($totp) { $totp | gh secret set GOOGLE_TOTP_SECRET --repo famsii/unc-monitor-bot; Write-Host 'Secret GOOGLE_TOTP_SECRET tambien actualizado.' }"

echo.
echo [4/4] Probando ahora mismo en la nube (GitHub Actions)...
gh workflow run monitor.yml --repo famsii/unc-monitor-bot
timeout /t 5 /nobreak >nul
powershell -NoProfile -Command "$id = gh run list --repo famsii/unc-monitor-bot --limit 1 --json databaseId --jq '.[0].databaseId'; if ($id) { Write-Host ('Ejecucion en la nube ID: ' + $id); gh run watch $id --repo famsii/unc-monitor-bot --exit-status }"
if errorlevel 1 goto :error

node --input-type=module -e "import { sendMessage } from './src/telegram.js'; await sendMessage('✅ <b>Sesión UNC renovada y verificada en la nube</b>\n\nEl monitor 24/7 vuelve a escanear tus cursos automáticamente.');"

echo.
echo ============================================================
echo   LISTO! Sesion renovada y verificada en GitHub Actions 24/7.
echo ============================================================
pause
exit /b 0

:error
echo.
echo Ocurrio un error durante la renovacion. Revisa los mensajes de arriba.
pause
exit /b 1
