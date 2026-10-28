// Кубик и монетка: /roll [граней] [сколько], /flip.
//
//   NUNTIUS_TOKEN=nbt_… NUNTIUS_URL=https://nuntius.site node examples/dice.js
import { Bot } from 'nuntius-bot'

const bot = new Bot({ token: process.env.NUNTIUS_TOKEN, url: process.env.NUNTIUS_URL || 'https://nuntius.site' })

bot.command(
  {
    name: 'roll',
    description: 'Бросить кубик',
    options: [
      { name: 'sides', type: 'integer', description: 'Сколько граней (по умолчанию 6)' },
      { name: 'count', type: 'integer', description: 'Сколько кубиков (по умолчанию 1)' },
    ],
  },
  async (ctx) => {
    const sides = ctx.options.sides ?? 6
    const count = ctx.options.count ?? 1
    if (sides < 2 || sides > 1000) return ctx.reply({ content: 'Граней — от 2 до 1000', ephemeral: true })
    if (count < 1 || count > 10) return ctx.reply({ content: 'Кубиков — от 1 до 10', ephemeral: true })
    const values = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides))
    const sum = values.reduce((a, b) => a + b, 0)
    await ctx.reply(count === 1 ? `🎲 d${sides} — выпало ${sum}` : `🎲 ${count}d${sides}: ${values.join(' + ')} = ${sum}`)
  },
)

bot.command({ name: 'flip', description: 'Подбросить монетку' }, async (ctx) => {
  await ctx.reply(`🪙 ${Math.random() < 0.5 ? 'Орёл' : 'Решка'}!`)
})

process.on('SIGINT', () => void bot.stop().then(() => process.exit(0)))

bot.start().catch((err) => {
  console.error('Бот не запустился:', err.message)
  process.exit(1)
})
