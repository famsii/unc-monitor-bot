import fs from 'node:fs';
import path from 'node:path';
import { config, PROJECT_ROOT, validateConfig } from './config.js';
import { logger } from './logger.js';
import {
  loadState,
  saveState,
  hasTask,
  recordTask,
  hasMaterial,
  recordMaterial,
} from './state.js';
import { createHttpContextFromStorageState } from './httpClient.js';
import { scrapePortal } from './scraper.js';
import {
  downloadAuthenticatedResource,
  SessionExpiredDownloadError,
} from './files.js';
import {
  sendTaskAlert,
  sendBatchSummary,
  sendMaterialToTelegram,
  sendAuthExpiredWarning,
  sendHeartbeat,
  sendFailureAlert,
  sleep,
} from './telegram.js';

const RUN_ONCE = process.argv.includes('--once');
const HTTP_ONLY = process.argv.includes('--http-only');
const FORCE_REAUTH =
  process.argv.includes('--force-reauth') ||
  ['1', 'true', 'yes'].includes(String(process.env.FORCE_REAUTH || '').trim().toLowerCase());
const AUTH_ALERT_COOLDOWN_MS = 6 * 60 * 60 * 1000; // Evita repetir alerta de login manual cada 15 min
const AUTH_OK_MARKER = path.join(PROJECT_ROOT, '.auth-ok');
const NEEDS_BROWSER_MARKER = path.join(PROJECT_ROOT, '.needs-browser-reauth');
const SESSION_UPDATED_MARKER = path.join(PROJECT_ROOT, '.session-updated');
const FAILURE_ALERT_SENT_MARKER = path.join(PROJECT_ROOT, '.failure-alert-sent');

function removeFileQuietly(filePath) {
  try {
    if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
  } catch {
    // ignore
  }
}

async function maybeSendHeartbeat({ state, coursesCount, mode }) {
  if (config.heartbeatIntervalHours <= 0) {
    if (state.lastFailureReason || state.lastFailureAlertAt) {
      state.lastFailureReason = null;
      state.lastFailureAlertAt = null;
      saveState(state);
    }
    return;
  }

  const intervalMs = config.heartbeatIntervalHours * 60 * 60 * 1000;
  const lastHb = state.lastHeartbeatAt ? new Date(state.lastHeartbeatAt).getTime() : 0;
  const recoveredFromError = Boolean(state.lastFailureReason);

  if (!recoveredFromError && Date.now() - lastHb < intervalMs) {
    return;
  }

  try {
    await sendHeartbeat({
      coursesCount,
      mode,
      tasksTotal: Object.keys(state.tasks || {}).length,
      materialsTotal: Object.keys(state.materials || {}).length,
      recoveredFromError,
    });
    state.lastHeartbeatAt = new Date().toISOString();
    state.lastFailureReason = null;
    state.lastFailureAlertAt = null;
    saveState(state);
    logger.ok(`Reporte de estado activo enviado a Telegram (cada ${config.heartbeatIntervalHours}h).`);
  } catch (err) {
    logger.warn('No se pudo enviar el reporte periódico (heartbeat) a Telegram', err);
  }
}

async function processScrapedResults({ state, isInitialCleanSync, scraped, context, reauthCallback, mode = 'navegador' }) {
  const newTasks = scraped.tasks.filter((t) => !hasTask(state, t.id));
  const newMaterials = scraped.materials.filter((m) => !hasMaterial(state, m.id));

  logger.info(
    `Resumen de escaneo: ${scraped.coursesCount} curso(s) | ${newTasks.length} tarea(s) nueva(s) | ${newMaterials.length} material(es) nuevo(s).`,
  );

  // =========================================================================
  // MODO INICIAL LIMPIO: registrar historial existente sin spammear Telegram
  // =========================================================================
  if (isInitialCleanSync) {
    for (const task of newTasks) {
      recordTask(state, task);
    }

    for (const material of newMaterials) {
      if (config.initialSyncDownloadFiles) {
        try {
          const downloaded = await downloadAuthenticatedResource(context, material);
          recordMaterial(state, material, { ...downloaded, sentToTelegram: false });
        } catch (err) {
          logger.warn(`No se pudo descargar durante sync inicial: ${material.title}`, err);
          recordMaterial(state, material, { sentToTelegram: false });
        }
      } else {
        recordMaterial(state, material, { sentToTelegram: false });
      }
    }

    state.initialized = true;
    state.initializedAt = new Date().toISOString();
    state.lastRunAt = new Date().toISOString();
    saveState(state);

    logger.ok(
      `Estado inicial guardado en state.json (${newTasks.length} tareas y ${newMaterials.length} materiales registrados). Desde el próximo ciclo se enviará todo lo nuevo por Telegram.`,
    );
    return;
  }

  // =========================================================================
  // REVISIÓN NORMAL: descargar novedades y notificar por Telegram
  // =========================================================================
  const totalNewItems = newTasks.length + newMaterials.length;

  if (totalNewItems === 0) {
    state.lastRunAt = new Date().toISOString();
    saveState(state);
    logger.ok('Sin novedades en esta revisión.');
    return;
  }

  // Si hay múltiples archivos (o múltiples novedades), enviar primero un resumen breve
  if (newMaterials.length > 1 || totalNewItems > 2) {
    await sendBatchSummary({ newTasks, newMaterials });
    await sleep(config.telegramSendDelayMs);
  }

  // 1) Alertas de tareas nuevas
  for (const task of newTasks) {
    try {
      await sendTaskAlert(task);
      recordTask(state, task);
      saveState(state);
      logger.ok(`Alerta de tarea enviada: [${task.course}] ${task.title}`);
      await sleep(config.telegramSendDelayMs);
    } catch (err) {
      logger.error(`No se pudo enviar alerta de tarea "${task.title}"`, err);
    }
  }

  // 2) Descarga ordenada y envío de materiales nuevos
  for (const material of newMaterials) {
    try {
      let downloaded;
      try {
        downloaded = await downloadAuthenticatedResource(context, material);
      } catch (err) {
        if (err instanceof SessionExpiredDownloadError && reauthCallback) {
          logger.warn('Cookie expirada al descargar archivo. Re-autenticando y reintentando descarga...');
          await reauthCallback();
          downloaded = await downloadAuthenticatedResource(context, material);
        } else {
          throw err;
        }
      }

      const enriched = {
        ...material,
        ...downloaded,
      };

      logger.ok(`Material guardado: ${enriched.localPath}`);
      await sendMaterialToTelegram(enriched);

      recordMaterial(state, material, { ...downloaded, sentToTelegram: true });
      saveState(state);
      logger.ok(`Material enviado a Telegram: ${enriched.fileName}`);
      await sleep(config.telegramSendDelayMs);
    } catch (err) {
      if (err instanceof SessionExpiredDownloadError && !reauthCallback) {
        throw err;
      }
      logger.error(`Error procesando material "${material.title}" (${material.course})`, err);
    }
  }

  state.lastRunAt = new Date().toISOString();
  saveState(state);

  await maybeSendHeartbeat({ state, coursesCount: scraped.coursesCount, mode });
}

async function executeHttpOnlyCycle() {
  const state = loadState();
  const isInitialCleanSync = !state.initialized;

  removeFileQuietly(AUTH_OK_MARKER);
  removeFileQuietly(NEEDS_BROWSER_MARKER);
  removeFileQuietly(SESSION_UPDATED_MARKER);
  removeFileQuietly(FAILURE_ALERT_SENT_MARKER);

  if (FORCE_REAUTH) {
    logger.info('FORCE_REAUTH=true → delegando al navegador para probar re-autenticación completa.');
    fs.writeFileSync(NEEDS_BROWSER_MARKER, 'force_reauth', 'utf8');
    return;
  }

  if (!config.storageStateFile || !fs.existsSync(config.storageStateFile)) {
    logger.warn('No existe storage-state.json para modo HTTP rápido → delegando al navegador.');
    fs.writeFileSync(NEEDS_BROWSER_MARKER, 'missing_storage_state', 'utf8');
    return;
  }

  logger.info('Modo rápido HTTP-only: verificando sesión activa sin abrir Chromium...');
  const httpContext = createHttpContextFromStorageState(config.storageStateFile);

  try {
    const scraped = await scrapePortal({ context: () => httpContext });
    state.lastAuthAlertAt = null;
    await processScrapedResults({
      state,
      isInitialCleanSync,
      scraped,
      context: httpContext,
      reauthCallback: null,
      mode: 'HTTP rápido',
    });

    if (httpContext.saveIfChanged()) {
      fs.writeFileSync(SESSION_UPDATED_MARKER, new Date().toISOString(), 'utf8');
    }
    fs.writeFileSync(AUTH_OK_MARKER, new Date().toISOString(), 'utf8');
    logger.ok('Revisión rápida HTTP completada sin necesidad de Chromium.');
  } catch (err) {
    if (err.message === 'SESSION_EXPIRED' || err instanceof SessionExpiredDownloadError) {
      logger.warn('Sesión ASP.NET caducada en modo HTTP rápido → activando paso de re-autenticación con navegador.');
      fs.writeFileSync(NEEDS_BROWSER_MARKER, err.message || 'SESSION_EXPIRED', 'utf8');
      return;
    }
    throw err;
  }
}

async function executeCheckCycle() {
  if (HTTP_ONLY) {
    return executeHttpOnlyCycle();
  }

  const {
    launchPersistentBrowser,
    ensureAuthenticated,
    ManualReauthRequiredError,
  } = await import('./browser.js');

  const state = loadState();
  const isInitialCleanSync = !state.initialized;

  removeFileQuietly(AUTH_OK_MARKER);
  removeFileQuietly(FAILURE_ALERT_SENT_MARKER);

  if (isInitialCleanSync) {
    logger.info('Primera ejecución detectada (modo inicial limpio): se registrará el estado actual sin enviar alertas antiguas a Telegram.');
  }

  const context = await launchPersistentBrowser({ headless: config.headless });
  const page = context.pages()[0] || (await context.newPage());

  try {
    await ensureAuthenticated(page, { forceReauth: FORCE_REAUTH });
    state.lastAuthAlertAt = null;
    try {
      fs.writeFileSync(AUTH_OK_MARKER, new Date().toISOString(), 'utf8');
    } catch {
      // ignore
    }

    let scraped;
    try {
      scraped = await scrapePortal(page);
    } catch (err) {
      if (err.message === 'SESSION_EXPIRED') {
        logger.warn('La sesión expiró a mitad de la revisión. Re-autenticando y reintentando...');
        await ensureAuthenticated(page);
        scraped = await scrapePortal(page);
      } else {
        throw err;
      }
    }

    await processScrapedResults({
      state,
      isInitialCleanSync,
      scraped,
      context,
      reauthCallback: () => ensureAuthenticated(page),
      mode: 'navegador',
    });
  } catch (err) {
    if (err instanceof ManualReauthRequiredError) {
      logger.error('Se requiere iniciar sesión manualmente en AcademicoMax UNC.', err);
      const lastAlert = state.lastAuthAlertAt ? new Date(state.lastAuthAlertAt).getTime() : 0;
      if (Date.now() - lastAlert > AUTH_ALERT_COOLDOWN_MS) {
        try {
          await sendAuthExpiredWarning(err.message);
          state.lastAuthAlertAt = new Date().toISOString();
          state.lastFailureReason = String(err.message || 'ManualReauthRequiredError').slice(0, 300);
          saveState(state);
          fs.writeFileSync(FAILURE_ALERT_SENT_MARKER, new Date().toISOString(), 'utf8');
        } catch (tgErr) {
          logger.error('Tampoco se pudo enviar el aviso de sesión expirada a Telegram', tgErr);
        }
      }
      return;
    }

    throw err;
  } finally {
    await context.close();
  }
}

async function main() {
  validateConfig({ requireTelegram: true });

  logger.info('==============================================================');
  logger.info('Iniciando UNC AcademicoMax Monitor Bot');
  logger.info(`Intervalo de revisión: cada ${config.checkIntervalMinutes} minuto(s)`);
  logger.info(`Carpeta de descargas: ${config.downloadDir}`);
  logger.info(
    `Modo: ${HTTP_ONLY ? 'HTTP rápido (sin navegador)' : `${config.headless ? 'headless (oculto)' : 'visible'} | canal: ${config.browserChannel || 'chromium'}`}`,
  );
  logger.info('==============================================================');

  let stopping = false;
  const handleSignal = (sig) => {
    logger.warn(`Señal ${sig} recibida. Deteniendo bot limpiamente...`);
    stopping = true;
    process.exit(0);
  };
  process.on('SIGINT', handleSignal);
  process.on('SIGTERM', handleSignal);

  while (!stopping) {
    const startedAt = Date.now();
    try {
      await executeCheckCycle();
    } catch (err) {
      logger.error('Error inesperado durante el ciclo de revisión (el bot continuará en el próximo ciclo)', err);
      try {
        const state = loadState();
        const cooldownMs = Math.max(1, config.heartbeatIntervalHours || 6) * 60 * 60 * 1000;
        const lastFailAlert = state.lastFailureAlertAt ? new Date(state.lastFailureAlertAt).getTime() : 0;
        if (Date.now() - lastFailAlert >= cooldownMs) {
          const runUrl =
            process.env.GITHUB_SERVER_URL && process.env.GITHUB_REPOSITORY && process.env.GITHUB_RUN_ID
              ? `${process.env.GITHUB_SERVER_URL}/${process.env.GITHUB_REPOSITORY}/actions/runs/${process.env.GITHUB_RUN_ID}`
              : '';
          await sendFailureAlert({ reason: err?.message || String(err), runUrl });
          state.lastFailureAlertAt = new Date().toISOString();
          state.lastFailureReason = String(err?.message || err).slice(0, 300);
          saveState(state);
          fs.writeFileSync(FAILURE_ALERT_SENT_MARKER, new Date().toISOString(), 'utf8');
        }
      } catch (alertErr) {
        logger.warn('No se pudo enviar la alerta de fallo a Telegram', alertErr);
      }
      if (RUN_ONCE) {
        process.exitCode = 1;
      }
    }

    if (RUN_ONCE) {
      logger.info('Modo --once finalizado.');
      break;
    }

    const elapsedMs = Date.now() - startedAt;
    const intervalMs = config.checkIntervalMinutes * 60 * 1000;
    const waitMs = Math.max(5000, intervalMs - elapsedMs);
    const nextRunDate = new Date(Date.now() + waitMs);
    logger.info(`Próxima revisión programada aprox. a las ${nextRunDate.toLocaleTimeString('es-PE', { timeZone: config.timeZone })}.`);
    await sleep(waitMs);
  }
}

main().catch((err) => {
  logger.error('Error fatal al iniciar el bot', err);
  process.exit(1);
});
