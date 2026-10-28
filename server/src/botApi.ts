import express, { type Express, type NextFunction, type Request, type Response } from 'express'
import type { Server, Socket } from 'socket.io'
import * as store from './store.js'
import { botFromToken } from './bots.js'
import { serializeGuild } from './guildView.js'
import { canKick, findRole, hasGuildPermission, noPermission } from './permissions.js'
import { memberRoleProblem, setMemberRole } from './roles.js'
import { cleanCommands, interactionFor, MAX_REPLIES } from './interactions.js'
import { MAX_LENGTH, type Hit, type Messages, type Problem } from './messages.js'
import { RateLimiter } from './ratelimit.js'
import type { Voice } from './voice.js'

/**
 * Bot API: /api/bot/v1, заголовок «Authorization: Bot <токен>» (docs/BOTS.md → «Bot API»).
 * Бот действует только на серверах, где он есть, и только в каналах, которые видит его роль.
 * Все проверки — те же, что у людей (messages.ts, roles.ts, guilds.ts, permissions.ts), с id бота.
 * Ответ — JSON; ошибка — код HTTP и { error }; лимит — 429 и Retry-After (секунды).
 */

type Bot = store.User & { bot: store.BotInfo }

interface BotRequest extends Request {
  bot: Bot
}

/** Лимиты на каждого бота (таблица «Лимиты») */
const allRequests = new RateLimiter(60, 10_000)
const perChannel = new RateLimiter(5, 5_000)
const reactions = new RateLimiter(10, 5_000)
/** Список команд рассылается всем участникам его серверов — менять его чаще незачем */
const commandUpdates = new RateLimiter(10, 60_000)

const HISTORY_DEFAULT = 50
const HISTORY_MAX = 100

/** RateLimiter как «засчитать или сказать, сколько ждать» (как createLimiter в spam.ts) */
const hitOf =
  (limiter: RateLimiter, key: (botId: string) => string = (id) => id): Hit =>
  (botId) => {
    const k = key(botId)
    const wait = limiter.retryAfter(k)
    if (wait) return wait
    limiter.hit(k)
    return null
  }

const fail = (res: Response, status: number, error: string) => void res.status(status).json({ error })

function tooMany(res: Response, waitMs: number) {
  const seconds = Math.ceil(waitMs / 1000)
  res.setHeader('Retry-After', String(seconds))
  res.status(429).json({ error: `Слишком много запросов — подожди ${seconds} с`, retryAfter: seconds })
}

/** Ошибка из messages.ts / roles.ts → ответ: «притормози» — 429 с Retry-After */
function answerProblem(res: Response, p: Problem | { status: number; error: string }) {
  if (p.status === 429) return tooMany(res, 'retryAfterMs' in p && p.retryAfterMs ? p.retryAfterMs : 1000)
  fail(res, p.status, p.error)
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Текст сообщения: строка, после обрезки пробелов — 1…4000 символов; строка — текст ошибки */
function contentOf(raw: unknown): { content: string } | string {
  if (typeof raw !== 'string') return 'content — строка с текстом сообщения'
  const content = raw.trim()
  if (!content) return 'Сообщение не может быть пустым'
  if (content.length > MAX_LENGTH) return `Слишком длинно — максимум ${MAX_LENGTH} символов`
  return { content }
}

/** Журнал действий ботов, которые меняют сервер (в консоль сервера) */
const audit = (botId: string, guildId: string, action: string, target: string) => console.log(`  🤖 бот ${botId} · сервер ${guildId} · ${action} · ${target}`)

interface Deps {
  io: Server
  messages: Messages
  voice: Voice
  emitGuild: (guild: store.Guild) => void
  emitTo: (userIds: string[], event: string, payload: unknown, except?: Socket) => void
  /** Убрать участника с сервера (guilds.ts) */
  dropMember: (guild: store.Guild, userId: string, reason: 'left' | 'kicked') => void
}

export function registerBotApi(app: Express, { io, messages, voice, emitGuild, emitTo, dropMember }: Deps) {
  const api = express.Router()
  const botOf = (req: Request) => (req as BotRequest).bot

  // --- вход по токену бота и общий лимит ---
  api.use((req, res, next) => {
    const header = req.headers.authorization ?? ''
    const m = /^Bot\s+(\S+)$/.exec(header)
    const bot = m ? botFromToken(m[1]) : undefined
    if (!bot) return fail(res, 401, 'Неверный токен бота')
    const wait = allRequests.retryAfter(bot.id)
    if (wait) return tooMany(res, wait)
    allRequests.hit(bot.id)
    ;(req as BotRequest).bot = bot
    next()
  })

  /** Сервер, где есть бот; иначе 404 (что такой сервер вообще есть — не говорим) */
  function guildOf(req: Request, res: Response) {
    const bot = botOf(req)
    const guild = store.findGuild(String(req.params.guildId))
    if (!guild || !guild.bots?.[bot.id] || !guild.memberIds.includes(bot.id)) return void fail(res, 404, 'Сервер не найден')
    return guild
  }

  /** Канал сервера, который видит бот. Лички и чужие каналы — как будто их нет */
  function channelOf(req: Request, res: Response) {
    const bot = botOf(req)
    const access = store.channelAccess(String(req.params.channelId), bot.id)
    if (!access || access.kind !== 'guild' || !access.guild.bots?.[bot.id]) return void fail(res, 404, 'Канал не найден')
    return access
  }

  /** Сообщение именно из этого канала */
  function messageOf(req: Request, res: Response) {
    const access = channelOf(req, res)
    if (!access) return
    const message = store.findMessage(String(req.params.messageId))
    if (!message || message.channelId !== access.channel.id) return void fail(res, 404, 'Сообщение не найдено')
    return { access, message }
  }

  /** Участник и роль сервера для выдачи ролей / изгнания */
  function memberOf(guild: store.Guild, req: Request, res: Response) {
    const userId = String(req.params.userId)
    if (!guild.memberIds.includes(userId)) return void fail(res, 404, 'Такого участника нет')
    return userId
  }

  // ============ бот и серверы ============

  api.get('/me', (req, res) => {
    const bot = botOf(req)
    res.json({ user: store.publicUser(bot), commands: bot.bot.commands, guilds: store.guildsOf(bot.id).map((g) => ({ id: g.id, name: g.name })) })
  })

  api.get('/guilds/:guildId', (req, res) => {
    const guild = guildOf(req, res)
    if (!guild) return
    // как у человека: каналы — только видимые боту, и его права в них
    res.json({ guild: serializeGuild(guild, botOf(req).id) })
  })

  // ============ сообщения ============

  /** История: нужно «Читать все сообщения»; новые в конце */
  api.get('/channels/:channelId/messages', (req, res) => {
    const access = channelOf(req, res)
    if (!access) return
    const bot = botOf(req)
    if (!access.guild.bots?.[bot.id]?.readMessages) return fail(res, 403, 'Нужно право «Читать все сообщения» — его включает админ сервера')
    const { limit: rawLimit, before } = req.query
    let limit = HISTORY_DEFAULT
    if (rawLimit !== undefined) {
      if (typeof rawLimit !== 'string' || !/^\d{1,3}$/.test(rawLimit) || Number(rawLimit) < 1 || Number(rawLimit) > HISTORY_MAX) {
        return fail(res, 400, `limit — число от 1 до ${HISTORY_MAX}`)
      }
      limit = Number(rawLimit)
    }
    if (before !== undefined && typeof before !== 'string') return fail(res, 400, 'before — id сообщения')
    const list = store.messagesBefore(access.channel.id, limit, before)
    if (!list) return fail(res, 404, 'Сообщение не найдено')
    res.json({ messages: list })
  })

  api.post('/channels/:channelId/messages', (req, res) => {
    const access = channelOf(req, res)
    if (!access) return
    const bot = botOf(req)
    const body: unknown = req.body
    if (!isObject(body)) return fail(res, 400, 'Тело запроса — JSON { content, replyTo? }')
    const text = contentOf(body.content)
    if (typeof text === 'string') return fail(res, 400, text)
    if (body.replyTo != null && typeof body.replyTo !== 'string') return fail(res, 400, 'replyTo — id сообщения')
    const wait = hitOf(perChannel, (id) => `${id}:${access.channel.id}`)(bot.id)
    if (wait !== null) return tooMany(res, wait)
    const result = messages.create(bot.id, { channelId: access.channel.id, content: text.content, replyTo: body.replyTo ?? undefined })
    if ('error' in result) return answerProblem(res, result)
    res.json({ message: result.message })
  })

  api.patch('/channels/:channelId/messages/:messageId', (req, res) => {
    const found = messageOf(req, res)
    if (!found) return
    const body: unknown = req.body
    if (!isObject(body)) return fail(res, 400, 'Тело запроса — JSON { content }')
    const text = contentOf(body.content)
    if (typeof text === 'string') return fail(res, 400, text)
    const result = messages.edit(botOf(req).id, found.message.id, text.content)
    if ('error' in result) return answerProblem(res, result)
    res.json({ message: result.message })
  })

  /** Удалить: своё — всегда, чужое — с MANAGE_MESSAGES (как у людей) */
  api.delete('/channels/:channelId/messages/:messageId', (req, res) => {
    const found = messageOf(req, res)
    if (!found) return
    const bot = botOf(req)
    const result = messages.remove(bot.id, found.message.id)
    if ('error' in result) return answerProblem(res, result)
    if (result.message.authorId !== bot.id) audit(bot.id, found.access.guild.id, 'удалил сообщение', `${result.message.id} (автор ${result.message.authorId})`)
    res.json({ ok: true })
  })

  // эмодзи в пути — encodeURIComponent (Express раскодирует сам)
  for (const [method, mode] of [
    ['put', 'add'],
    ['delete', 'remove'],
  ] as const) {
    api[method]('/channels/:channelId/messages/:messageId/reactions/:emoji', (req, res) => {
      const found = messageOf(req, res)
      if (!found) return
      const result = messages.react(botOf(req).id, found.message.id, String(req.params.emoji), mode, hitOf(reactions))
      if ('error' in result) return answerProblem(res, result)
      res.json({ ok: true })
    })
  }

  /** «Печатает…» — то же событие typing, что и у людей */
  api.post('/channels/:channelId/typing', (req, res) => {
    const access = channelOf(req, res)
    if (!access) return
    const bot = botOf(req)
    const why = messages.writeProblem(access, bot.id)
    if (why) return fail(res, 403, why)
    emitTo(store.viewersOf(access), 'typing', { channelId: access.channel.id, userId: bot.id })
    res.json({ ok: true })
  })

  // ============ роли и участники ============

  /** Права поменялись: сохранить, разослать всем их вид сервера и перепроверить голос (как roles.ts) */
  function changed(guild: store.Guild) {
    store.persist()
    emitGuild(guild)
    voice.recheckGuild(guild)
  }

  for (const [method, on] of [
    ['put', true],
    ['delete', false],
  ] as const) {
    api[method]('/guilds/:guildId/members/:userId/roles/:roleId', (req, res) => {
      const guild = guildOf(req, res)
      if (!guild) return
      const bot = botOf(req)
      const targetId = memberOf(guild, req, res)
      if (!targetId) return
      const role = findRole(guild, String(req.params.roleId))
      if (!role) return fail(res, 404, 'Роль не найдена')
      if (!hasGuildPermission(guild, bot.id, 'MANAGE_ROLES')) return fail(res, 403, noPermission('MANAGE_ROLES'))
      const problem = memberRoleProblem(guild, bot.id, targetId, role)
      if (problem) return answerProblem(res, problem)
      if (setMemberRole(guild, targetId, role.id, on)) {
        changed(guild)
        audit(bot.id, guild.id, on ? `выдал роль ${role.id}` : `забрал роль ${role.id}`, targetId)
      }
      res.json({ ok: true })
    })
  }

  /** Выгнать: KICK_MEMBERS и человек ниже бота — как у людей (guilds.ts) */
  api.delete('/guilds/:guildId/members/:userId', (req, res) => {
    const guild = guildOf(req, res)
    if (!guild) return
    const bot = botOf(req)
    const targetId = memberOf(guild, req, res)
    if (!targetId) return
    if (!hasGuildPermission(guild, bot.id, 'KICK_MEMBERS')) return fail(res, 403, noPermission('KICK_MEMBERS'))
    if (targetId === bot.id) return fail(res, 400, 'Себя выгнать нельзя')
    if (targetId === guild.ownerId) return fail(res, 403, 'Владельца сервера выгнать нельзя')
    if (!canKick(guild, bot.id, targetId)) return fail(res, 403, 'Его роль не ниже роли бота — выгнать нельзя')
    dropMember(guild, targetId, 'kicked')
    audit(bot.id, guild.id, 'выгнал участника', targetId)
    res.json({ ok: true })
  })

  // ============ слэш-команды ============

  /** Список команд целиком (заменяет прежний): тело — сам список или { commands } */
  api.put('/commands', (req, res) => {
    const bot = botOf(req)
    const body: unknown = req.body
    const commands = cleanCommands(Array.isArray(body) ? body : isObject(body) ? body.commands : undefined)
    if (typeof commands === 'string') return fail(res, 400, commands)
    if (JSON.stringify(commands) !== JSON.stringify(bot.bot.commands)) {
      const wait = hitOf(commandUpdates)(bot.id)
      if (wait !== null) return tooMany(res, wait)
      bot.bot.commands = commands
      store.persist()
      // команды есть в данных сервера (подсказки «/») — обновить у людей
      for (const guild of store.guildsOf(bot.id)) emitGuild(guild)
    }
    res.json({ commands })
  })

  /**
   * Ответ на команду: первый — в течение 15 минут, дальше ещё до 5 (тоже в эти 15 минут).
   * ephemeral — увидит только вызвавший (в истории не сохраняется); иначе — обычное сообщение бота с пометкой команды
   */
  api.post('/interactions/:id/reply', (req, res) => {
    const bot = botOf(req)
    const interaction = interactionFor(bot.id, String(req.params.id))
    if (!interaction) return fail(res, 404, 'Команда не найдена — или прошло больше 15 минут')
    const body: unknown = req.body
    if (!isObject(body)) return fail(res, 400, 'Тело запроса — JSON { content, ephemeral? }')
    const text = contentOf(body.content)
    if (typeof text === 'string') return fail(res, 400, text)
    if (body.ephemeral !== undefined && typeof body.ephemeral !== 'boolean') return fail(res, 400, 'ephemeral — true или false')
    if (interaction.replies >= MAX_REPLIES) return fail(res, 400, `На одну команду — не больше ${MAX_REPLIES} ответов`)
    // бот всё ещё на сервере и видит канал (его могли выгнать или закрыть ему канал)
    const access = store.channelAccess(interaction.channelId, bot.id)
    if (!access || access.kind !== 'guild' || !access.guild.bots?.[bot.id]) return fail(res, 404, 'Канал не найден')

    if (body.ephemeral === true) {
      interaction.replies++
      // тот, кто вызвал, всё ещё видит канал — тогда и только ему
      if (store.channelAccess(interaction.channelId, interaction.userId)) {
        io.to(`user:${interaction.userId}`).emit('command:ephemeral', {
          channelId: interaction.channelId,
          botId: bot.id,
          interactionId: interaction.id,
          content: text.content,
        })
      }
      return res.json({ ok: true })
    }
    const wait = hitOf(perChannel, (id) => `${id}:${interaction.channelId}`)(bot.id)
    if (wait !== null) return tooMany(res, wait)
    const result = messages.create(bot.id, {
      channelId: interaction.channelId,
      content: text.content,
      interaction: { userId: interaction.userId, command: interaction.command },
    })
    if ('error' in result) return answerProblem(res, result)
    interaction.replies++
    res.json({ message: result.message })
  })

  // неизвестный метод — JSON, а не страница
  api.use((_req, res) => fail(res, 404, 'Такого метода в Bot API нет'))

  app.use('/api/bot/v1', api)

  // кривой JSON, слишком большое тело (express.json — общий, 100 КБ), битый %-код в пути — понятной ошибкой
  app.use('/api/bot/v1', (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const e = err as { status?: number; type?: string }
    if (res.headersSent) return
    if (e?.type === 'entity.too.large') return fail(res, 413, 'Слишком большой запрос')
    if (e?.status && e.status >= 400 && e.status < 500) return fail(res, 400, 'Неверный запрос — проверь JSON и адрес')
    console.error('bot api:', err)
    fail(res, 500, 'Ошибка сервера')
  })
}
