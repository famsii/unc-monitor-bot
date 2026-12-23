import fs from 'node:fs';
import { chromium } from 'playwright';
import { config } from './config.js';
import { logger } from './logger.js';
import { generateFreshTotp } from './totp.js';

export class ManualReauthRequiredError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ManualReauthRequiredError';
  }
}

function normalizeStorageState(state) {
  if (state && Array.isArray(state.cookies)) {
    for (const c of state.cookies) {
      const lower = String(c.sameSite || '').trim().toLowerCase();
      if (lower === 'strict') c.sameSite = 'Strict';
      else if (lower === 'none') c.sameSite = 'None';
      else c.sameSite = 'Lax';
    }
  }
  return state;
}

function loadPortableStorageState() {
  if (config.storageStateB64) {
    try {
      const jsonStr = Buffer.from(config.storageStateB64, 'base64').toString('utf8');
      return { state: normalizeStorageState(JSON.parse(jsonStr)), source: 'env:STORAGE_STATE_B64', filePath: null };
    } catch (err) {
      throw new Error(`STORAGE_STATE_B64 no es un Base64/JSON válido: ${err.message}`);
    }
  }

  if (config.storageStateFile && fs.existsSync(config.storageStateFile)) {
    try {
      const raw = fs.readFileSync(config.storageStateFile, 'utf8');
      return { state: normalizeStorageState(JSON.parse(raw)), source: config.storageStateFile, filePath: config.storageStateFile };
    } catch (err) {
      throw new Error(`No se pudo leer STORAGE_STATE_FILE (${config.storageStateFile}): ${err.message}`);
    }
  }

  return null;
}

export async function launchPersistentBrowser({ headless = config.headless, forceProfile = false } = {}) {
  const portable = forceProfile ? null : loadPortableStorageState();

  const cleanHeadlessUserAgent =
    process.platform === 'linux'
      ? 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36'
      : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36';

  const commonContextOptions = {
    acceptDownloads: true,
    viewport: { width: 1366, height: 900 },
    locale: 'es-PE',
    timezoneId: config.timeZone,
    ...(headless ? { userAgent: cleanHeadlessUserAgent } : {}),
  };

  // Modo portable para VPS Linux / Docker / GitHub Actions (sin necesidad de copiar browser-profile)
  if (portable) {
    logger.info(`Usando sesión portable (${portable.source}).`);
    const launchOptions = {
      headless,
      ignoreDefaultArgs: ['--enable-automation'],
      args: [
        '--disable-blink-features=AutomationControlled',
        '--no-sandbox',
        '--disable-setuid-sandbox',
      ],
    };
    if (config.browserChannel && config.browserChannel.toLowerCase() !== 'chromium') {
      launchOptions.channel = config.browserChannel;
    }

    let browser;
    try {
      browser = await chromium.launch(launchOptions);
    } catch (err) {
      if (launchOptions.channel) {
        logger.warn(`No se pudo abrir canal "${launchOptions.channel}", probando Chromium por defecto...`, err);
        delete launchOptions.channel;
        browser = await chromium.launch(launchOptions);
      } else {
        throw err;
      }
    }

    let context;
    try {
      context = await browser.newContext({
        ...commonContextOptions,
        storageState: portable.state,
      });
    } catch (err) {
      await browser.close().catch(() => {});
      throw err;
    }

    const originalClose = context.close.bind(context);
    context._authSucceeded = false;
    context.close = async () => {
      try {
        if (portable.filePath && context._authSucceeded) {
          const updated = await context.storageState();
          const filtered = {
            cookies: (updated.cookies || []).filter((c) => /google\.com|unc\.edu\.pe/i.test(c.domain)),
            origins: (updated.origins || []).filter((o) => /google\.com|unc\.edu\.pe/i.test(o.origin)),
          };
          fs.writeFileSync(portable.filePath, JSON.stringify(filtered, null, 2), 'utf8');
        }
      } catch {
        // ignore save error during shutdown
      } finally {
        await originalClose().catch(() => {});
        await browser.close().catch(() => {});
      }
    };

    return context;
  }

  // Modo perfil persistente local (Windows / Linux con disco local)
  fs.mkdirSync(config.profileDir, { recursive: true });

  const launchOptions = {
    headless,
    ...commonContextOptions,
    ignoreDefaultArgs: ['--enable-automation'],
    args: [
      '--disable-blink-features=AutomationControlled',
      '--no-first-run',
      '--no-default-browser-check',
    ],
  };

  if (config.browserChannel && config.browserChannel.toLowerCase() !== 'chromium') {
    launchOptions.channel = config.browserChannel;
  }

  try {
    return await chromium.launchPersistentContext(config.profileDir, launchOptions);
  } catch (err) {
    if (launchOptions.channel) {
      logger.warn(`No se pudo abrir canal "${launchOptions.channel}", probando Chromium por defecto...`, err);
      delete launchOptions.channel;
      return await chromium.launchPersistentContext(config.profileDir, launchOptions);
    }
    throw err;
  }
}

/**
 * Cierra el popup de advertencia de cerrar sesión de Google UNC haciendo clic en CANCELAR
 * (nunca confirmar, para no destruir la sesión de Google).
 */
export async function dismissGoogleLogoutWarning(page) {
  try {
    const confirmBox = page.locator('.jconfirm-box, .jconfirm, .modal.in, .modal.show').filter({
      hasText: /Cerrar\s*(Su\s*)?Sesi[oó]n/i,
    });

    if ((await confirmBox.count()) > 0 && (await confirmBox.first().isVisible().catch(() => false))) {
      const cancelBtn = confirmBox.first().locator('button:has-text("Cancelar"), a:has-text("Cancelar"), .btn-red').first();
      if ((await cancelBtn.count()) > 0) {
        logger.info('Popup de advertencia de cerrar sesión Google detectado → clic en Cancelar.');
        await cancelBtn.click({ timeout: 5000 }).catch(() => {});
        await page.waitForTimeout(500);
        return true;
      }
    }
  } catch {
    // ignore
  }
  return false;
}

/**
 * Captura (si aparece) el popup inicial de actividades/avisos al iniciar sesión y lo cierra
 * para dejar la pantalla limpia.
 */
export async function captureAndDismissInitialPopups(page) {
  const captured = [];

  // Primero asegurarnos de cancelar cualquier popup de logout de Google
  await dismissGoogleLogoutWarning(page);

  try {
    const dialogs = page.locator('.jconfirm-box:visible, .modal.in:visible, .modal.show:visible, .ui-dialog:visible');
    const count = await dialogs.count();

    for (let i = 0; i < count; i += 1) {
      const dlg = dialogs.nth(i);
      if (!(await dlg.isVisible().catch(() => false))) continue;

      const text = (await dlg.innerText().catch(() => '')).trim();
      const html = await dlg.innerHTML().catch(() => '');

      if (/Cerrar\s*(Su\s*)?Sesi[oó]n/i.test(text)) {
        await dismissGoogleLogoutWarning(page);
        continue;
      }

      if (text) {
        captured.push({ text, html });
      }

      // Cerrar el popup (botón cerrar/aceptar/ok/x)
      const closeBtn = dlg.locator(
        'button:has-text("Cerrar"), button:has-text("Aceptar"), button:has-text("Entendido"), button:has-text("OK"), .close, .jconfirm-closeIcon, .ui-dialog-titlebar-close',
      ).first();

      if ((await closeBtn.count()) > 0 && (await closeBtn.isVisible().catch(() => false))) {
        await closeBtn.click({ timeout: 3000 }).catch(() => {});
        await page.waitForTimeout(400);
      } else {
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(300);
      }
    }
  } catch {
    // ignore
  }

  return captured;
}

export async function isSessionExpired(page) {
  const url = page.url();
  if (/\/Acceso\/AccesoInvalido/i.test(url) || /accounts\.google\.com/i.test(url)) {
    return true;
  }

  const normalizedUrl = url.replace(/\/+$/, '');
  if (normalizedUrl === config.baseUrl) {
    return true;
  }

  const hasLoginBtn = (await page.locator('a[href*="/Acceso/Login?providerName=Google"]').count()) > 0;
  if (hasLoginBtn) return true;

  const bodyText = await page.locator('body').innerText().catch(() => '');
  if (/Acceso\s*Invalido|Posiblemente\s*Su\s*Sesi[oó]n\s*Ha\s*Caducado/i.test(bodyText)) {
    return true;
  }

  return false;
}

function shortenUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`;
  } catch {
    return String(rawUrl || '').slice(0, 120);
  }
}

async function safeClick(locator, { timeout = 8000 } = {}) {
  await locator.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
  try {
    await locator.click({ timeout });
    return;
  } catch (err) {
    logger.warn(`Clic normal bloqueado (${String(err?.message || '').split('\n')[0]}). Reintentando con force...`);
  }
  try {
    await locator.click({ force: true, timeout: 4000 });
    return;
  } catch {
    // fallback to DOM click
  }
  await locator.evaluate((el) => el.click());
}

async function describeVisibleGoogleControls(page) {
  try {
    const info = await page.evaluate(() => {
      const heading = (document.querySelector('h1, [role="heading"]')?.textContent || '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 80);
      const buttons = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"], a[role="button"]'))
        .filter((el) => {
          const rect = el.getBoundingClientRect();
          const style = window.getComputedStyle(el);
          return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
        })
        .map((el) => (el.innerText || el.value || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .slice(0, 10);
      const bodySample = (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 160);
      return {
        title: (document.title || '').slice(0, 60),
        readyState: document.readyState,
        bodyLen: (document.body?.innerText || '').trim().length,
        htmlLen: (document.documentElement?.innerHTML || '').length,
        iframes: document.querySelectorAll('iframe').length,
        heading,
        buttons,
        bodySample,
      };
    });
    return `docTitle="${info.title}" | ready=${info.readyState} | bodyLen=${info.bodyLen} | htmlLen=${info.htmlLen} | iframes=${info.iframes} | título="${info.heading}" | botones=[${info.buttons.join(' | ')}] | texto="${info.bodySample}"`;
  } catch (err) {
    return `no se pudo inspeccionar controles (${String(err?.message || '').split('\n')[0]})`;
  }
}

async function handleGoogleOAuthStep(page) {
  const deadline = Date.now() + 75_000;
  let accountChooserClicks = 0;
  let passwordSubmitted = false;
  let emailSubmitted = false;
  let tryAnotherWayClicks = 0;
  let totpSelectionClicks = 0;
  let totpAttempts = 0;
  let consentFirstSeenAt = 0;
  let consentReloaded = false;
  let consentRestarted = false;

  while (Date.now() < deadline) {
    const currentUrl = page.url();

    if (currentUrl.startsWith(config.baseUrl) && !/\/Acceso\/(Login|AccesoInvalido)/i.test(currentUrl)) {
      return true;
    }

    if (/accounts\.google\.com/i.test(currentUrl)) {
      // 1. Campo TOTP (Google Authenticator - /challenge/totp)
      const totpInput = page.locator('input[name="totpPin"]:visible, #totpPin:visible').first();
      if ((await totpInput.count()) > 0) {
        if (!config.googleTotpSecret) {
          throw new ManualReauthRequiredError(
            'Google solicitó código de Authenticator (challenge/totp) y GOOGLE_TOTP_SECRET no está configurado. Ejecuta CONFIGURAR_2FA_NUBE.bat.',
          );
        }
        if (totpAttempts < 2) {
          const { code, remainingSec } = await generateFreshTotp(config.googleTotpSecret);
          totpAttempts += 1;
          logger.info(`Ingresando código TOTP de 6 dígitos en Google Authenticator (intento ${totpAttempts}, válido ${remainingSec}s)...`);
          await totpInput.fill(code);

          // Mantener marcado "No volver a preguntar en este dispositivo" si aparece
          const trustCheckbox = page.locator('input[type="checkbox"]:visible').first();
          if ((await trustCheckbox.count()) > 0) {
            const isChecked = await trustCheckbox.isChecked().catch(() => true);
            if (!isChecked) {
              await trustCheckbox.check().catch(() => {});
            }
          }

          const nextBtn = page
            .locator('#totpNext button, #totpNext, button:has-text("Siguiente"), button:has-text("Next")')
            .first();
          await nextBtn.click();
          await page.waitForTimeout(3500);
          continue;
        }
      }

      // 2. Campo de contraseña (/challenge/pwd) — revisar antes del selector de cuentas
      const passInput = page.locator('input[type="password"]:visible').first();
      if ((await passInput.count()) > 0) {
        if (!config.uncPass) {
          throw new ManualReauthRequiredError(
            'Google solicitó contraseña (challenge/pwd) y UNC_PASS está vacío. Renueva la sesión con RENOVAR_SESION_NUBE.bat o configura UNC_PASS.',
          );
        }
        if (!passwordSubmitted) {
          logger.info('Ingresando contraseña de respaldo en Google...');
          await passInput.fill(config.uncPass);
          await page
            .locator('#passwordNext button, #passwordNext, button:has-text("Siguiente"), button:has-text("Next")')
            .first()
            .click();
          passwordSubmitted = true;
          await page.waitForTimeout(3000);
          continue;
        }

        const pwdPageText = await page.locator('body').innerText().catch(() => '');
        if (/Contrase[ñn]a incorrecta|Wrong password/i.test(pwdPageText)) {
          throw new ManualReauthRequiredError(
            'Google rechazó la contraseña configurada en UNC_PASS. Actualiza UNC_PASS en .env y ejecuta RENOVAR_SESION_NUBE.bat.',
          );
        }
      }

      // 3. Campo de correo si Google pide escribirlo
      const emailInput = page.locator('input[type="email"]:visible').first();
      if ((await emailInput.count()) > 0) {
        if (!config.uncUser) {
          throw new ManualReauthRequiredError('Google pidió correo y UNC_USER no está configurado.');
        }
        if (!emailSubmitted) {
          logger.info(`Ingresando correo ${config.uncUser} en Google...`);
          await emailInput.fill(config.uncUser);
          await page
            .locator('#identifierNext button, #identifierNext, button:has-text("Siguiente"), button:has-text("Next")')
            .first()
            .click();
          emailSubmitted = true;
          await page.waitForTimeout(2500);
          continue;
        }
      }

      // 4. Pantalla de selección de método 2FA (/challenge/selection)
      const isSelectionPage =
        /\/challenge\/selection/i.test(currentUrl) ||
        (await page.locator('[data-challengetype]:visible').count()) > 0;
      if (isSelectionPage) {
        if (config.googleTotpSecret && totpSelectionClicks < 2) {
          // data-challengetype="6" es Google Authenticator (TOTP) en cualquier idioma
          const totpOption = page
            .locator(
              '[data-challengetype="6"]:visible, [data-action="selectchallenge"][data-challengetype="6"]:visible, li:has-text("Google Authenticator"):visible, li:has-text("Authenticator"):visible, li:has-text("autenticador"):visible, li:has-text("app de autenticación"):visible, li:has-text("aplicación de autenticación"):visible',
            )
            .first();

          if ((await totpOption.count()) > 0) {
            logger.info('Seleccionando Google Authenticator (TOTP) como método de verificación 2FA...');
            totpSelectionClicks += 1;
            await totpOption.click();
            await page.waitForTimeout(2500);
            continue;
          }

          const availableTypes = await page
            .locator('[data-challengetype]')
            .evaluateAll((els) => els.map((e) => e.getAttribute('data-challengetype')).filter(Boolean))
            .catch(() => []);
          throw new ManualReauthRequiredError(
            `Google Authenticator (TOTP) no aparece como opción en tu cuenta (métodos disponibles: ${availableTypes.join(', ') || 'ninguno'}). Activa "App de autenticación" en tu cuenta Google @unc.edu.pe.`,
          );
        }

        if (!config.googleTotpSecret) {
          throw new ManualReauthRequiredError(
            'Google pidió verificación 2FA (/challenge/selection) y GOOGLE_TOTP_SECRET no está configurado. Ejecuta CONFIGURAR_2FA_NUBE.bat para automatizarlo 24/7.',
          );
        }
      }

      // 5. Otros retos 2FA (skotp, dp, az, sk, pk, ootp, ipp, iap, bc, sms, etc.) -> cambiar a TOTP con "Probar otra manera"
      const isNonTotp2fa = /\/challenge\/(?!pwd\b|totp\b|selection\b)[a-z0-9_-]+/i.test(currentUrl);
      if (isNonTotp2fa) {
        if (!config.googleTotpSecret) {
          throw new ManualReauthRequiredError(
            `Google solicitó verificación 2FA (${shortenUrl(currentUrl)}) y GOOGLE_TOTP_SECRET no está configurado. Ejecuta CONFIGURAR_2FA_NUBE.bat para que el bot resuelva 2FA solo 24/7.`,
          );
        }

        if (tryAnotherWayClicks < 3) {
          const tryAnotherBtn = page
            .locator(
              'button:has-text("Probar otra manera"), button:has-text("Try another way"), button:has-text("Probar otro método"), button:has-text("Otra manera"), button:has-text("Más formas"), button:has-text("More ways"), a:has-text("Probar otra manera"), a:has-text("Try another way")',
            )
            .first();
          if ((await tryAnotherBtn.count()) > 0 && (await tryAnotherBtn.isVisible().catch(() => false))) {
            logger.info(`Reto 2FA detectado (${shortenUrl(currentUrl)}) → clic en "Probar otra manera" para usar TOTP...`);
            tryAnotherWayClicks += 1;
            await tryAnotherBtn.click();
            await page.waitForTimeout(2500);
            continue;
          }
        }
      }

      // 6. Botón "Continuar" / "Permitir" en pantalla de consentimiento OAuth o avisos post-login
      const isConsentPage = /\/signin\/oauth\/.*consent|\/o\/oauth2\/.*consent/i.test(currentUrl);
      const consentSelector = isConsentPage
        ? '#submit_approve_access button, #submit_approve_access, button:has-text("Continuar"), button:has-text("Continue"), button:has-text("Permitir"), button:has-text("Allow"), button:has-text("Aceptar"), button:has-text("Accept"), button:has-text("Confirmar"), button:has-text("Confirm"), [role="button"]:has-text("Continuar"), [role="button"]:has-text("Continue"), [role="button"]:has-text("Permitir"), [role="button"]:has-text("Allow"), input[type="submit"]'
        : 'button:has-text("Continuar"), button:has-text("Continue"), button:has-text("Permitir"), button:has-text("Allow"), [role="button"]:has-text("Continuar"), [role="button"]:has-text("Continue")';
      const continueBtn = page.locator(consentSelector).first();
      if ((await continueBtn.count()) > 0 && (await continueBtn.isVisible().catch(() => false))) {
        logger.info(`Confirmando pantalla de consentimiento OAuth de Google (${shortenUrl(currentUrl)})...`);
        await safeClick(continueBtn).catch((err) => {
          logger.warn(`No se pudo clicar botón de consentimiento: ${String(err?.message || '').split('\n')[0]}`);
        });
        await page.waitForTimeout(2000);
        continue;
      }

      if (isConsentPage) {
        if (!consentFirstSeenAt) consentFirstSeenAt = Date.now();
        const stuckMs = Date.now() - consentFirstSeenAt;
        const bodyText = await page.evaluate(() => (document.body?.innerText || '').trim()).catch(() => '');
        const bodyLen = bodyText.length;
        const isError400 = /Error\s*400|400\.\s*That.{0,3}s an error|Bad Request|malformed|solicitud no v[aá]lida/i.test(bodyText);

        if (isError400 && !consentRestarted) {
          consentRestarted = true;
          accountChooserClicks = 0;
          logger.warn(`Google devolvió Error 400 en ${shortenUrl(currentUrl)} tras 2FA → reiniciando flujo OAuth con sesión Google ya autenticada...`);
          await page.goto(`${config.baseUrl}/Acceso/Login?providerName=Google`, {
            waitUntil: 'domcontentloaded',
            timeout: 30_000,
          }).catch(() => {});
          await page.waitForTimeout(3000);
          continue;
        }

        if (bodyLen === 0 && stuckMs > 8000 && !consentReloaded) {
          consentReloaded = true;
          logger.warn(`Pantalla ${shortenUrl(currentUrl)} en blanco tras ${Math.round(stuckMs / 1000)}s → recargando página...`);
          await page.reload({ waitUntil: 'domcontentloaded', timeout: 20_000 }).catch(() => {});
          await page.waitForTimeout(2500);
          continue;
        }

        if (bodyLen === 0 && stuckMs > 18000 && !consentRestarted) {
          consentRestarted = true;
          logger.warn(`Pantalla ${shortenUrl(currentUrl)} sigue en blanco → reiniciando flujo OAuth con sesión Google ya autenticada...`);
          await page.goto(`${config.baseUrl}/Acceso/Login?providerName=Google`, {
            waitUntil: 'domcontentloaded',
            timeout: 30_000,
          }).catch(() => {});
          await page.waitForTimeout(3000);
          continue;
        }
      }

      // 7. Avisos post-login opcionales ("Ahora no" / "Not now" / "Omitir" en sugerencias de passkey o recuperación)
      if (!/\/challenge\/(pwd|totp|selection)/i.test(currentUrl)) {
        const skipBtn = page
          .locator('button:has-text("Ahora no"), button:has-text("Not now"), button:has-text("Omitir"), button:has-text("Skip"), [role="button"]:has-text("Ahora no"), [role="button"]:has-text("Not now")')
          .first();
        if ((await skipBtn.count()) > 0 && (await skipBtn.isVisible().catch(() => false))) {
          logger.info('Omitiendo aviso opcional post-login de Google...');
          await safeClick(skipBtn).catch(() => {});
          await page.waitForTimeout(2000);
          continue;
        }
      }

      // 8. Detectar captcha / bloqueo sin salida automática
      const pageText = await page.locator('body').innerText({ timeout: 5000 }).catch(() => '');
      if (/captcha|Escribe el texto que ves|Type the text you hear or see/i.test(pageText)) {
        throw new ManualReauthRequiredError('Google mostró un CAPTCHA de seguridad.');
      }
      if (
        !config.googleTotpSecret &&
        /Verificaci[oó]n en dos pasos|2-Step Verification|Confirma que eres t[uú]|Verify it'?s you/i.test(pageText)
      ) {
        throw new ManualReauthRequiredError(
          `Google solicitó verificación adicional (${shortenUrl(currentUrl)}). Configura GOOGLE_TOTP_SECRET con CONFIGURAR_2FA_NUBE.bat para automatizarlo.`,
        );
      }

      // 9. Selector de cuentas de Google (SOLO fuera de /challenge/ y máximo 2 intentos)
      const isChallengePage = /\/challenge\//i.test(currentUrl);
      if (!isChallengePage && accountChooserClicks < 2) {
        if (config.uncUser) {
          const exactAccount = page
            .locator(`li [data-identifier="${config.uncUser}"], li [data-email="${config.uncUser}"], [data-identifier="${config.uncUser}"]`)
            .first();
          if ((await exactAccount.count()) > 0 && (await exactAccount.isVisible().catch(() => false))) {
            logger.info(`Seleccionando cuenta Google institucional (${config.uncUser})...`);
            accountChooserClicks += 1;
            await safeClick(exactAccount);
            await page.waitForTimeout(2500);
            continue;
          }
        }

        const uncAccount = page
          .locator('li [data-identifier*="@unc.edu.pe"], li [data-email*="@unc.edu.pe"], li:has-text("@unc.edu.pe")')
          .first();
        if ((await uncAccount.count()) > 0 && (await uncAccount.isVisible().catch(() => false))) {
          logger.info('Seleccionando cuenta @unc.edu.pe en selector de Google...');
          accountChooserClicks += 1;
          await safeClick(uncAccount);
          await page.waitForTimeout(2500);
          continue;
        }
      }
    }

    await page.waitForTimeout(1000);
  }

  return page.url().startsWith(config.baseUrl) && !(await isSessionExpired(page));
}

export async function ensureAuthenticated(page, { forceReauth = false } = {}) {
  if (forceReauth) {
    logger.info('Modo forceReauth activo: limpiando cookies de academicomax.unc.edu.pe para probar re-autenticación completa con Google...');
    await page.context().clearCookies({ domain: 'academicomax.unc.edu.pe' }).catch(() => {});
  }

  logger.info(`Verificando sesión en ${config.sessionsUrl}...`);
  await page.goto(config.sessionsUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForTimeout(1200);

  // Cerrar popup de advertencia de cierre de sesión Google si apareció
  await dismissGoogleLogoutWarning(page);

  if (!(await isSessionExpired(page))) {
    const initialPopups = await captureAndDismissInitialPopups(page);
    page.context()._authSucceeded = true;
    logger.ok('Sesión activa en AcademicoMax UNC.');
    return { reauthenticated: false, initialPopups };
  }

  logger.warn('Sesión caducada o no iniciada. Iniciando re-autenticación automática vía Google UNC...');

  // 1. Si estamos en AccesoInvalido, primero cancelar popup de Google si existe y luego ir al home
  await dismissGoogleLogoutWarning(page);

  const accederBtn = page.locator('a:has-text("Acceder Con Su Cuenta"), a:has-text("Inicie Sesión")').first();
  if ((await accederBtn.count()) > 0 && (await accederBtn.isVisible().catch(() => false))) {
    await safeClick(accederBtn, { timeout: 5000 })
      .then(() => page.waitForLoadState('domcontentloaded', { timeout: 30_000 }).catch(() => {}))
      .catch(async () => {
        logger.warn('Botón "Acceder Con Su Cuenta" bloqueado → navegando directo al home.');
        await page.goto(`${config.baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
      });
  } else {
    await page.goto(`${config.baseUrl}/`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  }

  await page.waitForTimeout(800);
  await dismissGoogleLogoutWarning(page);
  await captureAndDismissInitialPopups(page);

  // 2. Clic en "Usar Correo UNC Institucional" (con fallback directo al endpoint OAuth si un popup intercepta el clic)
  const googleLoginBtn = page.locator('a[href*="/Acceso/Login?providerName=Google"], a:has-text("Usar Correo UNC Institucional")').first();
  if ((await googleLoginBtn.count()) > 0) {
    logger.info('Haciendo clic en "Usar Correo UNC Institucional"...');
    await safeClick(googleLoginBtn, { timeout: 5000 }).catch(async (err) => {
      logger.warn(
        `No se pudo clicar "Usar Correo UNC Institucional" (${String(err?.message || '').split('\n')[0]}) → navegando directo a /Acceso/Login?providerName=Google.`,
      );
      await page.goto(`${config.baseUrl}/Acceso/Login?providerName=Google`, {
        waitUntil: 'domcontentloaded',
        timeout: 60_000,
      });
    });
  } else {
    await page.goto(`${config.baseUrl}/Acceso/Login?providerName=Google`, {
      waitUntil: 'domcontentloaded',
      timeout: 60_000,
    });
  }

  const ok = await handleGoogleOAuthStep(page);
  if (!ok) {
    const diag = await describeVisibleGoogleControls(page);
    logger.warn(`Diagnóstico pantalla bloqueada: ${shortenUrl(page.url())} | ${diag}`);
    const heading = await page.locator('h1, [role="heading"]').first().innerText({ timeout: 5000 }).catch(() => '');
    const suffix = heading ? ` | título: ${heading.replace(/\s+/g, ' ').trim().slice(0, 80)}` : '';
    throw new ManualReauthRequiredError(`No se completó el login automático (pantalla: ${shortenUrl(page.url())}${suffix}).`);
  }

  // Asegurar que estamos en /Estudiante/SesionesClases
  if (!/\/Estudiante\/SesionesClases/i.test(page.url())) {
    await page.goto(config.sessionsUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  }
  await page.waitForTimeout(1500);

  if (await isSessionExpired(page)) {
    throw new ManualReauthRequiredError('Después del flujo OAuth el portal siguió mostrando Acceso Invalido.');
  }

  const initialPopups = await captureAndDismissInitialPopups(page);
  page.context()._authSucceeded = true;
  logger.ok('Re-autenticación completada correctamente.');
  return { reauthenticated: true, initialPopups };
}
