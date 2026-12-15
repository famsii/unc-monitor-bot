@echo off
echo Desactivando y eliminando la tarea programada UNC_Monitor_Bot...
powershell -NoProfile -Command "Unregister-ScheduledTask -TaskName 'UNC_Monitor_Bot' -Confirm:$false -ErrorAction SilentlyContinue"
echo Listo. El bot ya no se ejecutara automaticamente.
pause
