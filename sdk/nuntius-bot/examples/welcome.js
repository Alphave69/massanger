// Приветствие новичков и роль «на входе».
//
//   NUNTIUS_TOKEN=nbt_… NUNTIUS_URL=https://nuntius.site \
//   WELCOME_CHANNEL=общий AUTO_ROLE=Новичок node examples/welcome.js
//
// WELCOME_CHANNEL — id или имя канала для приветствий. Не задан — первый текстовый канал, куда бот может писать.
// AUTO_ROLE — id или имя роли, которую выдать новичку (необязательно). Боту нужно право «Управлять ролями»,
//             и его роль должна стоять ВЫШЕ этой роли (Настройки сервера → Роли).
import { Bot, mention, NuntiusApiError } from 'nuntius-bot'

const bot = new Bot({ token: process.env.NUNTIUS_TOKEN, url: process.env.NUNTIUS_URL || 'https://nuntius.site' })
const WELCOME_CHANNEL = (process.env.WELCOME_CHANNEL ?? '').trim().replace(/^#/, '')
const AUTO_ROLE = (process.env.AUTO_ROLE ?? '').trim().replace(/^@/, '')

/** Канал для приветствий: по id или имени, иначе первый текстовый, где бот может писать */
function welcomeChannel(guild) {
  const text = guild.channels.filter((c) => c.type === 'text')
  if (WELCOME_CHANNEL) return text.find((c) => c.id === WELCOME_CHANNEL || c.name === WELCOME_CHANNEL)
  return text.find((c) => !c.perms || c.perms.includes('SEND_MESSAGES'))
}

/** Роль для новичков: по id или имени (не @everyone и не роль другого бота) */
function autoRole(guild) {
  if (!AUTO_ROLE) return undefined
  return guild.roles.find((r) => r.id !== guild.id && !r.managed && (r.id === AUTO_ROLE || r.name === AUTO_ROLE))
}

bot.on('memberAdd', async ({ guildId, user }) => {
  if (user.bot) return
  const guild = await bot.guild(guildId)

  const channel = welcomeChannel(guild)
  if (channel) {
    await bot.send(channel.id, `Привет, ${mention(user.id)}! Добро пожаловать на «${guild.name}» 👋`)
  } else {
    console.warn(`«${guild.name}»: не нашёл канал для приветствий${WELCOME_CHANNEL ? ` «${WELCOME_CHANNEL}»` : ''}`)
  }

  const role = autoRole(guild)
  if (AUTO_ROLE && !role) console.warn(`«${guild.name}»: роли «${AUTO_ROLE}» нет`)
  if (!role) return
  try {
    await bot.addRole(guildId, user.id, role.id)
    console.log(`«${guild.name}»: ${user.displayName ?? user.username} получил роль «${role.name}»`)
  } catch (err) {
    // 403: нет права «Управлять ролями» или роль бота ниже выдаваемой
    if (err instanceof NuntiusApiError && err.status === 403) console.warn(`«${guild.name}»: не могу выдать «${role.name}» — ${err.message}`)
    else throw err
  }
})

bot.on('ready', ({ guilds }) => {
  console.log(`Жду новичков на ${guilds.length} серверах. Канал: ${WELCOME_CHANNEL || 'первый текстовый'}, роль: ${AUTO_ROLE || 'не выдаю'}`)
})

process.on('SIGINT', () => void bot.stop().then(() => process.exit(0)))

bot.start().catch((err) => {
  console.error('Бот не запустился:', err.message)
  process.exit(1)
})
