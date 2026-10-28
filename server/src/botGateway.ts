import type { Server } from 'socket.io'
import * as store from './store.js'
import { on } from './safe.js'
import { RateLimiter } from './ratelimit.js'

/**
 * Поток событий для ботов: Socket.IO, пространство /bot (docs/BOTS.md → «Поток событий»).
 * Вход — по токену бота в handshake.auth.token; у бота одно подключение (новое отключает старое).
 * Обработчиков событий от бота здесь нет совсем (кроме disconnect): действует бот только через Bot API,
 * а события людей (message:send, voice:*, typing…) живут в основном пространстве, куда его не пускают.
 */

export const BOT_NAMESPACE = '/bot'
const room = (botId: string) => `bot:${botId}`

/** Кто из ботов в сети: id бота → id его (единственного) сокета */
const connected = new Map<string, string>()
export const isBotOnline = (botId: string) => connected.has(botId)

/** Переподключаться без конца нельзя: каждое подключение — рассылка «кто в сети» всем людям */
const connects = new RateLimiter(10, 60_000)

/** Событие боту (если он сейчас подключён) */
export const toBot = (io: Server, botId: string, event: string, payload: unknown) => void io.of(BOT_NAMESPACE).to(room(botId)).emit(event, payload)

/**
 * Отключить бота (сбросили токен, удалили, заблокировали). Рвём только его сокет в /bot, а не всё соединение:
 * по одному соединению Socket.IO могут ходить и другие пространства
 */
export const dropBot = (io: Server, botId: string) => io.of(BOT_NAMESPACE).in(room(botId)).disconnectSockets()

const botsIn = (guild: store.Guild) => Object.keys(guild.bots ?? {})

/** На сервер пришёл человек — ботам этого сервера */
export function memberJoined(io: Server, guild: store.Guild, user: store.User) {
  if (user.bot) return
  for (const id of botsIn(guild)) toBot(io, id, 'member:add', { guildId: guild.id, user: store.publicUser(user) })
}

/** Человек ушёл или его выгнали */
export function memberLeft(io: Server, guild: store.Guild, userId: string) {
  if (store.isBot(userId)) return
  for (const id of botsIn(guild)) toBot(io, id, 'member:remove', { guildId: guild.id, userId })
}

export const botJoined = (io: Server, botId: string, guild: store.Guild) => toBot(io, botId, 'guild:join', { guild: { id: guild.id, name: guild.name } })

export const botLeft = (io: Server, botId: string, guildId: string) => toBot(io, botId, 'guild:leave', { guildId })

/** Сервер удаляют целиком — всем его ботам guild:leave */
export function guildGone(io: Server, guild: store.Guild) {
  for (const id of botsIn(guild)) botLeft(io, id, guild.id)
}

/** События людей → события бота (остальное ботам не уходит вовсе) */
const FORWARD: Record<string, string> = { 'message:new': 'message:create', 'message:update': 'message:update', 'message:deleted': 'message:delete' }

/** Сообщение обращено к боту: упомянули его или ответили на его сообщение (в том числе на ответ на команду) */
const addressedTo = (m: store.Message, botId: string) => Boolean(m.mentions?.users.includes(botId) || m.replyTo?.authorId === botId)

/**
 * Событие, которое index.ts (emitTo) разослал бы человеку, — боту: только сообщения серверных каналов,
 * которые он видит. Без «Читать все сообщения» — только новые сообщения, обращённые к нему. Свои — не приходят
 */
export function forwardToBot(io: Server, botId: string, event: string, payload: unknown) {
  const name = FORWARD[event]
  if (!name || !connected.has(botId)) return
  const m = payload as { id?: unknown; channelId?: unknown }
  const access = typeof m?.channelId === 'string' ? store.channelAccess(m.channelId, botId) : undefined
  if (!access || access.kind !== 'guild') return
  const entry = access.guild.bots?.[botId]
  if (!entry) return
  const guildId = access.guild.id
  if (event === 'message:new') {
    const message = payload as store.Message
    if (message.authorId === botId) return
    if (!entry.readMessages && !addressedTo(message, botId)) return
    toBot(io, botId, name, { ...message, guildId })
    return
  }
  if (!entry.readMessages) return
  toBot(io, botId, name, event === 'message:deleted' ? { id: m.id, channelId: m.channelId, guildId } : { ...(payload as object), guildId })
}

interface GatewayDeps {
  /** Бот по токену (bots.ts); undefined — неверный, сброшенный или бот заблокирован */
  authenticate: (token: unknown) => store.User | undefined
  /** Присутствие (index.ts): бот «в сети» у людей, пока подключён */
  online: (botId: string) => void
  offline: (botId: string) => void
}

export function startBotGateway(io: Server, { authenticate, online, offline }: GatewayDeps) {
  const nsp = io.of(BOT_NAMESPACE)

  nsp.use((socket, next) => {
    // токен — как есть (можно и с «Bot » впереди, как в заголовке Bot API)
    const raw: unknown = socket.handshake.auth?.token
    const bot = authenticate(typeof raw === 'string' ? raw.replace(/^Bot\s+/, '') : raw)
    if (!bot) return next(new Error('unauthorized'))
    if (connects.retryAfter(bot.id)) return next(new Error('rate_limited'))
    connects.hit(bot.id)
    socket.data.botId = bot.id
    next()
  })

  nsp.on('connection', (socket) => {
    const botId: string = socket.data.botId
    const bot = store.findUser(botId)
    if (!bot?.bot) return void socket.disconnect()
    const previous = connected.get(botId)
    connected.set(botId, socket.id)
    socket.join(room(botId))
    // сначала «в сети» новому, потом отключаем старое — чтобы люди не видели, как бот мигает
    online(botId)
    if (previous) nsp.sockets.get(previous)?.disconnect()
    socket.emit('ready', { user: store.publicUser(bot), guilds: store.guildsOf(botId).map((g) => ({ id: g.id, name: g.name })) })

    on(socket, 'disconnect', () => {
      if (connected.get(botId) === socket.id) connected.delete(botId)
      offline(botId)
    })
  })
}
