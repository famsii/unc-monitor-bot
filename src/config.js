try {
  await import('dotenv/config');
} catch {
  // dotenv no instalado (p.ej. CI en modo --http-only donde las env vars vienen del entorno)
}
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
export const PROJECT_ROOT = path.resolve(__dirname, '..');

function parseBool(value, defaultValue) {
  if (value === undefined || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'si', 'on'].includes(String(value).trim().toLowerCase());
}

function parseNumber(value, defaultValue, min = 0) {
  const num = Number(value);
  if (!Number.isFinite(num) || num < min) return defaultValue;
  return num;
}

function resolveFromRoot(targetPath, fallback) {
  const raw = (targetPath || fallback || '').trim();
  return path.isAbsolute(raw) ? raw : path.resolve(PROJECT_ROOT, raw);
}

export const config = {
  baseUrl: 'https://academicomax.unc.edu.pe',
  sessionsUrl: 'https://academicomax.unc.edu.pe/Estudiante/SesionesClases',

  uncUser: (process.env.UNC_USER || '').trim(),
  uncPass: process.env.UNC_PASS || '',
  googleTotpSecret: (process.env.GOOGLE_TOTP_SECRET || '').replace(/[\s-]+/g, '').trim(),

  telegramBotToken: (process.env.TELEGRAM_BOT_TOKEN || '').trim(),
  telegramChatId: (process.env.TELEGRAM_CHAT_ID || '').trim(),
  telegramSendDelayMs: parseNumber(process.env.TELEGRAM_SEND_DELAY_MS, 1500, 300),

  checkIntervalMinutes: parseNumber(process.env.CHECK_INTERVAL_MINUTES, 15, 1),
  heartbeatIntervalHours: parseNumber(process.env.HEARTBEAT_INTERVAL_HOURS, 6, 0),
  downloadDir: resolveFromRoot(process.env.DOWNLOAD_DIR, './materiales'),
  profileDir: resolveFromRoot(process.env.BROWSER_PROFILE_DIR, './browser-profile'),
  storageStateFile: process.env.STORAGE_STATE_FILE
    ? resolveFromRoot(process.env.STORAGE_STATE_FILE, './storage-state.json')
    : '',
  storageStateB64: (process.env.STORAGE_STATE_B64 || '').trim(),
  stateFile: resolveFromRoot(process.env.STATE_FILE, './state.json'),
  logsDir: resolveFromRoot(process.env.LOGS_DIR, './logs'),
  debugDir: resolveFromRoot(process.env.DEBUG_DIR, './debug-dump'),

  browserChannel: (process.env.BROWSER_CHANNEL ?? (process.platform === 'win32' ? 'chrome' : '')).trim(),
  headless: parseBool(process.env.HEADLESS, true),
  initialSyncDownloadFiles: parseBool(process.env.INITIAL_SYNC_DOWNLOAD_FILES, false),
  timeZone: (process.env.TZ || 'America/Lima').trim(),
};

export function validateConfig({ requireTelegram = true } = {}) {
  const errors = [];

  if (requireTelegram) {
    if (!config.telegramBotToken) {
      errors.push('Falta TELEGRAM_BOT_TOKEN en el archivo .env');
    }
    if (!config.telegramChatId) {
      errors.push('Falta TELEGRAM_CHAT_ID en el archivo .env (usa `npm run get-chat-id` para obtenerlo)');
    }
  }

  if (errors.length > 0) {
    throw new Error(`Configuración incompleta:\n- ${errors.join('\n- ')}`);
  }
}
