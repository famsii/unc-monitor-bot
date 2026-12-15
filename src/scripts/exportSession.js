import fs from 'node:fs';
import path from 'node:path';
import { PROJECT_ROOT } from '../config.js';
import { logger } from '../logger.js';
import { launchPersistentBrowser, ensureAuthenticated } from '../browser.js';

async function main() {
  logger.info('Exportando sesión portable de Google UNC desde browser-profile...');
  const context = await launchPersistentBrowser({ headless: true, forceProfile: true });
  const page = context.pages()[0] || (await context.newPage());

  try {
    await ensureAuthenticated(page);
    const fullState = await context.storageState();

    const filtered = {
      cookies: (fullState.cookies || []).filter((c) => /google\.com|unc\.edu\.pe/i.test(c.domain)),
      origins: (fullState.origins || []).filter((o) => /google\.com|unc\.edu\.pe/i.test(o.origin)),
    };

    const jsonText = JSON.stringify(filtered, null, 2);
    const b64Text = Buffer.from(jsonText, 'utf8').toString('base64');

    const jsonPath = path.join(PROJECT_ROOT, 'storage-state.json');
    const b64Path = path.join(PROJECT_ROOT, 'storage-state.b64.txt');

    fs.writeFileSync(jsonPath, jsonText, 'utf8');
    fs.writeFileSync(b64Path, b64Text, 'utf8');

    logger.ok(`Sesión portable exportada (${filtered.cookies.length} cookies, ${jsonText.length} bytes):`);
    logger.info(`  • Para VPS Linux (Docker / PM2): ${jsonPath}`);
    logger.info(`  • Para GitHub Actions (Secret STORAGE_STATE_B64): ${b64Path}`);
    logger.warn('IMPORTANTE: Estos archivos contienen tu sesión de Google UNC. ¡Nunca los subas a un repositorio público!');
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  logger.error('Error al exportar sesión portable', err);
  process.exit(1);
});
