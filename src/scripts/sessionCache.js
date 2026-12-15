import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../config.js';

const CACHE_DIR = path.join(PROJECT_ROOT, '.session-cache');
const ENC_FILE = path.join(CACHE_DIR, 'session.enc');
const STATE_FILE = path.join(PROJECT_ROOT, 'storage-state.json');
const AUTH_OK_FILE = path.join(PROJECT_ROOT, '.auth-ok');

function getKey() {
  const secretSeed = (process.env.STORAGE_STATE_B64 || '').trim();
  const tokenSeed = (process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!secretSeed) {
    throw new Error('Falta STORAGE_STATE_B64 para derivar la clave de cifrado.');
  }
  return crypto.createHash('sha256').update(`${secretSeed}|${tokenSeed}|unc-monitor-v1`).digest();
}

function decryptBuffer(buf, key) {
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

const cmd = process.argv[2];

if (cmd === 'restore') {
  const key = getKey();
  if (fs.existsSync(ENC_FILE)) {
    try {
      const plain = decryptBuffer(fs.readFileSync(ENC_FILE), key).toString('utf8');
      JSON.parse(plain);
      fs.writeFileSync(STATE_FILE, plain, 'utf8');
      console.log('Sesión rotada restaurada desde cache cifrado (.session-cache/session.enc).');
      process.exit(0);
    } catch (err) {
      console.warn('Cache cifrado inválido o de una sesión anterior; usando STORAGE_STATE_B64:', err.message);
    }
  }

  const rawJson = Buffer.from(process.env.STORAGE_STATE_B64.trim(), 'base64').toString('utf8');
  JSON.parse(rawJson);
  fs.writeFileSync(STATE_FILE, rawJson, 'utf8');
  console.log('Sesión inicial restaurada desde Secret STORAGE_STATE_B64.');
} else if (cmd === 'save') {
  if (!fs.existsSync(AUTH_OK_FILE)) {
    console.log('No hay marca .auth-ok; no se sobrescribirá el cache de sesión.');
    process.exit(0);
  }
  if (!fs.existsSync(STATE_FILE)) {
    console.log('No existe storage-state.json para cifrar.');
    process.exit(0);
  }
  const key = getKey();
  const plainBuf = fs.readFileSync(STATE_FILE);
  JSON.parse(plainBuf.toString('utf8'));
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  fs.writeFileSync(ENC_FILE, encryptBuffer(plainBuf, key));
  console.log('Sesión rotada cifrada y lista para guardar en cache (.session-cache/session.enc).');
} else {
  console.error('Uso: node src/scripts/sessionCache.js <restore|save>');
  process.exit(1);
}
