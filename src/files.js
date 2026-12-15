import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { logger } from './logger.js';

const RESERVED_WINDOWS_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9',
]);

const EXTENSION_TO_FOLDER = new Map([
  ['.pdf', 'PDF'],

  ['.ppt', 'Presentaciones'],
  ['.pptx', 'Presentaciones'],
  ['.pps', 'Presentaciones'],
  ['.ppsx', 'Presentaciones'],
  ['.odp', 'Presentaciones'],
  ['.key', 'Presentaciones'],

  ['.doc', 'Documentos'],
  ['.docx', 'Documentos'],
  ['.odt', 'Documentos'],
  ['.rtf', 'Documentos'],
  ['.txt', 'Documentos'],
  ['.md', 'Documentos'],

  ['.xls', 'Hojas_de_Calculo'],
  ['.xlsx', 'Hojas_de_Calculo'],
  ['.xlsm', 'Hojas_de_Calculo'],
  ['.ods', 'Hojas_de_Calculo'],
  ['.csv', 'Hojas_de_Calculo'],

  ['.zip', 'Comprimidos'],
  ['.rar', 'Comprimidos'],
  ['.7z', 'Comprimidos'],
  ['.tar', 'Comprimidos'],
  ['.gz', 'Comprimidos'],

  ['.png', 'Imagenes'],
  ['.jpg', 'Imagenes'],
  ['.jpeg', 'Imagenes'],
  ['.gif', 'Imagenes'],
  ['.webp', 'Imagenes'],
  ['.bmp', 'Imagenes'],
  ['.svg', 'Imagenes'],

  ['.url', 'Enlaces'],
]);

const CONTENT_TYPE_TO_EXT = new Map([
  ['application/pdf', '.pdf'],
  ['application/vnd.ms-powerpoint', '.ppt'],
  ['application/vnd.openxmlformats-officedocument.presentationml.presentation', '.pptx'],
  ['application/msword', '.doc'],
  ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
  ['application/vnd.ms-excel', '.xls'],
  ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
  ['application/zip', '.zip'],
  ['application/x-zip-compressed', '.zip'],
  ['application/x-rar-compressed', '.rar'],
  ['application/vnd.rar', '.rar'],
  ['application/x-7z-compressed', '.7z'],
  ['text/plain', '.txt'],
  ['text/csv', '.csv'],
  ['image/png', '.png'],
  ['image/jpeg', '.jpg'],
  ['image/gif', '.gif'],
  ['image/webp', '.webp'],
  ['image/svg+xml', '.svg'],
]);

export function sanitizeWindowsName(input, { maxLength = 80, fallback = 'Sin_Nombre', preserveExtension = false } = {}) {
  let raw = String(input || '').trim();
  if (!raw) return fallback;

  let ext = '';
  if (preserveExtension) {
    const parsedExt = path.extname(raw);
    if (parsedExt && parsedExt.length <= 12 && /^[.\w-]+$/.test(parsedExt)) {
      ext = parsedExt.toLowerCase();
      raw = raw.slice(0, -parsedExt.length);
    }
  }

  let clean = raw
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\x00-\x1F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/g, '');

  if (!clean) clean = fallback;

  if (RESERVED_WINDOWS_NAMES.has(clean.toUpperCase())) {
    clean = `_${clean}`;
  }

  const allowedBaseLen = Math.max(10, maxLength - ext.length);
  if (clean.length > allowedBaseLen) {
    clean = clean.slice(0, allowedBaseLen).trim().replace(/[. ]+$/g, '');
  }

  return `${clean}${ext}` || fallback;
}

export function classifyResourceType({ fileName = '', contentType = '', isLink = false } = {}) {
  if (isLink) return 'Enlaces';

  const ext = path.extname(fileName || '').toLowerCase();
  if (ext && EXTENSION_TO_FOLDER.has(ext)) {
    return EXTENSION_TO_FOLDER.get(ext);
  }

  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const mimeExt = CONTENT_TYPE_TO_EXT.get(mime);
  if (mimeExt && EXTENSION_TO_FOLDER.has(mimeExt)) {
    return EXTENSION_TO_FOLDER.get(mimeExt);
  }

  if (mime.startsWith('image/')) return 'Imagenes';
  return 'Otros';
}

function repairMojibake(str) {
  if (!str) return '';
  // Detecta patrones típicos de UTF-8 decodificado como Latin-1 (ej. "EvaluaciÃ³n", "AÃ±o")
  if (/[ÃÂ][\x80-\xBF]/.test(str)) {
    try {
      const fixed = Buffer.from(str, 'latin1').toString('utf8');
      if (!fixed.includes('\uFFFD')) return fixed;
    } catch {
      // ignore
    }
  }
  return str;
}

export function parseFileNameFromContentDisposition(headerValue) {
  if (!headerValue) return '';

  const starMatch = headerValue.match(/filename\*\s*=\s*(?:UTF-8''|utf-8'')?([^;\r\n]+)/i);
  if (starMatch) {
    const cleaned = starMatch[1].trim().replace(/^["']|["']$/g, '');
    try {
      return repairMojibake(decodeURIComponent(cleaned));
    } catch {
      return repairMojibake(cleaned);
    }
  }

  const normalMatch = headerValue.match(/filename\s*=\s*"?([^";\r\n]+)"?/i);
  if (normalMatch) {
    return repairMojibake(normalMatch[1].trim());
  }

  return '';
}

export function inferFileNameFromUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const lastSegment = decodeURIComponent(parsed.pathname.split('/').filter(Boolean).pop() || '');
    if (
      lastSegment &&
      lastSegment.includes('.') &&
      !/^(descargar|download|archivo|recurso|ver|obtenerarchivorecurso|obtenerarchivoactividad)$/i.test(lastSegment)
    ) {
      return lastSegment;
    }
  } catch {
    // ignore
  }
  return '';
}

export function extractGoogleDriveFileId(urlStr) {
  if (!urlStr) return '';
  const m1 = urlStr.match(/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/i);
  if (m1) return m1[1];
  const m2 = urlStr.match(/drive\.google\.com\/open\?id=([a-zA-Z0-9_-]+)/i);
  if (m2) return m2[1];
  const m3 = urlStr.match(/drive\.google\.com\/uc\?[^#]*\bid=([a-zA-Z0-9_-]+)/i);
  if (m3) return m3[1];
  return '';
}

export function ensureExtension(fileName, contentType, elementoHint = '') {
  const existingExt = path.extname(fileName);
  if (existingExt && existingExt.length <= 10 && /^[.\w-]+$/.test(existingExt)) {
    return fileName;
  }

  const mime = String(contentType || '').split(';')[0].trim().toLowerCase();
  const mimeExt = CONTENT_TYPE_TO_EXT.get(mime);
  if (mimeExt) return `${fileName}${mimeExt}`;

  const hintMatch = String(elementoHint || '').match(/\(\.([a-z0-9]{2,5})\)/i);
  if (hintMatch) return `${fileName}.${hintMatch[1].toLowerCase()}`;
  if (/\bpdf\b/i.test(elementoHint)) return `${fileName}.pdf`;
  if (/\bpptx?\b|powerpoint/i.test(elementoHint)) return `${fileName}.pptx`;
  if (/\bdocx?\b|word/i.test(elementoHint)) return `${fileName}.docx`;
  if (/\bxlsx?\b|excel/i.test(elementoHint)) return `${fileName}.xlsx`;

  return fileName;
}

function isOpaqueFileName(name) {
  const base = path.basename(name, path.extname(name));
  // Ej: nombres tipo hash "FA8CCF01C6F817D6483486136434B6A2" o solo números "258767"
  return /^[A-Fa-f0-9_-]{20,}$/.test(base) || /^\d{4,}$/.test(base);
}

export function buildOrganizedPath({ courseName, sessionName, typeFolder, fileName }) {
  const safeCourse = sanitizeWindowsName(courseName, { maxLength: 60, fallback: 'Curso_Sin_Nombre' });
  const safeSession = sanitizeWindowsName(sessionName, { maxLength: 50, fallback: 'General' });
  const safeType = sanitizeWindowsName(typeFolder, { maxLength: 30, fallback: 'Otros' });
  const safeFile = sanitizeWindowsName(fileName, { maxLength: 90, fallback: 'recurso', preserveExtension: true });

  const targetDir = path.join(config.downloadDir, safeCourse, safeSession, safeType);
  fs.mkdirSync(targetDir, { recursive: true });

  let candidate = path.join(targetDir, safeFile);
  if (!fs.existsSync(candidate)) {
    return { targetDir, filePath: candidate, fileName: safeFile };
  }

  const ext = path.extname(safeFile);
  const base = ext ? safeFile.slice(0, -ext.length) : safeFile;
  let counter = 2;
  while (fs.existsSync(candidate)) {
    const numbered = `${base}_${counter}${ext}`;
    candidate = path.join(targetDir, numbered);
    counter += 1;
  }

  return { targetDir, filePath: candidate, fileName: path.basename(candidate) };
}

export function isProbablyExternalLink(urlStr) {
  if (!urlStr) return false;
  if (/^mailto:/i.test(urlStr)) return true;
  if (extractGoogleDriveFileId(urlStr)) return false; // Intentaremos descargarlo primero

  try {
    const parsed = new URL(urlStr, config.baseUrl);
    const sameHost = parsed.hostname === new URL(config.baseUrl).hostname;
    if (sameHost) return false;

    const ext = path.extname(parsed.pathname).toLowerCase();
    if (ext && EXTENSION_TO_FOLDER.has(ext) && ext !== '.url') {
      return false;
    }
    return true;
  } catch {
    return true;
  }
}

export function saveInternetShortcut({ courseName, sessionName, title, url }) {
  const baseName = sanitizeWindowsName(title || 'Enlace', { maxLength: 80, fallback: 'Enlace' });
  const fileName = baseName.toLowerCase().endsWith('.url') ? baseName : `${baseName}.url`;
  const { filePath, fileName: finalName } = buildOrganizedPath({
    courseName,
    sessionName,
    typeFolder: 'Enlaces',
    fileName,
  });

  const shortcutContent = `[InternetShortcut]\r\nURL=${url}\r\n`;
  fs.writeFileSync(filePath, shortcutContent, 'utf8');
  const stats = fs.statSync(filePath);

  return {
    localPath: filePath,
    fileName: finalName,
    type: 'Enlaces',
    sizeBytes: stats.size,
    isLink: true,
  };
}

export class SessionExpiredDownloadError extends Error {
  constructor(message = 'La sesión expiró al intentar descargar el recurso') {
    super(message);
    this.name = 'SessionExpiredDownloadError';
  }
}

async function tryFetchGoogleDrive(context, fileId) {
  const directUrl = `https://drive.google.com/uc?export=download&id=${encodeURIComponent(fileId)}`;
  let response = await context.request.get(directUrl, {
    failOnStatusCode: false,
    timeout: 90_000,
    maxRedirects: 10,
  });

  if (!response.ok()) return null;

  let headers = response.headers();
  let contentType = headers['content-type'] || '';
  let contentDisposition = headers['content-disposition'] || '';
  let body = await response.body();

  // Google Drive a veces devuelve página HTML de advertencia de antivirus para archivos grandes
  if (contentType.toLowerCase().includes('text/html') && !contentDisposition) {
    const html = body.toString('utf8');
    const confirmMatch = html.match(/name="confirm"\s+value="([^"]+)"/i) || html.match(/confirm=([0-9A-Za-z_-]+)/i);
    const uuidMatch = html.match(/name="uuid"\s+value="([^"]+)"/i);
    const actionMatch = html.match(/action="(https:\/\/drive\.usercontent\.google\.com\/download[^"]*)"/i);

    if (confirmMatch) {
      const confirmUrl = actionMatch
        ? `${actionMatch[1].replace(/&amp;/g, '&')}?id=${encodeURIComponent(fileId)}&export=download&confirm=${encodeURIComponent(confirmMatch[1])}${uuidMatch ? `&uuid=${encodeURIComponent(uuidMatch[1])}` : ''}`
        : `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=${encodeURIComponent(confirmMatch[1])}`;

      response = await context.request.get(confirmUrl, {
        failOnStatusCode: false,
        timeout: 90_000,
        maxRedirects: 10,
      });

      if (!response.ok()) return null;
      headers = response.headers();
      contentType = headers['content-type'] || '';
      contentDisposition = headers['content-disposition'] || '';
      body = await response.body();
    }
  }

  // Si sigue siendo HTML (ej. archivo privado / Google Docs / carpeta), devolvemos null para fallback a enlace .url
  if (contentType.toLowerCase().includes('text/html') && !contentDisposition) {
    return null;
  }

  return { body, contentType, contentDisposition, finalUrl: response.url() };
}

export async function downloadAuthenticatedResource(context, resource) {
  const url = resource.url;
  if (!url) {
    throw new Error(`El recurso "${resource.title || resource.id}" no tiene URL de descarga.`);
  }

  // 1) Enlace puro o correo electrónico
  if (resource.isLink || isProbablyExternalLink(url)) {
    return saveInternetShortcut({
      courseName: resource.course,
      sessionName: resource.session,
      title: resource.title || resource.fileName || 'Enlace',
      url,
    });
  }

  // 2) Enlace de archivo en Google Drive -> intentar descarga directa autenticada, fallback a .url
  const driveFileId = extractGoogleDriveFileId(url);
  if (driveFileId) {
    try {
      const driveRes = await tryFetchGoogleDrive(context, driveFileId);
      if (driveRes && driveRes.body.length > 0) {
        const headerName = parseFileNameFromContentDisposition(driveRes.contentDisposition);
        const preferredName = headerName && !isOpaqueFileName(headerName)
          ? headerName
          : (resource.title || headerName || `drive_${driveFileId}`);
        const nameWithExt = ensureExtension(preferredName, driveRes.contentType, resource.elementoHint);
        const typeFolder = classifyResourceType({
          fileName: nameWithExt,
          contentType: driveRes.contentType,
          isLink: false,
        });

        const { filePath, fileName: finalName } = buildOrganizedPath({
          courseName: resource.course,
          sessionName: resource.session,
          typeFolder,
          fileName: nameWithExt,
        });

        fs.writeFileSync(filePath, driveRes.body);
        return {
          localPath: filePath,
          fileName: finalName,
          type: typeFolder,
          sizeBytes: driveRes.body.length,
          isLink: false,
        };
      }
    } catch (err) {
      logger.warn(`No se pudo descargar directo desde Google Drive (${resource.title}); se guardará como enlace .url.`, err);
    }

    return saveInternetShortcut({
      courseName: resource.course,
      sessionName: resource.session,
      title: resource.title || 'Google_Drive_Enlace',
      url,
    });
  }

  // 3) Descarga directa autenticada (AcademicoMax UNC o archivo directo externo)
  const response = await context.request.get(url, {
    failOnStatusCode: false,
    timeout: 90_000,
    maxRedirects: 10,
  });

  const status = response.status();
  const finalUrl = typeof response.url === 'function' ? response.url() : '';
  const headers = response.headers();
  const contentType = headers['content-type'] || '';
  const contentDisposition = headers['content-disposition'] || '';

  const isSameHost = url.startsWith(config.baseUrl);
  if (
    isSameHost &&
    (status === 401 ||
      status === 403 ||
      /\/Acceso\/(AccesoInvalido|Login)/i.test(finalUrl) ||
      /accounts\.google\.com/i.test(finalUrl))
  ) {
    throw new SessionExpiredDownloadError(`HTTP ${status} o redirección a login al descargar ${url}`);
  }

  if (status < 200 || status >= 300) {
    // Si es un host externo que falló (ej. 403/404), guardar como enlace .url para no perderlo
    if (!isSameHost) {
      logger.warn(`Host externo respondió HTTP ${status} para ${url}; se guardará como enlace .url.`);
      return saveInternetShortcut({
        courseName: resource.course,
        sessionName: resource.session,
        title: resource.title || 'Enlace',
        url,
      });
    }
    throw new Error(`Error HTTP ${status} al descargar ${url}`);
  }

  const body = await response.body();

  // Detectar si el portal devolvió HTML de Acceso Invalido / Login en lugar del archivo
  if (contentType.toLowerCase().includes('text/html') && !contentDisposition) {
    const snippet = body.subarray(0, 32768).toString('utf8');
    if (
      isSameHost &&
      /Acceso\s*Invalido|Posiblemente\s*Su\s*Sesi[oó]n\s*Ha\s*Caducado|Usar\s*Correo\s*UNC|Acceder\s*Con\s*Su\s*Cuenta/i.test(
        snippet,
      )
    ) {
      throw new SessionExpiredDownloadError('El servidor devolvió la página de sesión caducada');
    }

    return saveInternetShortcut({
      courseName: resource.course,
      sessionName: resource.session,
      title: resource.title || resource.fileName || 'Enlace_Web',
      url,
    });
  }

  const headerName = parseFileNameFromContentDisposition(contentDisposition);
  const urlName = inferFileNameFromUrl(response.url() || url);

  // Si el servidor entrega un nombre hash feo (ej. FA8CCF01C6...pdf), preferimos el título del docente + extensión real
  let rawName = headerName || resource.fileName || urlName || resource.title || 'material';
  if (headerName && isOpaqueFileName(headerName) && resource.title) {
    const ext = path.extname(headerName);
    rawName = `${resource.title}${ext}`;
  }

  const nameWithExt = ensureExtension(rawName, contentType, resource.elementoHint);
  const typeFolder = classifyResourceType({ fileName: nameWithExt, contentType, isLink: false });

  const { filePath, fileName: finalName } = buildOrganizedPath({
    courseName: resource.course,
    sessionName: resource.session,
    typeFolder,
    fileName: nameWithExt,
  });

  fs.writeFileSync(filePath, body);

  return {
    localPath: filePath,
    fileName: finalName,
    type: typeFolder,
    sizeBytes: body.length,
    isLink: false,
  };
}
