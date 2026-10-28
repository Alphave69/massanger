// Опрос с реакциями.
//
//   /poll Идём в кино?                       → 👍 / 👎
//   /poll "Куда идём?" "Кино" "Парк" "Дома"  → 1️⃣ 2️⃣ 3️⃣
//
//   NUNTIUS_TOKEN=nbt_… NUNTIUS_URL=https://nuntius.site node examples/poll.js
import { Bot } from 'nuntius-bot'

const bot = new Bot({ token: process.env.NUNTIUS_TOKEN, url: process.env.NUNTIUS_URL || 'https://nuntius.site' })
const NUMBERS = ['1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣', '🔟']

/** «"Вопрос" "А" "Б"» → { question, answers }; кавычки "…", «…» или „…“ */
function parsePoll(text) {
  const quoted = [...text.matchAll(/"([^"]+)"|«([^»]+)»|„([^“”]+)[“”]/g)].map((m) => (m[1] ?? m[2] ?? m[3]).trim()).filter(Boolean)
  if (quoted.length >= 2) return { question: quoted[0], answers: quoted.slice(1, 1 + NUMBERS.length) }
  return { question: (quoted[0] ?? text).trim(), answers: [] }
}

bot.command(
  {
    name: 'poll',
    description: 'Опрос: /poll "Вопрос" "Вариант 1" "Вариант 2" или просто /poll Вопрос',
    options: [{ name: 'question', type: 'string', required: true, description: 'Вопрос, варианты — в кавычках' }],
  },
  async (ctx) => {
    const { question, answers } = parsePoll(ctx.text || ctx.options.question || '')
    if (!question) return ctx.reply({ content: 'Так: /poll "Куда идём?" "Кино" "Парк"', ephemeral: true })
    const emojis = answers.length ? NUMBERS.slice(0, answers.length) : ['👍', '👎']
    const lines = [`📊 ${question}`, ...answers.map((a, i) => `${emojis[i]} ${a}`)]

    const msg = await ctx.reply(lines.join('\n'))
    // Реакции по одной: библиотека сама держит лимит «10 за 5 секунд»
    for (const emoji of emojis) await msg.react(emoji)
  },
)

// С галочкой «Читать все сообщения» боту приходят изменения реакций — печатаем счёт
bot.on('messageUpdate', (msg) => {
  if (!msg.isMine || !msg.content.startsWith('📊') || !msg.reactions) return
  // одна реакция — от самого бота, её не считаем
  const score = Object.entries(msg.reactions).map(([emoji, users]) => `${emoji} ${users.filter((id) => id !== bot.id).length}`)
  console.log(`${msg.content.split('\n')[0]} — ${score.join('  ')}`)
})

process.on('SIGINT', () => void bot.stop().then(() => process.exit(0)))

bot.start().catch((err) => {
  console.error('Бот не запустился:', err.message)
  process.exit(1)
})
