import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

function getTimestampParts(date = new Date()) {
  try {
    const formatter = new Intl.DateTimeFormat('sv-SE', {
      timeZone: config.timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    const formatted = formatter.format(date).replace(',', '');
    const [datePart, timePart] = formatted.split(' ');
    return { datePart, full: `${datePart} ${timePart}` };
  } catch {
    const iso = date.toISOString();
    return { datePart: iso.slice(0, 10), full: iso.replace('T', ' ').slice(0, 19) };
  }
}

function appendToLogFile(datePart, line) {
  try {
    fs.mkdirSync(config.logsDir, { recursive: true });
    const logPath = path.join(config.logsDir, `bot-${datePart}.log`);
    fs.appendFileSync(logPath, `${line}\n`, 'utf8');
  } catch {
    // No interrumpir el bot si falla la escritura de log a disco
  }
}

function formatMessage(level, message, meta) {
  const { datePart, full } = getTimestampParts();
  let extra = '';
  if (meta !== undefined) {
    if (meta instanceof Error) {
      extra = ` | ${meta.message}`;
    } else if (typeof meta === 'object') {
      try {
        extra = ` | ${JSON.stringify(meta)}`;
      } catch {
        extra = ` | ${String(meta)}`;
      }
    } else {
      extra = ` | ${String(meta)}`;
    }
  }
  const line = `[${full}] [${level.padEnd(5)}] ${message}${extra}`;
  return { datePart, line };
}

function emit(level, consoleFn, message, meta) {
  const { datePart, line } = formatMessage(level, message, meta);
  consoleFn(line);
  appendToLogFile(datePart, line);
}

export const logger = {
  info: (msg, meta) => emit('INFO', console.log, msg, meta),
  ok: (msg, meta) => emit('OK', console.log, msg, meta),
  warn: (msg, meta) => emit('WARN', console.warn, msg, meta),
  error: (msg, meta) => emit('ERROR', console.error, msg, meta),
  debug: (msg, meta) => {
    if (process.env.DEBUG === 'true' || process.env.DEBUG === '1') {
      emit('DEBUG', console.log, msg, meta);
    }
  },
};
