import { validateConfig } from '../config.js';
import { logger } from '../logger.js';
import { sendMessage } from '../telegram.js';

async function main() {
  validateConfig({ requireTelegram: true });
  logger.info('Enviando mensaje de prueba a Telegram...');
  await sendMessage(
    '✅ <b>Conexión exitosa con UNC Monitor Bot</b>\n\nTu bot está listo para enviarte alertas de tareas y materiales de AcademicoMax UNC.',
  );
  logger.ok('Mensaje de prueba enviado correctamente. Revisa tu chat de Telegram.');
}

main().catch((err) => {
  logger.error('Error al probar Telegram', err);
  process.exit(1);
});
