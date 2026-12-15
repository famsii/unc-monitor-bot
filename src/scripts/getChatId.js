import { config } from '../config.js';
import { logger } from '../logger.js';

async function main() {
  if (!config.telegramBotToken) {
    logger.error('Primero coloca TELEGRAM_BOT_TOKEN en tu archivo .env');
    process.exit(1);
  }

  logger.info('Consultando últimos mensajes recibidos por tu bot (getUpdates)...');
  const url = `https://api.telegram.org/bot${config.telegramBotToken}/getUpdates`;
  const res = await fetch(url);
  const data = await res.json();

  if (!data.ok) {
    logger.error(`Error de Telegram API: ${data.description}`);
    process.exit(1);
  }

  const chats = new Map();
  for (const update of data.result || []) {
    const msg = update.message || update.channel_post || update.edited_message;
    if (!msg?.chat) continue;
    chats.set(String(msg.chat.id), {
      id: msg.chat.id,
      type: msg.chat.type,
      title: msg.chat.title || [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(' ') || msg.chat.username || 'Sin nombre',
      username: msg.chat.username || '',
      lastText: msg.text || '',
    });
  }

  if (chats.size === 0) {
    console.log('\nNo se encontraron mensajes recientes.');
    console.log('1. Abre Telegram, busca tu bot y envíale el mensaje /start');
    console.log('2. Vuelve a ejecutar: npm run get-chat-id\n');
    return;
  }

  console.log('\nChats detectados (copia el ID a TELEGRAM_CHAT_ID en tu .env):\n');
  for (const chat of chats.values()) {
    console.log(`  TELEGRAM_CHAT_ID=${chat.id}   (${chat.type} | ${chat.title}${chat.username ? ` @${chat.username}` : ''})`);
  }
  console.log('');
}

main().catch((err) => {
  logger.error('Error al consultar Telegram', err);
  process.exit(1);
});
