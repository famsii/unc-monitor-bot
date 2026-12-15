# UNC AcademicoMax Monitor Bot (Node.js + Playwright + Telegram)

Bot monitor para el portal académico de la Universidad Nacional de Cajamarca (`https://academicomax.unc.edu.pe/Estudiante/SesionesClases`) conectado a Telegram.

## Funcionalidades

- **Re-autenticación automática vía Google UNC**: usa un perfil persistente de Chrome (`./browser-profile`). Cuando la cookie de AcademicoMax expira y aparece `AccesoInvalido` (y el pop-up de cerrar sesión Google), cancela el cierre de sesión de Google, vuelve a entrar con *"Usar Correo UNC Institucional"* y continúa sin intervención manual.
- **Monitor de tareas (Actividades)**: detecta tareas nuevas por curso, evita duplicados con `state.json` y envía alertas en HTML por Telegram con curso, título, detalles/instrucciones, fecha límite y enlace directo.
- **Descargador y ordenador de materiales semanales**: inspecciona los recursos publicados en cada semana (`Semana 01`, `Semana 02`, etc.), los descarga usando la sesión autenticada y los ordena automáticamente en:
  ```text
  materiales/<Nombre_Curso>/<Semana_o_Sesion>/<Tipo>/<archivo>
  ```
  Tipos automáticos: `PDF`, `Presentaciones`, `Documentos`, `Hojas_de_Calculo`, `Comprimidos`, `Imagenes`, `Enlaces` (`.url`), `Otros`.
- **Envío automático por Telegram**:
  - Envía un resumen breve cuando detecta múltiples novedades en un mismo ciclo.
  - Envía cada archivo con `sendDocument` y caption ordenado, respetando pausas de 1.5s entre envíos para evitar rate-limit.
  - Si un archivo supera los **50 MB** (límite de Telegram Bot API), envía un aviso con el nombre, tamaño, ruta local guardada y enlace directo.
- **Modo inicial limpio**: en la primera ejecución registra lo ya existente en `state.json` sin saturar tu Telegram con tareas o archivos antiguos.
- **Tolerancia a fallos**: los errores de red o sesión se registran en consola y en `./logs/bot-YYYY-MM-DD.log` sin detener el bucle.

---

## Requisitos

- **Node.js 20+** (probado en Node.js 24).
- **Google Chrome** o **Microsoft Edge** en Windows (o Chromium de Playwright en Linux).
- Un bot de Telegram (creado gratis con `@BotFather`).

---

## Configuración paso a paso

### 1. Instalar dependencias

```powershell
cd C:\ruta\a\unc-monitor-bot
npm install
```

### 2. Configurar `.env`

Si todavía no existe `.env`, copia `.env.example` a `.env` y complétalo:

```env
UNC_USER=tu_correo@unc.edu.pe
UNC_PASS=
TELEGRAM_BOT_TOKEN=123456:ABC...
TELEGRAM_CHAT_ID=987654321
CHECK_INTERVAL_MINUTES=15
DOWNLOAD_DIR=./materiales
```

#### Cómo obtener `TELEGRAM_BOT_TOKEN` y `TELEGRAM_CHAT_ID`
1. Abre Telegram y busca **`@BotFather`**.
2. Envía `/newbot`, elige un nombre y un usuario terminado en `bot`.
3. Copia el token en `TELEGRAM_BOT_TOKEN` dentro de `.env`.
4. Busca tu bot nuevo en Telegram y envíale `/start`.
5. Ejecuta:
   ```powershell
   npm run get-chat-id
   ```
6. Copia el número en `TELEGRAM_CHAT_ID` dentro de `.env`.
7. Verifica que llega un mensaje de prueba:
   ```powershell
   npm run test-telegram
   ```

### 3. Iniciar sesión una sola vez en Google UNC

```powershell
npm run login
```

Se abrirá Chrome real con el perfil persistente `./browser-profile`:
1. Haz clic en **Usar Correo UNC Institucional**.
2. Inicia sesión con tu correo `@unc.edu.pe` (completa 2FA si Google te lo pide).
3. Cuando cargue `Mis Cursos (Activos)` en `/Estudiante/SesionesClases`, la ventana se cerrará sola y tu sesión quedará guardada.

### 4. Probar una revisión única y arrancar el monitor

- **Primera corrida (modo inicial limpio, una sola vez):**
  ```powershell
  npm run once
  ```
- **Ejecución continua (cada `CHECK_INTERVAL_MINUTES` minutos):**
  ```powershell
  npm start
  ```

---

## Cómo correrlo de forma óptima

### Opción A: Local en Windows (recomendada si tu PC pasa encendida)

Es la opción más sencilla, 100% gratuita y guarda todos los materiales ordenados directamente en tu PC (si `DOWNLOAD_DIR` está dentro de OneDrive, se sincronizan automáticamente a tu nube).

#### Con PM2 (reinicio automático y sin consola abierta)
```powershell
npm install -g pm2
cd C:\ruta\a\unc-monitor-bot
pm2 start src/index.js --name unc-monitor-bot
pm2 logs unc-monitor-bot
```
Para que arranque solo al encender Windows:
```powershell
npm install -g pm2-windows-startup
pm2-startup install
pm2 save
```

#### Con el Programador de Tareas de Windows (sin instalar PM2)
1. Abre **Programador de tareas** → **Crear tarea básica**.
2. Nombre: `UNC Monitor Bot`.
3. Desencadenador: **Al iniciar sesión** (o cada 15 minutos usando `--once`).
4. Acción: **Iniciar un programa**:
   - Programa/script: `C:\Program Files\nodejs\node.exe`
   - Agregar argumentos: `src/index.js` *(o `src/index.js --once` si el Programador maneja el intervalo cada 15 min)*
   - Iniciar en: `C:\ruta\a\unc-monitor-bot`
5. Marca *"Ejecutar con los privilegios más altos"* y en Configuración desmarca *"Detener la tarea si se ejecuta durante más de..."*.

---

### Opción B: 24/7 en la nube GRATIS sin tarjeta (GitHub Actions — recomendado si apagas tu PC)

Como el bot soporta sesión portable (`STORAGE_STATE_B64`), puedes correrlo **24/7 gratis** en servidores Linux de GitHub Actions **sin pagar ni registrar tarjeta**:

1. En tu PC, genera tu sesión portable (solo 7 KB):
   ```powershell
   npm run export-session
   ```
   Esto crea `storage-state.json` y `storage-state.b64.txt` (ambos bloqueados en `.gitignore`).
2. Crea un repositorio en GitHub (ej. `unc-monitor-bot`) y sube el proyecto. Si lo mantienes **público** para tener minutos ilimitados en GitHub Actions, el archivo `state.enc` se cifra con AES-256-GCM usando tus Secrets.
3. En tu repo ve a **Settings → Secrets and variables → Actions → New repository secret** y agrega:
   - `UNC_USER` → tu correo `@unc.edu.pe`
   - `TELEGRAM_BOT_TOKEN` → tu token de `@BotFather`
   - `TELEGRAM_CHAT_ID` → tu chat ID (obtenido con `npm run get-chat-id`)
   - `STORAGE_STATE_B64` → pega el contenido completo de `storage-state.b64.txt`
   - *(Recomendado para 24/7 sin renovaciones)* `UNC_PASS` → respaldo de contraseña
   - *(Recomendado para 24/7 sin renovaciones)* `GOOGLE_TOTP_SECRET` → clave Base32 de Google Authenticator (puedes configurarla y probarla en 30 segundos con doble clic en `CONFIGURAR_2FA_NUBE.bat`)
4. Ve a la pestaña **Actions → UNC AcademicoMax Monitor (24/7) → Run workflow** para probarlo al instante (puedes marcar `force_reauth` para verificar la re-autenticación automática completa).
5. Listo: el workflow [`.github/workflows/monitor.yml`](.github/workflows/monitor.yml) revisa primero en **modo HTTP rápido (~20s sin abrir Chromium)** y solo lanza Playwright + Google OAuth/2FA si `ASP.NET_SessionId` caducó.

---

### Opción C: 24/7 en un VPS Linux real (Oracle Cloud Always Free / Hetzner / DigitalOcean)

Si quieres revisión cada **15 minutos exactos** y guardar además todos los archivos descargados en el disco del servidor:

1. En tu PC, exporta la sesión portable:
   ```powershell
   npm run export-session
   ```
2. Crea un VPS Ubuntu (por ejemplo **Oracle Cloud Always Free**) y sube la carpeta del proyecto (sin `node_modules` ni `browser-profile`) junto con `.env`, `state.json` y `storage-state.json`:
   ```powershell
   scp -r src package.json package-lock.json Dockerfile docker-compose.yml deploy-vps.sh .env state.json storage-state.json ubuntu@TU_IP_VPS:~/unc-monitor-bot/
   ```
3. Conéctate al VPS por SSH y ejecuta el instalador 1-comando:
   ```bash
   cd ~/unc-monitor-bot
   chmod +x deploy-vps.sh
   ./deploy-vps.sh
   ```
   Esto instala Docker (si falta), construye la imagen con Playwright + Chromium y deja el bot corriendo **24/7 con reinicio automático** (`restart: unless-stopped`).

---

## Comandos disponibles

| Comando | Descripción |
|---|---|
| `npm run login` | Abre Chrome visible para iniciar sesión en Google UNC y guardar la sesión. |
| `npm run export-session` | Exporta tu sesión portable a `storage-state.json` (VPS) y `storage-state.b64.txt` (GitHub Actions). |
| `npm run inspect` | Captura los payloads JSON reales del portal en `./debug-dump/` para depurar. |
| `npm run get-chat-id` | Obtiene tu `TELEGRAM_CHAT_ID` tras escribir `/start` a tu bot. |
| `npm run test-telegram` | Envía un mensaje de prueba para validar tu configuración de Telegram. |
| `npm run once` | Ejecuta un solo ciclo de revisión y termina. |
| `npm start` | Inicia el monitor continuo cada `CHECK_INTERVAL_MINUTES` minutos. |

## Seguridad

- **Nunca subas `.env`, `browser-profile/`, `storage-state.json`, `storage-state.b64.txt` ni `state.json` a un repositorio público** (ya están bloqueados en `.gitignore`).
- Si alguna vez Google requiere volver a iniciar sesión, el bot te avisará por Telegram: ejecuta `npm run login` y `npm run export-session` para actualizar tu sesión portable.
