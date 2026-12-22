import fs from 'node:fs';
import { openAsBlob } from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { logger } from './logger.js';

const TELEGRAM_API_BASE = 'https://api.telegram.org';
// Límite estricto de Telegram Bot API para sendDocument: 50 MB (dejamos un margen pequeño)
export const TELEGRAM_MAX_FILE_BYTES = 49.5 * 1024 * 1024;
const TELEGRAM_MAX_MESSAGE_LEN = 4000;
const TELEGRAM_MAX_CAPTION_LEN = 1000;

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return 'Desconocido';
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(1)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(2)} MB`;
}

async function telegramRequest(method, { jsonBody, formData } = {}, attempt = 1) {
  const url = `${TELEGRAM_API_BASE}/bot${config.telegramBotToken}/${method}`;
  const fetchOptions = { method: 'POST' };

  if (jsonBody) {
    fetchOptions.headers = { 'Content-Type': 'application/json' };
    fetchOptions.body = JSON.stringify(jsonBody);
  } else if (formData) {
    fetchOptions.body = formData;
  }

  const res = await fetch(url, fetchOptions);
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));

  if (!res.ok || !data.ok) {
    const retryAfter = data?.parameters?.retry_after;
    if ((res.status === 429 || retryAfter) && attempt <= 3) {
      const waitMs = ((Number(retryAfter) || 3) + 1) * 1000;
      logger.warn(`Telegram rate-limit (${method}). Esperando ${waitMs}ms antes de reintentar...`);
      await sleep(waitMs);
      return telegramRequest(method, { jsonBody, formData }, attempt + 1);
    }
    throw new Error(`Telegram API ${method} falló: ${data.description || `HTTP ${res.status}`}`);
  }

  return data.result;
}

function splitLongText(text, maxLen = TELEGRAM_MAX_MESSAGE_LEN) {
  if (text.length <= maxLen) return [text];
  const chunks = [];
  let remaining = text;

  while (remaining.length > maxLen) {
    let splitIdx = remaining.lastIndexOf('\n', maxLen);
    if (splitIdx < maxLen * 0.5) splitIdx = maxLen;
    chunks.push(remaining.slice(0, splitIdx));
    remaining = remaining.slice(splitIdx).trimStart();
  }

  if (remaining) chunks.push(remaining);
  return chunks;
}

export async function sendMessage(htmlText, { disableWebPagePreview = true } = {}) {
  const chunks = splitLongText(htmlText, TELEGRAM_MAX_MESSAGE_LEN);
  for (let i = 0; i < chunks.length; i += 1) {
    await telegramRequest('sendMessage', {
      jsonBody: {
        chat_id: config.telegramChatId,
        text: chunks[i],
        parse_mode: 'HTML',
        disable_web_page_preview: disableWebPagePreview,
      },
    });
    if (i < chunks.length - 1) {
      await sleep(config.telegramSendDelayMs);
    }
  }
}

export async function sendTaskAlert(task) {
  const lines = [
    '📝 <b>NUEVA TAREA DETECTADA</b>',
    '',
    `📚 <b>Curso:</b> ${escapeHtml(task.course || 'Sin curso')}`,
    `📌 <b>Título:</b> ${escapeHtml(task.title || 'Sin título')}`,
  ];

  if (task.session) {
    lines.push(`🗓 <b>Sesión:</b> ${escapeHtml(task.session)}`);
  }

  if (task.dueDate) {
    lines.push(`⏰ <b>Fecha límite:</b> ${escapeHtml(task.dueDate)}`);
  }

  if (task.details) {
    lines.push('', '📄 <b>Detalles / Instrucciones:</b>', escapeHtml(task.details));
  }

  const portalLink = task.portalUrl || task.url;
  if (portalLink && /^https?:\/\//i.test(portalLink)) {
    lines.push('', `🔗 <a href="${escapeHtml(portalLink)}">Abrir en AcademicoMax UNC</a>`);
  }
  if (task.url && task.url !== portalLink && /^https?:\/\//i.test(task.url)) {
    lines.push(`📎 <a href="${escapeHtml(task.url)}">Descargar archivo guía</a>`);
  }

  await sendMessage(lines.join('\n'));
}

export async function sendBatchSummary({ newTasks = [], newMaterials = [] }) {
  const lines = ['🔔 <b>Resumen de novedades en AcademicoMax UNC</b>', ''];

  if (newTasks.length > 0) {
    lines.push(`📝 <b>Tareas nuevas:</b> ${newTasks.length}`);
  }
  if (newMaterials.length > 0) {
    lines.push(`📎 <b>Materiales nuevos:</b> ${newMaterials.length}`);
  }

  const byCourse = new Map();
  for (const item of newMaterials) {
    const key = item.course || 'General';
    byCourse.set(key, (byCourse.get(key) || 0) + 1);
  }

  if (byCourse.size > 0) {
    lines.push('');
    for (const [course, count] of byCourse.entries()) {
      lines.push(`• ${escapeHtml(course)}: ${count} archivo(s)`);
    }
  }

  lines.push('', '⏳ Enviando detalles y archivos...');
  await sendMessage(lines.join('\n'));
}

export async function sendMaterialToTelegram(material) {
  const course = escapeHtml(material.course || 'Sin curso');
  const session = escapeHtml(material.session || 'General');
  const fileName = escapeHtml(material.fileName || material.title || 'Material');
  const localPath = escapeHtml(material.localPath || '');

  // Caso 1: Es un enlace externo guardado como .url
  if (material.isLink) {
    const lines = [
      '🔗 <b>NUEVO ENLACE DE CLASE</b>',
      '',
      `📚 <b>Curso:</b> ${course}`,
      `🗓 <b>Sesión:</b> ${session}`,
      `📌 <b>Recurso:</b> ${escapeHtml(material.title || material.fileName || 'Enlace')}`,
    ];
    if (material.url) {
      if (/^https?:\/\//i.test(material.url)) {
        lines.push(`🌐 <a href="${escapeHtml(material.url)}">Abrir enlace</a>`);
      } else {
        lines.push(`🌐 <code>${escapeHtml(material.url.replace(/^mailto:/i, ''))}</code>`);
      }
    }
    if (localPath) {
      lines.push(`💾 <b>Guardado en:</b> <code>${localPath}</code>`);
    }
    await sendMessage(lines.join('\n'), { disableWebPagePreview: false });
    return;
  }

  // Verificar existencia y tamaño real del archivo local
  if (!material.localPath || !fs.existsSync(material.localPath)) {
    const lines = [
      '📎 <b>NUEVO MATERIAL (no se pudo adjuntar archivo local)</b>',
      `📚 <b>Curso:</b> ${course}`,
      `🗓 <b>Sesión:</b> ${session}`,
      `📄 <b>Archivo:</b> ${fileName}`,
    ];
    if (material.url) {
      lines.push(`🔗 <a href="${escapeHtml(material.url)}">Enlace directo</a>`);
    }
    await sendMessage(lines.join('\n'));
    return;
  }

  const stats = fs.statSync(material.localPath);
  const sizeBytes = stats.size;

  // Caso 2: Archivo vacío (Telegram rechaza archivos de 0 bytes)
  if (sizeBytes === 0) {
    await sendMessage(
      [
        '⚠️ <b>NUEVO ARCHIVO (0 bytes)</b>',
        `📚 <b>Curso:</b> ${course}`,
        `🗓 <b>Sesión:</b> ${session}`,
        `📄 <b>Archivo:</b> ${fileName}`,
        `💾 <b>Ruta local:</b> <code>${localPath}</code>`,
        material.url ? `🔗 <a href="${escapeHtml(material.url)}">Enlace directo</a>` : '',
      ].filter(Boolean).join('\n'),
    );
    return;
  }

  // Caso 3: Supera límite de 50 MB de Telegram Bot API
  if (sizeBytes > TELEGRAM_MAX_FILE_BYTES) {
    const lines = [
      '📦 <b>NUEVO ARCHIVO GRANDE (&gt;50 MB)</b>',
      '',
      `📚 <b>Curso:</b> ${course}`,
      `🗓 <b>Sesión:</b> ${session}`,
      `📄 <b>Archivo:</b> ${fileName}`,
      `📏 <b>Tamaño:</b> ${escapeHtml(formatBytes(sizeBytes))}`,
      `💾 <b>Ruta local:</b> <code>${localPath}</code>`,
    ];
    if (material.url) {
      lines.push(`🔗 <a href="${escapeHtml(material.url)}">Enlace directo</a>`);
    }
    await sendMessage(lines.join('\n'));
    return;
  }

  // Caso 4: Enviar documento directo con sendDocument
  let caption = [
    `📚 <b>Curso:</b> ${course}`,
    `🗓 <b>Sesión:</b> ${session}`,
    `📄 <b>Archivo:</b> ${fileName}`,
    `📏 <b>Tamaño:</b> ${escapeHtml(formatBytes(sizeBytes))}`,
  ].join('\n');

  if (caption.length > TELEGRAM_MAX_CAPTION_LEN) {
    caption = `${caption.slice(0, TELEGRAM_MAX_CAPTION_LEN - 3)}...`;
  }

  const blob = await openAsBlob(material.localPath);
  const formData = new FormData();
  formData.append('chat_id', config.telegramChatId);
  formData.append('parse_mode', 'HTML');
  formData.append('caption', caption);
  formData.append('document', blob, path.basename(material.localPath));

  await telegramRequest('sendDocument', { formData });
}

export async function sendAuthExpiredWarning(reason) {
  const hasTotp = Boolean(config.googleTotpSecret);
  const lines = [
    '⚠️ <b>SESIÓN UNC REQUIERE INTERVENCIÓN</b>',
    '',
    'El bot intentó re-autenticarse automáticamente con Google UNC, pero necesita tu ayuda.',
    reason ? `\n📌 <b>Motivo:</b> ${escapeHtml(reason)}` : '',
    hasTotp
      ? '\nℹ️ <i>Tu 2FA automático (GOOGLE_TOTP_SECRET) ya está configurado; esto parece un fallo de pantalla en Google OAuth. Revisa el log de GitHub Actions.</i>'
      : '\n⚡ <b>Para olvidarte de renovar manualmente:</b> ejecuta <code>CONFIGURAR_2FA_NUBE.bat</code> 1 sola vez (con tu clave de Google Authenticator).',
    '💻 O renueva temporalmente con <code>RENOVAR_SESION_NUBE.bat</code>.',
  ].filter(Boolean);

  await sendMessage(lines.join('\n'));
}

export async function sendHeartbeat({ coursesCount, mode, tasksTotal, materialsTotal, recoveredFromError = false }) {
  const nowStr = new Date().toLocaleString('es-PE', { timeZone: config.timeZone });
  const lines = [
    '🟢 <b>UNC Monitor Bot — Activo</b>',
    '',
    `✅ <b>Estado:</b> Operando normalmente (${escapeHtml(mode)})`,
  ];

  if (recoveredFromError) {
    lines.push('🔄 <b>Recuperación:</b> El bot volvió a operar tras un fallo previo.');
  }

  lines.push(
    `📚 <b>Cursos monitoreados:</b> ${coursesCount}`,
    `📊 <b>Registro:</b> ${tasksTotal} tareas · ${materialsTotal} materiales`,
    `🕒 <b>Hora local:</b> ${escapeHtml(nowStr)}`,
    `⏰ <b>Próximo reporte:</b> en ~${config.heartbeatIntervalHours}h`,
  );

  await sendMessage(lines.join('\n'));
}

export async function sendFailureAlert({ reason, runUrl = '' }) {
  const nowStr = new Date().toLocaleString('es-PE', { timeZone: config.timeZone });
  const lines = [
    '🔴 <b>UNC Monitor Bot — Caído / Error detectado</b>',
    '',
    `❌ <b>Motivo:</b> ${escapeHtml(reason || 'Error inesperado durante la revisión')}`,
    `🕒 <b>Hora local:</b> ${escapeHtml(nowStr)}`,
  ];

  if (runUrl && /^https?:\/\//i.test(runUrl)) {
    lines.push(`🔗 <a href="${escapeHtml(runUrl)}">Ver ejecución en GitHub Actions</a>`);
  }

  await sendMessage(lines.join('\n'));
}
