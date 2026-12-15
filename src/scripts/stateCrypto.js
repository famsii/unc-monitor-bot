import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../config.js';

const ENC_FILE = path.join(PROJECT_ROOT, 'state.enc');
const STATE_FILE = path.join(PROJECT_ROOT, 'state.json');

function getKey() {
  const token = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = (process.env.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chatId) {
    throw new Error('Faltan TELEGRAM_BOT_TOKEN y/o TELEGRAM_CHAT_ID para derivar la clave de cifrado de state.enc.');
  }
  return crypto.createHash('sha256').update(`${token}|${chatId}|unc-monitor-state-v1`).digest();
}

function decryptBuffer(buf, key) {
  if (buf.length < 28) {
    throw new Error('Archivo cifrado corrupto o incompleto.');
  }
  const iv = buf.subarray(0, 12);
  const tag = buf.subarray(12, 28);
  const ciphertext = buf.subarray(28);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}

function encryptBuffer(plainBuf, key) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const encrypted = Buffer.concat([cipher.update(plainBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, encrypted]);
}

function normalizeForDiff(obj) {
  const copy = { ...obj };
  delete copy.lastRunAt;
  return copy;
}

const cmd = process.argv[2];

if (cmd === 'restore') {
  if (!fs.existsSync(ENC_FILE)) {
    console.log('No existe state.enc; se iniciará sin estado previo.');
    process.exit(0);
  }

  try {
    const key = getKey();
    const plain = decryptBuffer(fs.readFileSync(ENC_FILE), key).toString('utf8');
    JSON.parse(plain);
    fs.writeFileSync(STATE_FILE, plain, 'utf8');
    console.log('Estado restaurado correctamente desde state.enc.');
  } catch (err) {
    console.error('Error al descifrar o parsear state.enc:', err.message);
    process.exit(1);
  }
} else if (cmd === 'save') {
  if (!fs.existsSync(STATE_FILE)) {
    console.log('No existe state.json para cifrar.');
    process.exit(0);
  }

  const key = getKey();
  const current = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));

  if (fs.existsSync(ENC_FILE)) {
    try {
      const existingPlain = decryptBuffer(fs.readFileSync(ENC_FILE), key).toString('utf8');
      const existing = JSON.parse(existingPlain);
      if (JSON.stringify(normalizeForDiff(existing)) === JSON.stringify(normalizeForDiff(current))) {
        console.log('Sin cambios relevantes en state.json; no se re-cifra state.enc.');
        process.exit(0);
      }
    } catch {
      // Si el state.enc previo no se pudo leer, se sobrescribirá con el actual.
    }
  }

  const plainBuf = Buffer.from(JSON.stringify(current, null, 2), 'utf8');
  fs.writeFileSync(ENC_FILE, encryptBuffer(plainBuf, key));
  console.log('state.json cifrado correctamente en state.enc.');
} else {
  console.error('Uso: node src/scripts/stateCrypto.js <restore|save>');
  process.exit(1);
}
