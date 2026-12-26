import { randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { createPersistence, versionOf } from './persistence.js'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { canView, DEFAULT_EVERYONE, isPermission, normalizePositions, setBotCheck, type Permission } from './permissions.js'

// Простое хранилище в JSON-файле. Для компании друзей хватит с запасом;
// когда понадобится — заменим на SQLite/Postgres, не трогая остальной код.

export const STATUSES = ['online', 'idle', 'sleep', 'dnd', 'invisible'] as const
export type Status = (typeof STATUSES)[number]

export interface Privacy {
  /** Кто может писать в личку: друзья и люди с общих серверов — или только друзья */
  dms: 'servers' | 'friends'
  /** Кто может отправлять заявки в друзья */
  friendRequests: 'everyone' | 'nobody'
}

export const DEFAULT_PRIVACY: Privacy = { dms: 'servers', friendRequests: 'everyone' }

/** Счётчики для значков */
export interface UserStats {
  messages: number
  /** Сколько всего просидел в голосе (секунды) */
  voiceSeconds: number
  /** Самая длинная сессия в голосе (секунды) */
  longestVoice: number
  /** Сколько раз начинал звонок в личке/группе */
  calls: number
  /** Сколько раз пользовался командами (/roll и т.п.) */
  commands: number
}

export const EMPTY_STATS: UserStats = { messages: 0, voiceSeconds: 0, longestVoice: 0, calls: 0, commands: 0 }

/** Что разрешено человеку во всём приложении (меняет админ) */
export interface Privileges {
  /** Может создавать свои серверы */
  createServers: boolean
  /** Может создавать группы */
  createGroups: boolean
}

export const DEFAULT_PRIVILEGES: Privileges = { createServers: true, createGroups: true }

export interface User {
  id: string
  username: string
  displayName: string
  /** Подтверждённая почта (в нижнем регистре) или null у старых аккаунтов */
  email: string | null
  passwordHash: string
  createdAt: number
  status: Status
  customStatus: string
  bio: string
  privacy: Privacy
  /** Растёт при смене пароля / «выйти везде» — старые токены перестают работать */
  tokenVersion: number

  // --- значки и пасхалки ---
  stats: UserStats
  /** id значка → когда получен */
  badges: Record<string, number>
  /** id пасхалки → когда найдена */
  eggs: Record<string, number>
  /** Смещение часового пояса в минутах (как Date.getTimezoneOffset) — для «Совы» и т.п.; null — неизвестно */
  tz: number | null
  /** Последняя сессия в голосе: начало «подряд» и когда его видели в голосе (для «Марафона» после обрыва) */
  voiceSession?: { start: number; seen: number } | null
  /** Значки, «праздник» которых человек ещё не видел (получил, пока приложение было закрыто или спрятано) */
  unseenBadges?: string[]
  /** Автоматические значки, которые забрал админ, — сами больше не выдаются */
  revokedBadges?: string[]

  // --- админка ---
  /** «Галочка» у имени — подтверждённый человек */
  verified: boolean
  /** Доступ к админке приложения (владелец приложения — админ всегда) */
  admin: boolean
  /** Заблокирован: не может войти, все сессии закрыты */
  banned: boolean
  privileges: Privileges

  // --- внешний вид профиля ---
  /** Своя картинка вместо инициалов: адрес файла (/files/…) или null */
  avatar: string | null
  /** Баннер в карточке профиля: адрес файла или null */
  banner: string | null
  /** Цвет профиля ('#rrggbb') — лёгкий оттенок карточки; null — без цвета */
  accent: string | null

  /** Есть только у ботов (см. docs/BOTS.md): у бота нет почты и пароля, войти в приложение он не может */
  bot?: BotInfo
}

// --- боты ---

export const BOT_OPTION_TYPES = ['string', 'integer', 'number', 'boolean', 'user', 'channel', 'role'] as const
export type BotOptionType = (typeof BOT_OPTION_TYPES)[number]

export interface BotCommandOption {
  name: string
  description: string
  type: BotOptionType
  required: boolean
}

/** Слэш-команда, которую бот сам зарегистрировал (PUT /api/bot/v1/commands) */
export interface BotCommand {
  name: string
  description: string
  options: BotCommandOption[]
}

export interface BotInfo {
  ownerId: string
  /** SHA-256 (hex) секрета из токена; сам токен не храним. '' — токена нет */
  tokenHash: string
  description: string
  /** Добавить на свой сервер может кто угодно (иначе — только владелец бота) */
  public: boolean
  commands: BotCommand[]
  createdAt: number
  /** Бота удалил владелец: запись остаётся, чтобы у старых сообщений был автор */
  deletedAt?: number
}

/** Бот на сервере: его роль и галочка «Читать все сообщения» */
export interface GuildBot {
  roleId: string
  readMessages: boolean
  addedBy: string
  addedAt: number
}

/** Исключения для роли в конкретном канале */
export interface Override {
  allow: Permission[]
  deny: Permission[]
}

export interface Channel {
  id: string
  name: string
  type: 'text' | 'voice'
  /** id роли → исключения в этом канале (роль @everyone — id сервера) */
  overrides: Record<string, Override>
}

export interface Role {
  id: string
  name: string
  /** Цвет имени ('#rrggbb') или null — без цвета */
  color: string | null
  /** Показывать участников с этой ролью отдельной группой в списке */
  hoist: boolean
  /** Позвать всех с этой ролью (<@&id>) может любой участник; иначе — только с MENTION_EVERYONE или MANAGE_ROLES */
  mentionable?: boolean
  permissions: Permission[]
  /** Чем больше, тем выше роль (у @everyone — 0) */
  position: number
  /** Роль бота (id бота): её нельзя удалить, выдать другим и дать ей «Администратора» */
  managed?: string
}

export interface Guild {
  id: string
  name: string
  ownerId: string
  channels: Channel[]
  memberIds: string[]
  createdAt: number
  /** Общий сервер, куда попадают все новые люди: его нельзя удалить */
  isLobby?: boolean
  /** Роли сервера; первая — @everyone (id = id сервера) */
  roles: Role[]
  /** id участника → id его ролей (кроме @everyone) */
  memberRoles: Record<string, string[]>
  /** Боты на сервере: id бота → его роль и настройки */
  bots?: Record<string, GuildBot>
}

/** Связь между двумя людьми: заявка в друзья или уже дружба */
export interface Relation {
  id: string
  from: string
  to: string
  state: 'pending' | 'friends'
  createdAt: number
}

/** Личная переписка двух людей (dm) или группа из нескольких (group) */
export interface Dm {
  id: string
  kind: 'dm' | 'group'
  memberIds: string[]
  /** Название группы ('' — показываем имена участников) */
  name: string
  /** Создатель группы (у лички — null) */
  ownerId: string | null
  createdAt: number
  lastMessageAt: number
}

export const GROUP_LIMIT = 10

/** Особый вид сообщения — результат команды (/roll, /flip, /8ball, /me) */
export type MessageFlavor = 'roll' | 'flip' | 'ball' | 'me'

/** Ответ на сообщение: снимок оригинала — остаётся, даже если оригинал удалят */
export interface ReplyRef {
  id: string
  authorId: string
  /** Начало текста оригинала (до REPLY_SNIPPET символов) */
  content: string
}

/** Пересланное сообщение: кто написал оригинал, откуда он и когда */
export interface Forwarded {
  authorId: string
  /** «#общий · Nuntius», «личка» или название группы */
  from: string
  createdAt: number
}

export interface Message {
  id: string
  channelId: string
  authorId: string
  content: string
  createdAt: number
  flavor?: MessageFlavor
  /** Реакции: эмодзи → кто поставил (по порядку) */
  reactions?: Record<string, string[]>
  replyTo?: ReplyRef
  forwarded?: Forwarded
  /** Когда текст меняли в последний раз */
  editedAt?: number
  /** Кого упомянули (проверено при отправке): в тексте это <@id>, <@&idРоли>, @everyone, @here */
  mentions?: Mentions
  /** Прикреплённые файлы (снимок на момент отправки; пересылка ссылается на те же файлы) */
  attachments?: Attachment[]
  /** Ответ бота на слэш-команду: кто её вызвал и какую */
  interaction?: MessageInteraction
}

export interface MessageInteraction {
  userId: string
  command: string
}

/** Упоминания в сообщении. here — кто был в сети, когда написали @here */
export interface Mentions {
  users: string[]
  roles: string[]
  everyone: boolean
  here?: string[]
}

// --- загруженные файлы (сами файлы — в data/uploads, см. uploads.ts) ---

export type UploadKind = 'image' | 'video' | 'audio' | 'file'

export interface Upload {
  /** 128 бит случайности (32 hex-символа): адрес файла никто не угадает */
  id: string
  /** Расширение на диске — по настоящему типу файла, а не по имени (у неизвестных — bin) */
  ext: string
  ownerId: string
  /** Имя, с которым файл прислали (для скачивания) */
  name: string
  size: number
  /** Тип, определённый по содержимому файла */
  mime: string
  kind: UploadKind
  width?: number
  height?: number
  createdAt: number
  /** К чему прикреплён: id сообщения, 'avatar:<id>' / 'banner:<id>' — или null (неприкреплённое удалим через сутки) */
  attachedTo: string | null
}

/** Файл в сообщении — то, что видит клиент */
export interface Attachment {
  id: string
  url: string
  name: string
  size: number
  mime: string
  kind: UploadKind
  width?: number
  height?: number
}

export const REPLY_SNIPPET = 200
/** Больше разных реакций на одно сообщение не ставим */
export const MAX_REACTIONS = 20

interface Data {
  /** Логин нужен только при первой привязке. Его последующая смена не передаёт админку. */
  appOwnerId?: string
  users: User[]
  guilds: Guild[]
  relations: Relation[]
  dms: Dm[]
  messages: Message[]
  uploads: Upload[]
  /** Разовые переделки данных, которые уже сделаны (чтобы не повторять их при каждом запуске) */
  migrations: string[]
}

const DATA_FILE = resolve(dirname(fileURLToPath(import.meta.url)), '../data/db.json')

function load(): Data {
  const raw: Partial<Data> = existsSync(DATA_FILE) ? JSON.parse(readFileSync(DATA_FILE, 'utf8')) : {}
  // Дозаполняем поля, которых не было в старых версиях файла
  return {
    appOwnerId: raw.appOwnerId,
    users: (raw.users ?? []).map((u) => ({
      ...u,
      status: u.status ?? 'online',
      customStatus: u.customStatus ?? '',
      bio: u.bio ?? '',
      email: u.email ?? null,
      privacy: { ...DEFAULT_PRIVACY, ...u.privacy },
      tokenVersion: u.tokenVersion ?? 0,
      stats: { ...EMPTY_STATS, ...u.stats },
      badges: u.badges ?? {},
      eggs: u.eggs ?? {},
      tz: typeof u.tz === 'number' ? u.tz : null,
      verified: u.verified ?? false,
      admin: u.admin ?? false,
      banned: u.banned ?? false,
      privileges: { ...DEFAULT_PRIVILEGES, ...u.privileges },
      avatar: u.avatar ?? null,
      banner: u.banner ?? null,
      accent: u.accent ?? null,
    })),
    // общий сервер переименован вместе с приложением
    guilds: migrateGuilds(raw.guilds ?? []),
    relations: raw.relations ?? [],
    dms: (raw.dms ?? []).map((d) => ({ ...d, kind: d.kind ?? 'dm', name: d.name ?? '', ownerId: d.ownerId ?? null })),
    messages: raw.messages ?? [],
    uploads: raw.uploads ?? [],
    migrations: raw.migrations ?? [],
  }
}

function migrateGuilds(guilds: Guild[]): Guild[] {
  // общий сервер переименован вместе с приложением и помечен флагом (раньше им был просто первый)
  const hasLobby = guilds.some((g) => g.isLobby)
  return guilds.map((g, i) => {
    const lobby = g.isLobby || (!hasLobby && i === 0)
    // роли появились позже: у старых серверов есть только @everyone с правами по умолчанию
    const roles = g.roles?.length ? g.roles : [everyoneRole(g.id)]
    return {
      ...g,
      isLobby: lobby || undefined,
      name: lobby && g.name === 'Massanger' ? 'Nuntius' : g.name,
      roles: roles.map((r) => ({ ...r, permissions: (r.permissions ?? []).filter(isPermission) })),
      memberRoles: g.memberRoles ?? {},
      channels: g.channels.map((c) => ({ ...c, overrides: c.overrides ?? {} })),
    }
  })
}

/** Роль @everyone: есть у всех участников, её id совпадает с id сервера */
export const everyoneRole = (guildId: string): Role => ({
  id: guildId,
  name: '@everyone',
  color: null,
  hoist: false,
  permissions: [...DEFAULT_EVERYONE],
  position: 0,
})

const loadedVersion = versionOf(DATA_FILE)
const data = load()
const { save, beforeChange, flushNow, healthy } = createPersistence(DATA_FILE, data, loadedVersion)
export { flushNow, healthy as storageHealthy }

/** Сохранить изменения, сделанные прямо в объектах (переименования и т.п.) */
export const persist = save

const ownerLogin = process.env.NUNTIUS_OWNER?.trim().replace(/^@/, '').toLowerCase()
const explicitOwner = process.env.NUNTIUS_OWNER_ID?.trim()
function bindOwner() {
  if (data.appOwnerId && !explicitOwner) return
  const owner = data.users.find((u) => !u.bot && (explicitOwner
    ? u.id === explicitOwner
    : !ownerLogin || u.username.toLowerCase() === ownerLogin))
  if (explicitOwner && !owner) throw new Error('В базе нет пользователя из NUNTIUS_OWNER_ID. Проверь server/.env')
  if (owner && owner.id !== data.appOwnerId) {
    data.appOwnerId = owner.id
    save()
  }
}
bindOwner()

// Права «Прикреплять файлы» раньше не было: один раз выдаём его всем ролям, которые могут писать,
// иначе на старых серверах файлы смогли бы слать только владельцы. Дальше им управляют сами
if (!data.migrations.includes('attach-files')) {
  for (const g of data.guilds) {
    for (const r of g.roles) if (r.permissions.includes('SEND_MESSAGES') && !r.permissions.includes('ATTACH_FILES')) r.permissions.push('ATTACH_FILES')
  }
  data.migrations.push('attach-files')
  save()
}

// Счётчик сообщений для значков появился позже самих сообщений: при запуске досчитываем по базе
// (иначе у старых аккаунтов и после восстановления из бэкапа «Первое слово», «Болтун»… не выдаются)
{
  const written = new Map<string, number>()
  for (const m of data.messages) written.set(m.authorId, (written.get(m.authorId) ?? 0) + 1)
  for (const u of data.users) if (!u.bot) u.stats.messages = Math.max(u.stats.messages, written.get(u.id) ?? 0)
}

/** id всех ботов — чтобы на каждом событии не искать пользователя по списку */
const botIds = new Set(data.users.filter((u) => u.bot).map((u) => u.id))
export const isBot = (userId: string) => botIds.has(userId)
// права ботов считает permissions.ts: «Администратором» бот не бывает никогда
setBotCheck(isBot)

export const id = () => randomUUID()

/** Редкость значка для сортировки (задаёт badges.ts, чтобы store не зависел от каталога) */
let badgeRank: (id: string) => number = () => 0
export const setBadgeRank = (fn: (id: string) => number) => {
  badgeRank = fn
}

export function publicUser(u: User) {
  return {
    id: u.id,
    username: u.username,
    displayName: u.displayName,
    customStatus: u.customStatus,
    bio: u.bio,
    createdAt: u.createdAt,
    /** «Галочка» у имени */
    verified: u.verified,
    /** Номер регистрации: «пользователь №7» */
    number: userNumber(u.id),
    avatar: u.avatar,
    banner: u.banner,
    accent: u.accent,
    /** Полученные значки: сначала редкие, внутри — по времени получения */
    badges: Object.entries(u.badges)
      .map(([id, at]) => ({ id, at }))
      .sort((a, b) => badgeRank(b.id) - badgeRank(a.id) || a.at - b.at),
    /** Приложение рисует значок «БОТ» */
    ...(u.bot ? { bot: true as const } : {}),
  }
}
export type PublicUser = ReturnType<typeof publicUser>

// --- users ---

export const findUserByName = (username: string) =>
  data.users.find((u) => u.username.toLowerCase() === username.toLowerCase())

export const findUser = (userId: string) => data.users.find((u) => u.id === userId)

export const findUserByEmail = (email: string) => data.users.find((u) => u.email === email.trim().toLowerCase())

/** Новая запись пользователя со всеми полями по умолчанию (человек или бот) */
function blankUser(u: Pick<User, 'username' | 'displayName' | 'passwordHash' | 'email'>): User {
  return {
    ...u,
    id: id(),
    createdAt: Date.now(),
    status: 'online',
    customStatus: '',
    bio: '',
    privacy: { ...DEFAULT_PRIVACY },
    tokenVersion: 0,
    stats: { ...EMPTY_STATS },
    badges: {},
    eggs: {},
    tz: null,
    verified: false,
    admin: false,
    banned: false,
    privileges: { ...DEFAULT_PRIVILEGES },
    avatar: null,
    banner: null,
    accent: null,
  }
}

export function createUser(u: Pick<User, 'username' | 'displayName' | 'passwordHash' | 'email'>): User {
  const user = blankUser(u)
  data.users.push(user)
  if (!data.appOwnerId) bindOwner()
  // Все новые пользователи сразу попадают на общий сервер
  ensureLobby(user.id).memberIds.push(user.id)
  save()
  return user
}

export type UserPatch = Partial<
  Pick<
    User,
    | 'username'
    | 'displayName'
    | 'email'
    | 'status'
    | 'customStatus'
    | 'bio'
    | 'privacy'
    | 'passwordHash'
    | 'tokenVersion'
    | 'tz'
    | 'verified'
    | 'admin'
    | 'banned'
    | 'privileges'
    | 'avatar'
    | 'banner'
    | 'accent'
  >
>

export function updateUser(user: User, patch: UserPatch) {
  Object.assign(user, patch)
  save()
}

// --- боты ---

const TRANSLIT: Record<string, string> = Object.fromEntries(
  'а:a б:b в:v г:g д:d е:e ё:e ж:zh з:z и:i й:y к:k л:l м:m н:n о:o п:p р:r с:s т:t у:u ф:f х:h ц:c ч:ch ш:sh щ:sch ъ: ы:y ь: э:e ю:yu я:ya'
    .split(' ')
    .map((pair) => pair.split(':')),
)

/** Логин бота из имени: «Кубик» → kubik_bot, занят — kubik2_bot, kubik3_bot… */
function botUsername(name: string) {
  const slug =
    [...name.toLowerCase()]
      .map((ch) => TRANSLIT[ch] ?? ch)
      .join('')
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 24)
      .replace(/_+$/, '') || 'bot'
  for (let n = 1; ; n++) {
    const username = `${slug}${n > 1 ? n : ''}_bot`
    if (!findUserByName(username)) return username
  }
}

/** Новый бот: без почты и пароля, не на общем сервере. Токен выдаёт bots.ts */
export function createBot(ownerId: string, name: string): User {
  const user = blankUser({ username: botUsername(name), displayName: name, passwordHash: '', email: null })
  user.privacy = { dms: 'friends', friendRequests: 'nobody' }
  user.privileges = { createServers: false, createGroups: false }
  user.bot = { ownerId, tokenHash: '', description: '', public: false, commands: [], createdAt: user.createdAt }
  data.users.push(user)
  botIds.add(user.id)
  save()
  return user
}

/** Живые (не удалённые) боты человека */
export const botsOf = (ownerId: string) => data.users.filter((u) => u.bot && u.bot.ownerId === ownerId && !u.bot.deletedAt)

/**
 * Удалить бота: со всех серверов (вместе с его ролями), токен — недействителен.
 * Саму запись оставляем (помеченной), чтобы у его старых сообщений был автор. Возвращает серверы, где он был
 */
export function deleteBot(bot: User): Guild[] {
  const guilds = data.guilds.filter((g) => g.memberIds.includes(bot.id) || g.bots?.[bot.id])
  for (const guild of guilds) removeGuildMember(guild, bot.id)
  if (bot.bot) Object.assign(bot.bot, { tokenHash: '', commands: [], public: false, deletedAt: Date.now() })
  bot.banned = true
  save()
  return guilds
}

// --- guilds ---

function defaultChannels(): Channel[] {
  return [
    { id: id(), name: 'общий', type: 'text', overrides: {} },
    { id: id(), name: 'мемы', type: 'text', overrides: {} },
    { id: id(), name: 'Голосовой', type: 'voice', overrides: {} },
  ]
}

function newGuild(name: string, ownerId: string, memberIds: string[], isLobby?: true): Guild {
  const guildId = id()
  return {
    id: guildId,
    name,
    ownerId,
    channels: defaultChannels(),
    memberIds,
    createdAt: Date.now(),
    isLobby,
    roles: [everyoneRole(guildId)],
    memberRoles: {},
  }
}

function ensureLobby(ownerId: string): Guild {
  let lobby = data.guilds.find((g) => g.isLobby)
  if (!lobby) {
    lobby = newGuild('Nuntius', ownerId, [], true)
    data.guilds.push(lobby)
  }
  return lobby
}

export const findGuild = (guildId: string) => data.guilds.find((g) => g.id === guildId)

export const allGuilds = () => data.guilds

export const guildsOf = (userId: string) => data.guilds.filter((g) => g.memberIds.includes(userId))

export function createGuild(name: string, ownerId: string): Guild {
  const guild = newGuild(name, ownerId, [ownerId])
  data.guilds.push(guild)
  save()
  return guild
}

export function joinGuild(guildId: string, userId: string): Guild | undefined {
  const guild = findGuild(guildId)
  if (!guild) return undefined
  if (!guild.memberIds.includes(userId)) {
    guild.memberIds.push(userId)
    save()
  }
  return guild
}

/** Удалить сервер вместе с сообщениями его каналов */
export function deleteGuild(guild: Guild) {
  const channelIds = new Set(guild.channels.map((c) => c.id))
  data.guilds = data.guilds.filter((g) => g !== guild)
  unindexMessages(data.messages.filter((m) => channelIds.has(m.channelId)))
  data.messages = data.messages.filter((m) => !channelIds.has(m.channelId))
  save()
}

export function addChannel(guild: Guild, name: string, type: Channel['type']): Channel {
  const channel: Channel = { id: id(), name, type, overrides: {} }
  guild.channels.push(channel)
  save()
  return channel
}

export function removeChannel(guild: Guild, channelId: string) {
  guild.channels = guild.channels.filter((c) => c.id !== channelId)
  unindexMessages(data.messages.filter((m) => m.channelId === channelId))
  data.messages = data.messages.filter((m) => m.channelId !== channelId)
  save()
}

export function removeGuildMember(guild: Guild, userId: string) {
  guild.memberIds = guild.memberIds.filter((id) => id !== userId)
  delete guild.memberRoles[userId]
  // бот уходит вместе со своей ролью
  if (guild.bots?.[userId]) {
    delete guild.bots[userId]
    if (!Object.keys(guild.bots).length) delete guild.bots
  }
  for (const role of guild.roles.filter((r) => r.managed === userId)) removeRole(guild, role)
  save()
}

/** Удалить роль: вместе с ней уходят её выдачи и исключения в каналах */
export function removeRole(guild: Guild, role: Role) {
  guild.roles = guild.roles.filter((r) => r !== role)
  for (const [userId, ids] of Object.entries(guild.memberRoles)) {
    const left = ids.filter((id) => id !== role.id)
    if (left.length) guild.memberRoles[userId] = left
    else delete guild.memberRoles[userId]
  }
  for (const channel of guild.channels) delete channel.overrides[role.id]
  normalizePositions(guild)
  save()
}

export const shareGuild = (a: string, b: string) =>
  data.guilds.some((g) => g.memberIds.includes(a) && g.memberIds.includes(b))

// --- друзья ---

export const relationBetween = (a: string, b: string) =>
  data.relations.find((r) => (r.from === a && r.to === b) || (r.from === b && r.to === a))

export const relationsOf = (userId: string) => data.relations.filter((r) => r.from === userId || r.to === userId)

export const areFriends = (a: string, b: string) => relationBetween(a, b)?.state === 'friends'

export function addRelation(from: string, to: string): Relation {
  const relation: Relation = { id: id(), from, to, state: 'pending', createdAt: Date.now() }
  data.relations.push(relation)
  save()
  return relation
}

export function acceptRelation(relation: Relation) {
  relation.state = 'friends'
  save()
}

export function removeRelation(relation: Relation) {
  data.relations = data.relations.filter((r) => r !== relation)
  save()
}

// --- личные сообщения ---

export const findDm = (dmId: string) => data.dms.find((d) => d.id === dmId)

export const dmsOf = (userId: string) => data.dms.filter((d) => d.memberIds.includes(userId))

export function openDm(a: string, b: string): Dm {
  let dm = data.dms.find((d) => d.kind === 'dm' && d.memberIds.includes(a) && d.memberIds.includes(b))
  if (!dm) {
    dm = { id: id(), kind: 'dm', memberIds: [a, b], name: '', ownerId: null, createdAt: Date.now(), lastMessageAt: 0 }
    data.dms.push(dm)
    save()
  }
  return dm
}

export function createGroup(ownerId: string, memberIds: string[], name: string): Dm {
  const now = Date.now()
  const group: Dm = { id: id(), kind: 'group', memberIds: [ownerId, ...memberIds], name, ownerId, createdAt: now, lastMessageAt: now }
  data.dms.push(group)
  save()
  return group
}

/** Удалить переписку целиком (группа опустела) */
export function deleteDm(dm: Dm) {
  data.dms = data.dms.filter((d) => d !== dm)
  unindexMessages(data.messages.filter((m) => m.channelId === dm.id))
  data.messages = data.messages.filter((m) => m.channelId !== dm.id)
  save()
}

// --- каналы: общий доступ к серверным каналам и личкам ---

export type ChannelAccess = { kind: 'guild'; guild: Guild; channel: Channel } | { kind: 'dm'; dm: Dm }

/** Где находится канал — без проверки, кто спрашивает (для админки и рассылок) */
export function locateChannel(channelId: string): ChannelAccess | undefined {
  const dm = findDm(channelId)
  if (dm) return { kind: 'dm', dm }
  for (const guild of data.guilds) {
    const channel = guild.channels.find((c) => c.id === channelId)
    if (channel) return { kind: 'guild', guild, channel }
  }
  return undefined
}

/** Видит ли человек канал: участник лички — или участник сервера с правом VIEW_CHANNEL */
export const canSee = (access: ChannelAccess, userId: string) =>
  access.kind === 'dm' ? access.dm.memberIds.includes(userId) : canView(access.guild, access.channel, userId)

/** Кто видит канал (им и уходят его события) */
export const viewersOf = (access: ChannelAccess) =>
  access.kind === 'dm' ? access.dm.memberIds : access.guild.memberIds.filter((id) => canView(access.guild, access.channel, id))

/** Канал, если человек его видит (серверный — только с правом VIEW_CHANNEL) */
export function channelAccess(channelId: string, userId: string): ChannelAccess | undefined {
  const access = locateChannel(channelId)
  return access && canSee(access, userId) ? access : undefined
}

// --- messages ---

// Индексы содержат только ссылки. Источник порядка — массив базы, включая сообщения
// с одинаковой миллисекундой создания.
const byChannel = new Map<string, Message[]>()
const byId = new Map<string, Message>()
function indexMessage(message: Message) {
  let list = byChannel.get(message.channelId)
  if (!list) byChannel.set(message.channelId, (list = []))
  list.push(message)
  byId.set(message.id, message)
}
for (const message of data.messages) indexMessage(message)

/** Писал ли человек в этот канал хоть раз */
export const hasWritten = (channelId: string, userId: string) => byChannel.get(channelId)?.some((m) => m.authorId === userId) ?? false

export function messagePage(channelId: string, mode: 'latest' | 'before' | 'after' | 'around', anchor?: string, limit = 150) {
  const list = byChannel.get(channelId) ?? []
  const cursor = mode === 'latest' ? list.length : list.findIndex((m) => m.id === anchor)
  if (cursor < 0) return undefined
  const end = mode === 'after' ? Math.min(list.length, cursor + 1 + limit)
    : mode === 'around' ? Math.min(list.length, Math.max(limit, cursor + Math.ceil(limit / 2)))
      : cursor
  const start = mode === 'after' ? cursor + 1 : Math.max(0, end - limit)
  return { messages: list.slice(start, end), hasOlder: start > 0, hasNewer: end < list.length }
}

/** До limit сообщений канала перед сообщением beforeId (без него — последние); новые в конце. undefined — beforeId не из этого канала */
export function messagesBefore(channelId: string, limit: number, beforeId?: string): Message[] | undefined {
  return messagePage(channelId, beforeId === undefined ? 'latest' : 'before', beforeId, limit)?.messages
}

/** Автор служебных сообщений («теперь вы друзья» и т.п.) */
export const SYSTEM_AUTHOR = 'system'

/** Обрезать текст, не разрывая эмодзи пополам (суррогатную пару) */
export function snip(text: string, max: number) {
  if (text.length <= max) return text
  const cut = text.slice(0, max)
  return /[\uD800-\uDBFF]$/.test(cut) ? cut.slice(0, -1) : cut
}

/** Снимок сообщения для ответа на него */
export const replyRef = (m: Message): ReplyRef => ({ id: m.id, authorId: m.authorId, content: snip(m.content || attachmentsLabel(m.attachments), REPLY_SNIPPET) })

export function addMessage(
  channelId: string,
  authorId: string,
  content: string,
  flavor?: MessageFlavor,
  extra: Pick<Message, 'replyTo' | 'forwarded' | 'mentions' | 'interaction'> = {},
): Message {
  const message: Message = {
    id: id(),
    channelId,
    authorId,
    content,
    createdAt: Date.now(),
    ...(flavor ? { flavor } : {}),
    ...(extra.replyTo ? { replyTo: extra.replyTo } : {}),
    ...(extra.forwarded ? { forwarded: extra.forwarded } : {}),
    ...(extra.mentions ? { mentions: extra.mentions } : {}),
    ...(extra.interaction ? { interaction: extra.interaction } : {}),
  }
  data.messages.push(message)
  indexMessage(message)
  const dm = findDm(channelId)
  if (dm) dm.lastMessageAt = message.createdAt
  save()
  return message
}

export const findMessage = (messageId: string) => byId.get(messageId)

export function deleteMessage(message: Message) {
  data.messages = data.messages.filter((m) => m !== message)
  unindexMessages([message])
  save()
}

/**
 * Поставить / снять свою реакцию. 'limit' — на сообщении уже MAX_REACTIONS разных эмодзи.
 * Пустые списки и пустой объект реакций не храним.
 */
export function toggleReaction(message: Message, emoji: string, userId: string): 'added' | 'removed' | 'limit' {
  beforeChange(message)
  const reactions = message.reactions ?? {}
  const list = reactions[emoji] ?? []
  if (list.includes(userId)) {
    const rest = list.filter((id) => id !== userId)
    if (rest.length) reactions[emoji] = rest
    else delete reactions[emoji]
    if (Object.keys(reactions).length) message.reactions = reactions
    else delete message.reactions
    save()
    return 'removed'
  }
  if (!reactions[emoji] && Object.keys(reactions).length >= MAX_REACTIONS) return 'limit'
  reactions[emoji] = [...list, userId]
  message.reactions = reactions
  save()
  return 'added'
}

export function editMessage(message: Message, content: string, mentions?: Mentions) {
  beforeChange(message)
  message.content = content
  message.editedAt = Date.now()
  if (mentions) message.mentions = mentions
  else delete message.mentions
  save()
}

// --- загруженные файлы ---

const uploadIndex = new Map(data.uploads.map((u) => [u.id, u]))
// После пересылки один файл виден в нескольких чатах. Проверяем каждую действующую ссылку,
// а не только attachedTo (оно может указывать на уже удалённый оригинал).
const attachmentRefs = new Map<string, Set<Message>>()
function indexAttachments(message: Message) {
  for (const { id } of message.attachments ?? []) {
    let refs = attachmentRefs.get(id)
    if (!refs) attachmentRefs.set(id, (refs = new Set()))
    refs.add(message)
  }
}
for (const message of data.messages) indexAttachments(message)

export function canAccessUpload(upload: Upload, userId: string): boolean {
  if (!upload.attachedTo) return upload.ownerId === userId
  if (/^(avatar|banner):/.test(upload.attachedTo)) {
    const profile = findUser(upload.attachedTo.split(':')[1])
    if (profile && [profile.avatar, profile.banner].includes(fileUrl(upload))) return true
  }
  for (const m of attachmentRefs.get(upload.id) ?? []) {
    const access = channelAccess(m.channelId, userId)
    if (!access) continue
    if (!isBot(userId)) return true
    if (access.kind !== 'guild') continue
    const bot = access.guild.bots?.[userId]
    if (bot && (bot.readMessages || m.mentions?.users.includes(userId) || m.replyTo?.authorId === userId)) return true
  }
  return false
}

export const allUploads = () => data.uploads

export const findUpload = (uploadId: string) => uploadIndex.get(uploadId)

/** Адрес файла. Право чтения проверяется отдельно при каждом запросе. */
export const fileUrl = (u: Pick<Upload, 'id' | 'ext'>) => `/files/${u.id}.${u.ext}`

/** id файла из его адреса (/files/<id>.<ext>) */
export const uploadIdOf = (url: string | null | undefined) => /^\/files\/([0-9a-f]{32})\./.exec(url ?? '')?.[1]

export function addUpload(u: Upload) {
  data.uploads.push(u)
  uploadIndex.set(u.id, u)
  save()
}

export function removeUpload(u: Upload) {
  data.uploads = data.uploads.filter((x) => x !== u)
  uploadIndex.delete(u.id)
  save()
}

export function markUpload(u: Upload, attachedTo: string | null) {
  beforeChange(u)
  u.attachedTo = attachedTo
  save()
}

export const attachmentOf = (u: Upload): Attachment => ({
  id: u.id,
  url: fileUrl(u),
  name: u.name,
  size: u.size,
  mime: u.mime,
  kind: u.kind,
  ...(u.width && u.height ? { width: u.width, height: u.height } : {}),
})

/** Прикрепить файлы к только что созданному сообщению (или скопировать при пересылке) */
export function setAttachments(message: Message, list: Attachment[]) {
  if (!list.length) return
  beforeChange(message)
  message.attachments = list
  indexAttachments(message)
  for (const a of list) {
    const u = findUpload(a.id)
    if (u && !u.attachedTo) markUpload(u, message.id)
  }
  save()
}

/** id всех файлов, на которые что-то ссылается: сообщения, аватарки и баннеры */
export function referencedUploads(): Set<string> {
  const out = new Set(attachmentRefs.keys())
  for (const u of data.users) {
    for (const url of [u.avatar, u.banner]) {
      const id = uploadIdOf(url)
      if (id) out.add(id)
    }
  }
  return out
}

/** «📷 Фото», «🎬 Видео», «📎 Файл» — вместо текста там, где сообщение из одних вложений */
export function attachmentsLabel(list: Attachment[] | undefined): string {
  if (!list?.length) return ''
  const n = list.length
  const all = (kind: UploadKind) => list.every((a) => a.kind === kind)
  if (all('image')) return n > 1 ? `📷 ${n} фото` : '📷 Фото'
  if (all('video')) return n > 1 ? `🎬 ${n} видео` : '🎬 Видео'
  if (all('audio')) return n > 1 ? `🎵 Аудио ×${n}` : '🎵 Аудио'
  return n > 1 ? `📎 Файлы ×${n}` : '📎 Файл'
}

/** Сообщения удалены — их файлы, на которые больше никто не ссылается, удаляет uploads.ts */
let onFilesReleased: (ids: string[]) => void = () => {}
export const setFilesReleased = (fn: (ids: string[]) => void) => {
  onFilesReleased = fn
}

/** Индексы обновляем сразу. Уборка файлов выполняется после удаления всех сообщений. */
function unindexMessages(messages: Message[]) {
  const affected = new Set<string>()
  for (const m of messages) {
    byId.delete(m.id)
    affected.add(m.channelId)
    for (const a of m.attachments ?? []) {
      const refs = attachmentRefs.get(a.id)
      refs?.delete(m)
      if (!refs?.size) attachmentRefs.delete(a.id)
    }
  }
  for (const id of affected) {
    const remaining = byChannel.get(id)?.filter((m) => byId.has(m.id))
    if (remaining?.length) byChannel.set(id, remaining)
    else byChannel.delete(id)
  }
  const ids = messages.flatMap((m) => (m.attachments ?? []).map((a) => a.id))
  if (ids.length) setImmediate(() => onFilesReleased(ids))
}

// --- для значков и админки ---

export const allUsers = () => data.users

/** Порядковый номер регистрации: 1 — самый первый человек в Nuntius. Боты номера не занимают (у них 0) */
export function userNumber(userId: string) {
  let n = 0
  for (const u of data.users) {
    if (u.bot) continue
    n++
    if (u.id === userId) return n
  }
  return 0
}

export const isAppOwner = (user: User) => !user.bot && user.id === data.appOwnerId

/** Админ приложения; бот — никогда */
export const isAdmin = (user: User) => !user.bot && (user.admin || isAppOwner(user))

/** Общий аккаунт Яндекса предоставлен владельцем Nuntius. Заявка в друзья доступа не даёт. */
export function canUseYandex(userId: string) {
  const user = findUser(userId)
  return Boolean(user && !user.banned && !user.bot && (isAdmin(user) || (data.appOwnerId && areFriends(userId, data.appOwnerId))))
}

export const counts = () => ({
  users: data.users.length - botIds.size,
  bots: botIds.size,
  guilds: data.guilds.length,
  groups: data.dms.filter((d) => d.kind === 'group').length,
  dms: data.dms.filter((d) => d.kind === 'dm').length,
  messages: data.messages.length,
})
