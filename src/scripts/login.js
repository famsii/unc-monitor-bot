import { config } from '../config.js';
import { logger } from '../logger.js';
import {
  launchPersistentBrowser,
  isSessionExpired,
  dismissGoogleLogoutWarning,
} from '../browser.js';

async function main() {
  logger.info('Abriendo Chrome con perfil persistente para iniciar sesión en AcademicoMax UNC...');
  logger.info(`Perfil guardado en: ${config.profileDir}`);

  const context = await launchPersistentBrowser({ headless: false, forceProfile: true });
  const page = context.pages()[0] || (await context.newPage());

  try {
    await page.goto(config.sessionsUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
    await page.waitForTimeout(1500);
    await dismissGoogleLogoutWarning(page);

    if (await isSessionExpired(page)) {
      await page.goto(`${config.baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      console.log('\n==============================================================');
      console.log('1. Haz clic en "Usar Correo UNC Institucional".');
      console.log('2. Inicia sesión con tu correo @unc.edu.pe (completa 2FA si te pide).');
      console.log('3. Espera a que cargue "Mis Cursos (Activos)" en SesionesClases.');
      console.log('   Esta ventana se cerrará sola al confirmar la sesión.');
      console.log('==============================================================\n');
    }

    const deadline = Date.now() + 5 * 60 * 1000;
    let loggedIn = false;

    while (Date.now() < deadline) {
      if (page.isClosed()) {
        throw new Error('Cerraste la ventana antes de completar el inicio de sesión.');
      }

      const url = page.url();
      if (url.startsWith(config.baseUrl) && !(await isSessionExpired(page))) {
        if (!/\/Estudiante\/SesionesClases/i.test(url)) {
          await page.goto(config.sessionsUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
          await page.waitForTimeout(1200);
        }
        if (!(await isSessionExpired(page))) {
          loggedIn = true;
          break;
        }
      }

      await page.waitForTimeout(1500);
    }

    if (!loggedIn) {
      throw new Error('Tiempo de espera agotado (5 min). Vuelve a ejecutar `npm run login`.');
    }

    // Dar tiempo a Chrome para persistir cookies en disco
    await page.waitForTimeout(2000);
    logger.ok('¡Sesión iniciada y guardada correctamente en browser-profile!');
    logger.info('Siguiente paso: ejecuta `npm run inspect` para capturar la estructura exacta de tus cursos.');
  } finally {
    await context.close();
  }
}

main().catch((err) => {
  logger.error('Error durante el login inicial', err);
  process.exit(1);
});
