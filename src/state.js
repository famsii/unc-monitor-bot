import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { logger } from './logger.js';

function createEmptyState() {
  return {
    version: 1,
    initialized: false,
    initializedAt: null,
    lastRunAt: null,
    lastAuthAlertAt: null,
    lastHeartbeatAt: null,
    lastFailureAlertAt: null,
    lastFailureReason: null,
    tasks: {},
    materials: {},
  };
}

export function loadState() {
  if (!fs.existsSync(config.stateFile)) {
    return createEmptyState();
  }

  try {
    const raw = fs.readFileSync(config.stateFile, 'utf8');
    const parsed = JSON.parse(raw);
    return {
      ...createEmptyState(),
      ...parsed,
      tasks: parsed.tasks && typeof parsed.tasks === 'object' ? parsed.tasks : {},
      materials: parsed.materials && typeof parsed.materials === 'object' ? parsed.materials : {},
    };
  } catch (err) {
    logger.warn('No se pudo leer state.json; se creará una copia de respaldo y se reiniciará estado.', err);
    try {
      fs.copyFileSync(config.stateFile, `${config.stateFile}.bak-${Date.now()}`);
    } catch {
      // ignore backup error
    }
    return createEmptyState();
  }
}

export function saveState(state) {
  const dir = path.dirname(config.stateFile);
  fs.mkdirSync(dir, { recursive: true });
  const tempFile = `${config.stateFile}.tmp`;
  fs.writeFileSync(tempFile, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tempFile, config.stateFile);
}

export function hasTask(state, taskId) {
  return Boolean(state.tasks[taskId]);
}

export function recordTask(state, task) {
  state.tasks[task.id] = {
    id: task.id,
    course: task.course,
    title: task.title,
    details: task.details || '',
    dueDate: task.dueDate || '',
    url: task.url || '',
    firstSeenAt: state.tasks[task.id]?.firstSeenAt || new Date().toISOString(),
  };
}

export function hasMaterial(state, materialId) {
  return Boolean(state.materials[materialId]);
}

export function recordMaterial(state, material, extra = {}) {
  state.materials[material.id] = {
    id: material.id,
    course: material.course,
    session: material.session,
    type: extra.type || material.type || 'Otros',
    title: material.title || '',
    fileName: extra.fileName || material.fileName || '',
    url: material.url || '',
    localPath: extra.localPath || '',
    sizeBytes: extra.sizeBytes ?? null,
    isLink: Boolean(extra.isLink ?? material.isLink),
    sentToTelegram: Boolean(extra.sentToTelegram),
    recordedAt: state.materials[material.id]?.recordedAt || new Date().toISOString(),
  };
}
