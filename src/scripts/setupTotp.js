import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { spawnSync } from 'node:child_process';
import { generateTotp, normalizeTotpSecret } from '../totp.js';
import { sendMessage } from '../telegram.js';

const REPO = 'famsii/unc-monitor-bot';

async function main() {
  const rl = readline.createInterface({ input, output });

  try {
    console.log('====================================================================');
    console.log('  UNC Monitor Bot - Configurar 2FA Automático (Google Authenticator)');
    console.log('====================================================================\n');
    console.log('Con esto el bot podrá pasar Google 2FA SOLO 24/7 (sin volver a');
    console.log('pedirte renovar la sesión cada vez que expire).\n');
    console.log('PASO 1: Abre en tu navegador (con tu cuenta @unc.edu.pe):');
    console.log('  https://myaccount.google.com/two-step-verification/authenticator\n');
    console.log('PASO 2: Haz clic en "+ Configurar autenticador" (o "Cambiar app")');
    console.log('        → clic en "¿No puedes escanearlo?" ("Can\'t scan it?")');
    console.log('        → copia la CLAVE DE CONFIGURACIÓN (letras y números, ej: jbsw y3dp ...)\n');
    console.log('        (Opcional: también puedes escanear el mismo QR en tu celular.)\n');

    let cleaned = '';
    while (true) {
      const raw = await rl.question('PASO 3: Pega aquí la clave Base32 y presiona Enter: ');
      cleaned = normalizeTotpSecret(raw);
      try {
        const { code, remainingSec } = generateTotp(cleaned);
        console.log(`\n✓ Clave Base32 válida.`);
        console.log(`→ Código actual de 6 dígitos: ${code}  (válido por ${remainingSec}s)`);
        console.log('  Si Google aún te pide verificar la app, ingresa ese código de 6 dígitos en Google');
        console.log('  y haz clic en "Verificar" antes de continuar aquí.\n');
        break;
      } catch (err) {
        console.log(`\n✗ Clave inválida: ${err.message}`);
        console.log('  Asegúrate de copiar solo la clave de texto (letras A-Z y números 2-7).\n');
      }
    }

    const ready = await rl.question('¿Ya terminaste de activar el autenticador en Google? [S/n]: ');
    if (ready.trim().toLowerCase() === 'n') {
      const { code, remainingSec } = generateTotp(cleaned);
      console.log(`Código actualizado: ${code} (válido ${remainingSec}s). Termínalo en Google y presiona Enter...`);
      await rl.question('Presiona Enter cuando ya aparezca guardado en Google...');
    }

    console.log('\n[1/3] Subiendo Secret encriptado GOOGLE_TOTP_SECRET a GitHub...');
    const setRes = spawnSync('gh', ['secret', 'set', 'GOOGLE_TOTP_SECRET', '--repo', REPO], {
      input: cleaned,
      encoding: 'utf8',
      stdio: ['pipe', 'inherit', 'inherit'],
    });
    if (setRes.status !== 0) {
      throw new Error('No se pudo guardar GOOGLE_TOTP_SECRET en GitHub (verifica `gh auth status`).');
    }
    console.log('✓ Secret GOOGLE_TOTP_SECRET guardado en GitHub.');

    console.log('\n[2/3] Lanzando prueba real de re-autenticación automática (Google + Pass + 2FA) en la nube...');
    const runRes = spawnSync(
      'gh',
      ['workflow', 'run', 'monitor.yml', '--repo', REPO, '-f', 'force_reauth=true'],
      { stdio: 'inherit' },
    );
    if (runRes.status !== 0) {
      throw new Error('No se pudo lanzar workflow monitor.yml en GitHub Actions.');
    }

    await new Promise((r) => setTimeout(r, 5000));
    const listRes = spawnSync(
      'gh',
      ['run', 'list', '--repo', REPO, '--limit', '1', '--json', 'databaseId', '--jq', '.[0].databaseId'],
      { encoding: 'utf8' },
    );
    const runId = (listRes.stdout || '').trim();
    if (runId) {
      console.log(`Ejecución en la nube ID: ${runId}`);
      const watchRes = spawnSync('gh', ['run', 'watch', runId, '--repo', REPO, '--exit-status'], {
        stdio: 'inherit',
      });
      if (watchRes.status !== 0) {
        throw new Error(`La prueba en GitHub Actions falló (run ${runId}).`);
      }

      const logRes = spawnSync('gh', ['run', 'view', runId, '--repo', REPO, '--log'], {
        encoding: 'utf8',
        maxBuffer: 10 * 1024 * 1024,
      });
      const logOut = logRes.stdout || '';
      if (/Re-autenticación completada correctamente/i.test(logOut)) {
        console.log('\n[3/3] ✓ ¡VERIFICADO! El bot se re-autenticó solo con Google + 2FA TOTP en la nube.');
        await sendMessage(
          '✅ <b>2FA Automático (TOTP) activado y verificado en la nube</b>\n\nEl bot ya superó la prueba de re-autenticación completa con Google UNC sin intervención manual. Ahora funcionará 24/7 sin pedirte renovar sesión.',
        ).catch(() => {});
      } else if (/Se requiere iniciar sesión manualmente/i.test(logOut)) {
        console.log('\n⚠️ La corrida terminó pero no logró completar la re-autenticación automática.');
        console.log('Revisa los logs con: gh run view ' + runId + ' --repo ' + REPO + ' --log');
        process.exitCode = 1;
      } else {
        console.log('\n[3/3] Corrida finalizada en verde. Revisa el resultado en GitHub Actions.');
      }
    }
  } finally {
    rl.close();
  }
}

main().catch((err) => {
  console.error('\nError:', err.message);
  process.exit(1);
});
