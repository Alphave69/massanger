// Отвечает, когда его упоминают (<@бот>) или отвечают на его сообщение.
//
// Без галочки «Читать все сообщения» боту приходят ТОЛЬКО:
//   - сообщения с его упоминанием,
//   - ответы на его сообщения,
//   - его слэш-команды.
// Всё остальное в канале он не видит — запусти и проверь: обычные сообщения сюда не долетают.
// Включишь галочку (Настройки сервера → Боты) — в консоли появятся и остальные, с пометкой «читаю всё».
//
//   NUNTIUS_TOKEN=nbt_… NUNTIUS_URL=https://nuntius.site node examples/echo-mention.js
import { Bot } from 'nuntius-bot'

const bot = new Bot({ token: process.env.NUNTIUS_TOKEN, url: process.env.NUNTIUS_URL || 'https://nuntius.site' })

bot.on('message', async (msg) => {
  const why = msg.mentionsMe ? 'упомянули' : msg.isReplyToMe ? 'ответ мне' : 'читаю всё'
  console.log(`[${why}] ${msg.authorId}: ${msg.content}`)
  if (why === 'читаю всё') return // эхо — только на обращения к боту

  await bot.typing(msg.channelId)
  const text = msg.cleanContent
  await msg.reply(text ? `Ты сказал: «${text.slice(0, 500)}»` : 'Звали? 👋')
})

bot.on('ready', ({ user }) => {
  console.log(`Упомяни меня в канале: @${user?.username ?? 'бот'} привет — или ответь на моё сообщение`)
})

process.on('SIGINT', () => void bot.stop().then(() => process.exit(0)))

bot.start().catch((err) => {
  console.error('Бот не запустился:', err.message)
  process.exit(1)
})
