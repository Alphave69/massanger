// /clear N — удалить последние N сообщений в канале.
//
// Безопасно:
//  - слушается только тех, у кого САМОГО есть право «Управлять сообщениями» в этом канале;
//  - удаляет только в канале, где вызвали команду, и не больше 50 за раз;
//  - если у бота нет «Управлять сообщениями», удаляет только свои сообщения;
//  - чтобы видеть историю, боту нужна галочка «Читать все сообщения» (Настройки сервера → Боты).
//
//   NUNTIUS_TOKEN=nbt_… NUNTIUS_URL=https://nuntius.site node examples/moderation.js
import { Bot, hasPermission, NuntiusApiError } from 'nuntius-bot'

const bot = new Bot({ token: process.env.NUNTIUS_TOKEN, url: process.env.NUNTIUS_URL || 'https://nuntius.site' })
const MAX = 50

bot.command(
  {
    name: 'clear',
    description: `Удалить последние сообщения в этом канале (1–${MAX})`,
    options: [{ name: 'count', type: 'integer', required: true, description: `Сколько (1–${MAX})` }],
  },
  async (ctx) => {
    const count = ctx.options.count
    if (!Number.isInteger(count) || count < 1 || count > MAX) return ctx.ephemeral(`Сколько удалить? Число от 1 до ${MAX}: /clear 10`)

    const guild = await bot.guild(ctx.guildId)
    if (!hasPermission(guild, ctx.user.id, 'MANAGE_MESSAGES', ctx.channelId)) {
      return ctx.ephemeral('Чистить канал может только тот, у кого есть право «Управлять сообщениями»')
    }
    const canDeleteOthers = hasPermission(guild, bot.id, 'MANAGE_MESSAGES', ctx.channelId)

    let history
    try {
      history = await bot.history(ctx.channelId, { limit: 100 })
    } catch (err) {
      if (err instanceof NuntiusApiError && err.status === 403) {
        return ctx.ephemeral('Я не вижу историю канала — включи мне «Читать все сообщения» в настройках сервера → Боты')
      }
      throw err
    }

    // новые в конце → идём с конца
    const targets = history
      .reverse()
      .filter((m) => canDeleteOthers || m.isMine)
      .slice(0, count)

    let deleted = 0
    for (const m of targets) {
      try {
        await m.delete()
        deleted++
      } catch (err) {
        if (!(err instanceof NuntiusApiError) || err.status !== 404) throw err // 404 — уже удалили
      }
    }
    const note = canDeleteOthers ? '' : ' (только мои — у меня нет права «Управлять сообщениями»)'
    await ctx.ephemeral(`🧹 Удалено: ${deleted}${note}`)
  },
)

process.on('SIGINT', () => void bot.stop().then(() => process.exit(0)))

bot.start().catch((err) => {
  console.error('Бот не запустился:', err.message)
  process.exit(1)
})
