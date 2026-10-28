// Типы nuntius-bot. Договор с сервером — docs/BOTS.md.
import { EventEmitter } from 'node:events'
import type { ManagerOptions, SocketOptions } from 'socket.io-client'

export const VERSION: string
/** Длина сообщения — до 4000 символов */
export const MAX_MESSAGE_LENGTH: 4000
/** Ответов на одну команду: первый + ещё 5 */
export const MAX_REPLIES: 6
export const MAX_COMMANDS: 25
export const MAX_OPTIONS: 10

// ============ данные с сервера ============

/** Пользователь (человек или бот) — как его отдаёт сервер */
export interface User {
  id: string
  username: string
  displayName: string
  avatar?: string | null
  /** true — это бот */
  bot?: boolean
  [key: string]: unknown
}

/** Бот как пользователь */
export type BotUser = User

export interface GuildRef {
  id: string
  name: string
}

export type Permission =
  | 'ADMINISTRATOR'
  | 'MANAGE_SERVER'
  | 'MANAGE_ROLES'
  | 'MANAGE_CHANNELS'
  | 'KICK_MEMBERS'
  | 'CREATE_INVITE'
  | 'VIEW_CHANNEL'
  | 'SEND_MESSAGES'
  | 'ATTACH_FILES'
  | 'MANAGE_MESSAGES'
  | 'MENTION_EVERYONE'
  | 'CONNECT'
  | 'SPEAK'
  | 'VIDEO'
  | 'MUTE_MEMBERS'
  | 'MOVE_MEMBERS'

export interface Role {
  id: string
  name: string
  color: string | null
  permissions: Permission[]
  /** Чем больше, тем выше; у @everyone — 0 */
  position: number
  /** Роль бота: id бота */
  managed?: string
  [key: string]: unknown
}

export interface Channel {
  id: string
  name: string
  type: 'text' | 'voice'
  overrides?: Record<string, { allow: Permission[]; deny: Permission[] }>
  /** Итоговые права бота в канале (если сервер их прислал) */
  perms?: Permission[]
  [key: string]: unknown
}

/** Ответ GET /guilds/:guildId */
export interface Guild {
  id: string
  name: string
  ownerId: string
  /** Только каналы, которые видит бот */
  channels: Channel[]
  /** Сверху вниз, @everyone (id = id сервера) — последней */
  roles: Role[]
  members: User[]
  /** id участника → id его ролей (без @everyone) */
  memberRoles?: Record<string, string[]>
  [key: string]: unknown
}

/** Ответ GET /me */
export interface MeResponse {
  user: BotUser
  guilds: GuildRef[]
  [key: string]: unknown
}

export interface ReplyRef {
  id: string
  authorId: string
  content: string
}

export interface Mentions {
  users: string[]
  roles: string[]
  everyone: boolean
  here?: string[]
}

export interface Attachment {
  id: string
  url: string
  name: string
  size: number
  mime: string
  kind: 'image' | 'video' | 'audio' | 'file'
  width?: number
  height?: number
}

/** Данные сообщения с сервера */
export interface MessageData {
  id: string
  channelId: string
  guildId?: string | null
  authorId: string
  content: string
  createdAt: number
  editedAt?: number
  /** эмодзи → кто поставил */
  reactions?: Record<string, string[]>
  replyTo?: ReplyRef
  mentions?: Mentions
  attachments?: Attachment[]
  /** Ответ на команду: кто вызвал и какую */
  interaction?: { userId: string; command: string }
  [key: string]: unknown
}

/** Текст или объект — то, что принимают reply/followUp */
export type ReplyInput = string | { content: string; ephemeral?: boolean }

/** Сообщение с методами */
export declare class Message implements MessageData {
  id: string
  channelId: string
  guildId?: string | null
  authorId: string
  content: string
  createdAt: number
  editedAt?: number
  reactions?: Record<string, string[]>
  replyTo?: ReplyRef
  mentions?: Mentions
  attachments?: Attachment[]
  interaction?: { userId: string; command: string }
  [key: string]: unknown

  /** Бот упомянут (<@id бота>) */
  readonly mentionsMe: boolean
  /** Это ответ на сообщение бота */
  readonly isReplyToMe: boolean
  /** Сообщение написал сам бот */
  readonly isMine: boolean
  /** Текст без упоминания бота */
  readonly cleanContent: string

  /** Ответить с цитатой этого сообщения */
  reply(content: string | { content: string }): Promise<Message>
  react(emoji: string): Promise<void>
  unreact(emoji: string): Promise<void>
  /** Только своё сообщение */
  edit(content: string): Promise<Message | null>
  /** Своё; чужое — с MANAGE_MESSAGES */
  delete(): Promise<void>
  toJSON(): MessageData
}

// ============ команды ============

export type OptionType = 'string' | 'integer' | 'number' | 'boolean' | 'user' | 'channel' | 'role'
export const OPTION_TYPES: readonly OptionType[]

export interface CommandOption {
  /** 1–32 символа: a–z, 0–9, «-», «_» */
  name: string
  /** До 100 символов */
  description?: string
  /** По умолчанию string. Последняя опция типа string забирает весь остаток текста */
  type?: OptionType
  required?: boolean
}

export interface CommandDefinition {
  /** 1–32 символа: a–z, 0–9, «-», «_» (без «/») */
  name: string
  /** До 100 символов */
  description?: string
  /** До 10 опций */
  options?: CommandOption[]
}

/** Значение опции по типу */
export type OptionValue = string | number | boolean

/** Кто вызвал команду: участник сервера */
export interface InteractionMember {
  roles: string[]
  [key: string]: unknown
}

/** Данные interaction:create */
export interface InteractionData {
  id: string
  command: string
  options: Record<string, OptionValue>
  text: string
  guildId: string
  channelId: string
  user: User
  member: InteractionMember
}

/** Контекст команды */
export declare class CommandContext<O extends Record<string, OptionValue | undefined> = Record<string, any>> {
  readonly id: string
  /** Имя команды без «/» */
  readonly command: string
  /** имя → значение нужного типа (integer — число, user/channel/role — id). Не указали — undefined */
  readonly options: O
  /** Всё, что написали после имени команды, как есть */
  readonly text: string
  readonly guildId: string
  readonly channelId: string
  readonly user: User
  readonly member: InteractionMember
  /** Когда пришла команда (Date.now()) — отвечать можно 15 минут */
  readonly receivedAt: number
  readonly raw: InteractionData
  /** Уже ответили хотя бы раз */
  readonly replied: boolean
  readonly replyCount: number

  /**
   * Ответить. Строка — обычный ответ в канал; { content, ephemeral: true } — увидит только вызвавший.
   * Возвращает сообщение (у скрытого ответа — null).
   */
  reply(input: ReplyInput): Promise<Message | null>
  /** Ещё один ответ (всего до 6 за 15 минут) */
  followUp(input: ReplyInput): Promise<Message | null>
  /** Скрытый ответ одной строкой */
  ephemeral(content: string): Promise<Message | null>
  toJSON(): Omit<InteractionData, 'raw'>
}

export type CommandHandler<O extends Record<string, OptionValue | undefined> = Record<string, any>> = (ctx: CommandContext<O>) => unknown | Promise<unknown>

// ============ события ============

export interface ReadyEvent {
  user: BotUser | null
  guilds: GuildRef[]
  /** true — это повторный ready после обрыва связи */
  reconnected: boolean
}

export interface DisconnectEvent {
  /** Причина от socket.io: 'transport close', 'ping timeout', 'io server disconnect', 'unauthorized'… */
  reason: string
  /** Библиотека сама переподключится */
  reconnecting: boolean
}

export interface BotEvents {
  ready: [ReadyEvent]
  message: [Message]
  messageUpdate: [Message]
  messageDelete: [{ id: string; channelId: string; guildId: string }]
  interaction: [CommandContext]
  memberAdd: [{ guildId: string; user: User }]
  memberRemove: [{ guildId: string; userId: string }]
  guildJoin: [{ guild: GuildRef }]
  guildLeave: [{ guildId: string }]
  error: [Error, { where: string }]
  disconnect: [DisconnectEvent]
  reconnecting: [{ attempt: number }]
}

// ============ настройки ============

export interface Logger {
  debug?(text: string): void
  info?(text: string): void
  warn?(text: string): void
  error?(text: string): void
  log?(text: string): void
}

export interface RestOptions {
  /** Сколько раз повторять после 429 (по умолчанию 3) */
  maxRetries?: number
  /** Дольше стольких секунд Retry-After не ждём — сразу ошибка (по умолчанию 60) */
  maxRetryAfter?: number
  /** Ожидание ответа, мс (по умолчанию 15000) */
  timeout?: number
  /** Самим соблюдать лимиты из договора (по умолчанию true) */
  rateLimit?: boolean
  /** Свой fetch (для тестов) */
  fetch?: typeof fetch
}

export interface BotOptions {
  /** Токен бота: nbt_<id>.<секрет> */
  token: string
  /** Адрес сайта, например https://nuntius.site */
  url: string
  /** Свой логгер; false — молчать. По умолчанию console с пометкой [nuntius-bot] */
  logger?: Logger | false | null
  /** Печатать подробности (каждый запрос) */
  debug?: boolean
  /** В start() отправлять список команд на сервер (по умолчанию true) */
  syncCommands?: boolean
  /** Сколько ждать ready от gateway в start(), мс; 0 — без ограничения (по умолчанию 60000) */
  readyTimeout?: number
  rest?: RestOptions
  /** Доп. настройки socket.io-client (transports, reconnectionDelayMax…) */
  socketOptions?: Partial<ManagerOptions & SocketOptions>
}

// ============ бот ============

export declare class Bot extends EventEmitter {
  /** Паузы перед повтором, если gateway ответил rate_limited (мс) */
  static RATE_LIMITED_DELAYS: number[]
  constructor(options: BotOptions)
  /** id бота (из токена) */
  readonly id: string
  /** Адрес сайта без / на конце */
  readonly url: string
  /** Бот как пользователь — после start() */
  user: BotUser | null
  /** Серверы бота — после start(); обновляются по guildJoin/guildLeave */
  guilds: GuildRef[]
  readonly connected: boolean
  /** Команды в том виде, в каком уходят на сервер */
  readonly commands: CommandDefinition[]
  readonly rest: RestClient

  /** Объявить слэш-команду */
  command<O extends Record<string, OptionValue | undefined> = Record<string, any>>(definition: CommandDefinition | string, handler: CommandHandler<O>): this
  /** PUT /commands — заменить список команд на сервере */
  syncCommands(): Promise<CommandDefinition[]>
  /** GET /me → PUT /commands → gateway; выполняется на ready */
  start(): Promise<this>
  /** Отключиться от gateway */
  stop(): Promise<void>

  /** Любой запрос к Bot API */
  api<T = any>(method: string, path: string, body?: unknown, query?: Record<string, string | number | undefined>): Promise<T>
  me(): Promise<MeResponse>
  guild(guildId: string): Promise<Guild>
  /** Нужно «Читать все сообщения». До 100 за раз, новые в конце */
  history(channelId: string, opts?: { limit?: number; before?: string }): Promise<Message[]>
  send(channelId: string, content: string | { content: string; replyTo?: string }, opts?: { replyTo?: string }): Promise<Message>
  edit(channelId: string, messageId: string, content: string): Promise<Message | null>
  delete(channelId: string, messageId: string): Promise<void>
  react(channelId: string, messageId: string, emoji: string): Promise<void>
  unreact(channelId: string, messageId: string, emoji: string): Promise<void>
  typing(channelId: string): Promise<void>
  addRole(guildId: string, userId: string, roleId: string): Promise<void>
  removeRole(guildId: string, userId: string, roleId: string): Promise<void>
  kick(guildId: string, userId: string): Promise<void>
  /** Обычно вызывают ctx.reply() */
  replyInteraction(interactionId: string, content: string, opts?: { ephemeral?: boolean; channelId?: string; guildId?: string }): Promise<Message | null>

  on<K extends keyof BotEvents>(event: K, listener: (...args: BotEvents[K]) => unknown): this
  once<K extends keyof BotEvents>(event: K, listener: (...args: BotEvents[K]) => unknown): this
  off<K extends keyof BotEvents>(event: K, listener: (...args: BotEvents[K]) => unknown): this
  addListener<K extends keyof BotEvents>(event: K, listener: (...args: BotEvents[K]) => unknown): this
  removeListener<K extends keyof BotEvents>(event: K, listener: (...args: BotEvents[K]) => unknown): this
}

// ============ ошибки ============

export declare class NuntiusApiError extends Error {
  name: 'NuntiusApiError'
  /** HTTP-код; 0 — нет связи или сервер не ответил */
  status: number
  method?: string
  path?: string
  /** Тело ответа сервера */
  body?: unknown
  /** Для 429 — сколько секунд просил подождать сервер */
  retryAfter?: number
  constructor(init: { status: number; message: string; method?: string; path?: string; body?: unknown; retryAfter?: number; cause?: unknown })
}

// ============ низкий уровень ============

export const LIMITS: {
  global: { max: number; windowMs: number }
  channelMessages: { max: number; windowMs: number }
  reactions: { max: number; windowMs: number }
}

export declare class RestClient {
  constructor(opts: RestOptions & { url: string; token: string; log: unknown; userAgent?: string })
  request<T = any>(method: string, path: string, opts?: { body?: unknown; query?: Record<string, string | number | undefined>; channel?: string }): Promise<T>
}

/** Ключ очереди запросов для метода и пути */
export function routeKey(method: string, path: string): string
/** Retry-After (секунды или HTTP-дата) → секунды */
export function parseRetryAfter(header: string | null, body?: unknown): number

/** Проверить описание команды и вернуть чистую копию */
export function normalizeCommand(def: CommandDefinition | string): Required<Pick<CommandDefinition, 'name' | 'description'>> & { options: Required<CommandOption>[] }
/** Опции из interaction:create → значения нужного типа (или разбор text, если опций нет) */
export function normalizeOptions(defs: CommandOption[], raw: Record<string, unknown> | null | undefined, text?: string): Record<string, any>
export function coerceOption(type: OptionType, value: unknown): OptionValue | undefined
/** Разобрать текст после команды по порядку опций */
export function parseText(defs: CommandOption[], text: string): Record<string, string>

/** Проверить токен и достать id бота (бросает TypeError, не показывая токен) */
export function parseToken(raw: unknown): { token: string; botId: string }
/** <@id> */
export function mention(userId: string): string
/** <@&id> */
export function roleMention(roleId: string): string
/** <#id> */
export function channelMention(channelId: string): string

/** Права участника на сервере (или в канале) по данным bot.guild(id) */
export function permissionsOf(guild: Guild, userId: string, channelId?: string): Set<Permission>
export function hasPermission(guild: Guild, userId: string, permission: Permission, channelId?: string): boolean
