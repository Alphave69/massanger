import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { Express, Request, Response } from 'express'
import type { Server } from 'socket.io'
import { requireAuth, type AuthedRequest } from './auth.js'
import { requireAdmin } from './admin.js'
import * as store from './store.js'
import { guildFor, type Fail } from './guilds.js'
import { grantProblem, MAX_ROLES } from './roles.js'
import { serializeGuild } from './guildView.js'
import { canKick, guildPermissions, hasGuildPermission, highestPosition, isEveryone, isPermission, normalizePositions, permList, type Permission } from './permissions.js'
import { botJoined, dropBot, isBotOnline } from './botGateway.js'
import { clearProfileImage, setProfileImage } from './uploads.js'
import { RateLimiter } from './ratelimit.js'

/**
 * Боты: токены, «Мои боты» (владелец) и боты на сервере (админ сервера). Договор — docs/BOTS.md.
 * Всё здесь — с токеном человека; сам бот ходит в Bot API (botApi.ts) и gateway (botGateway.ts).
 */

export const MAX_BOTS_PER_OWNER = 5
export const MAX_BOTS_PER_GUILD = 10
/** Создать-удалить-создать по кругу нельзя: записи удалённых ботов остаются в базе */
const createsPerDay = new RateLimiter(10, 24 * 60 * 60_000)

// ============ токен ============

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex')
const TOKEN_RE = /^nbt_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/

/** Новый токен бота: nbt_<id>.<32 случайных байта>. Храним только SHA-256 секрета — старый токен сразу недействителен */
export function issueToken(bot: store.User): string {
  const secret = randomBytes(32).toString('base64url')
  if (bot.bot) bot.bot.tokenHash = sha256(secret)
  store.persist()
  return `nbt_${bot.id}.${secret}`
}

/** Можно ли сейчас работать от имени бота: не удалён, не заблокирован, и его владелец тоже не заблокирован */
export function botUsable(bot: store.User | undefined): bot is store.User & { bot: store.BotInfo } {
  if (!bot?.bot || bot.bot.deletedAt || bot.banned) return false
  const owner = store.findUser(bot.bot.ownerId)
  return Boolean(owner && !owner.banned && store.isAdmin(owner))
}

/** Бот по токену; undefined — неверный, сброшенный, бот удалён или заблокирован */
export function botFromToken(token: unknown): (store.User & { bot: store.BotInfo }) | undefined {
  const m = typeof token === 'string' ? TOKEN_RE.exec(token) : null
  if (!m) return undefined
  const bot = store.findUser(m[1])
  if (!botUsable(bot) || !/^[0-9a-f]{64}$/.test(bot.bot.tokenHash)) return undefined
  // сравнение за одинаковое время: по скорости ответа секрет не подобрать
  const ok = timingSafeEqual(Buffer.from(sha256(m[2]), 'hex'), Buffer.from(bot.bot.tokenHash, 'hex'))
  return ok ? bot : undefined
}

// ============ как бота показываем ============

/** Мой бот (Настройки → Боты) */
const ownView = (bot: store.User) => ({
  ...store.publicUser(bot),
  bot: true as const,
  description: bot.bot?.description ?? '',
  public: Boolean(bot.bot?.public),
  commands: bot.bot?.commands ?? [],
  banned: bot.banned,
  online: isBotOnline(bot.id),
  guilds: store.guildsOf(bot.id).length,
})

/** Бот на сервере (настройки сервера → Боты) */
function guildBotView(guild: store.Guild, botId: string) {
  const entry = guild.bots?.[botId]
  const bot = store.findUser(botId)
  if (!entry || !bot) return null
  return {
    bot: { ...store.publicUser(bot), description: bot.bot?.description ?? '' },
    roleId: entry.roleId,
    readMessages: entry.readMessages,
    addedBy: entry.addedBy,
    addedAt: entry.addedAt,
    online: isBotOnline(botId),
    permissions: guild.roles.find((r) => r.id === entry.roleId)?.permissions ?? [],
  }
}

/** Имя бота / его роли: как имя человека — до 32 символов, без лишних пробелов */
const cleanName = (raw: unknown) => (typeof raw === 'string' ? raw.trim().replace(/\s+/g, ' ').slice(0, 32) : '')

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

interface Deps {
  io: Server
  fail: Fail
  emitGuild: (guild: store.Guild) => void
  /** Профиль бота поменялся — разослать (как у людей) */
  changed: (user: store.User) => void
  /** Убрать участника с сервера (guilds.ts): для бота — вместе с его ролью, и сказать ему guild:leave */
  dropMember: (guild: store.Guild, userId: string, reason: 'left' | 'kicked') => void
}

export function registerBotRoutes(app: Express, { io, fail, emitGuild, changed, dropMember }: Deps) {
  const userOf = (req: Request) => (req as AuthedRequest).user

  /** Мой (живой) бот из :id. Чужой и несуществующий — одинаково 404 */
  function myBot(req: Request, res: Response) {
    const bot = store.findUser(String(req.params.id))
    if (!bot?.bot || bot.bot.deletedAt || bot.bot.ownerId !== userOf(req).id) return void fail(res, 404, 'Бот не найден')
    return bot
  }

  // ============ мои боты ============

  app.get('/api/bots', requireAuth, requireAdmin, (req, res) => {
    res.json({ bots: store.botsOf(userOf(req).id).map(ownView) })
  })

  app.post('/api/bots', requireAuth, requireAdmin, (req, res) => {
    const user = userOf(req)
    const name = cleanName(req.body?.name)
    if (!name) return fail(res, 400, 'Укажи имя бота')
    if (store.botsOf(user.id).length >= MAX_BOTS_PER_OWNER) return fail(res, 400, `У тебя уже ${MAX_BOTS_PER_OWNER} ботов — это максимум`)
    if (createsPerDay.retryAfter(user.id)) return fail(res, 429, 'Слишком много новых ботов за сутки — попробуй завтра')
    createsPerDay.hit(user.id)
    const bot = store.createBot(user.id, name)
    const token = issueToken(bot)
    res.json({ bot: ownView(bot), token })
  })

  app.patch('/api/bots/:id', requireAuth, requireAdmin, (req, res) => {
    const bot = myBot(req, res)
    if (!bot?.bot) return
    const { displayName, description } = req.body ?? {}
    const isPublic: unknown = req.body?.public
    const patch: store.UserPatch = {}
    if (displayName !== undefined) {
      const name = cleanName(displayName)
      if (!name) return fail(res, 400, 'Имя не может быть пустым')
      patch.displayName = name
    }
    if (description !== undefined && typeof description !== 'string') return fail(res, 400, 'Неверное описание')
    if (isPublic !== undefined && typeof isPublic !== 'boolean') return fail(res, 400, 'Неверная настройка «Публичный»')
    if (typeof description === 'string') bot.bot.description = description.trim().slice(0, 190)
    if (typeof isPublic === 'boolean') bot.bot.public = isPublic
    store.updateUser(bot, patch)
    changed(bot)
    res.json({ bot: ownView(bot) })
  })

  /** Новый токен: старый сразу перестаёт работать, подключённый бот отключается */
  app.post('/api/bots/:id/token', requireAuth, requireAdmin, (req, res) => {
    const bot = myBot(req, res)
    if (!bot) return
    const token = issueToken(bot)
    dropBot(io, bot.id)
    res.json({ token })
  })

  /** Аватарка бота — своя загруженная картинка владельца, лимиты те же, что у аватарки человека */
  app.post('/api/bots/:id/avatar', requireAuth, requireAdmin, (req, res) => {
    const bot = myBot(req, res)
    if (!bot) return
    const problem = setProfileImage(bot, 'avatar', req.body?.uploadId, userOf(req).id)
    if (problem) return fail(res, problem.status, problem.error)
    changed(bot)
    res.json({ bot: ownView(bot) })
  })

  app.delete('/api/bots/:id/avatar', requireAuth, requireAdmin, (req, res) => {
    const bot = myBot(req, res)
    if (!bot) return
    clearProfileImage(bot, 'avatar')
    changed(bot)
    res.json({ bot: ownView(bot) })
  })

  /** Удалить бота: со всех серверов вместе с ролями, токен — недействителен, подключение — рвём */
  app.delete('/api/bots/:id', requireAuth, requireAdmin, (req, res) => {
    const bot = myBot(req, res)
    if (!bot) return
    for (const guild of store.guildsOf(bot.id)) dropMember(guild, bot.id, 'kicked')
    for (const guild of store.deleteBot(bot)) emitGuild(guild)
    dropBot(io, bot.id)
    changed(bot)
    res.json({ ok: true })
  })

  /** Что показать в окне «Добавить бота»: чужой непубличный — как будто его нет */
  app.get('/api/bots/lookup/:id', requireAuth, requireAdmin, (req, res) => {
    const user = userOf(req)
    const bot = store.findUser(String(req.params.id))
    if (!botUsable(bot) || (!bot.bot.public && bot.bot.ownerId !== user.id)) return fail(res, 404, 'Бот не найден')
    const owner = store.findUser(bot.bot.ownerId)
    res.json({
      bot: { ...store.publicUser(bot), description: bot.bot.description, public: bot.bot.public, commands: bot.bot.commands },
      owner: owner ? store.publicUser(owner) : null,
    })
  })

  // ============ боты на сервере ============

  app.get('/api/guilds/:id/bots', requireAuth, requireAdmin, (req, res) => {
    const guild = guildFor(req, res, fail, 'MANAGE_SERVER')
    if (!guild) return
    res.json({ bots: Object.keys(guild.bots ?? {}).flatMap((id) => guildBotView(guild, id) ?? []) })
  })

  /**
   * Добавить бота: право «Управлять сервером», бот публичный или свой.
   * Права бота — только из тех, что есть у добавляющего, «Администратор» — никогда.
   * Его роль встаёт сразу под самой высокой ролью добавляющего (у владельца — на самый верх)
   */
  app.post('/api/guilds/:id/bots', requireAuth, requireAdmin, (req, res) => {
    const guild = guildFor(req, res, fail, 'MANAGE_SERVER')
    if (!guild) return
    const user = userOf(req)
    const body: unknown = req.body
    if (!isObject(body) || typeof body.botId !== 'string') return fail(res, 400, 'Укажи, какого бота добавить')
    const rawPerms = body.permissions ?? []
    if (!Array.isArray(rawPerms) || !rawPerms.every(isPermission)) return fail(res, 400, 'Неверный список прав')
    if (body.readMessages !== undefined && typeof body.readMessages !== 'boolean') return fail(res, 400, 'Неверная настройка «Читать все сообщения»')
    const readMessages = body.readMessages === true
    const permissions: Permission[] = permList(rawPerms.filter((p) => p !== 'ADMINISTRATOR'))

    const bot = store.findUser(body.botId)
    if (!botUsable(bot) || (!bot.bot.public && bot.bot.ownerId !== user.id)) return fail(res, 404, 'Бот не найден')
    if (guild.memberIds.includes(bot.id)) return fail(res, 409, 'Этот бот уже на сервере')
    if (Object.keys(guild.bots ?? {}).length >= MAX_BOTS_PER_GUILD) return fail(res, 400, `На сервере уже ${MAX_BOTS_PER_GUILD} ботов — это максимум`)
    if (guild.roles.length - 1 >= MAX_ROLES) return fail(res, 400, `На сервере уже ${MAX_ROLES} ролей — роли для бота нет места`)
    const problem = grantProblem(guild, user.id, permissions, guildPermissions(guild, user.id))
    if (problem) return fail(res, 403, problem)

    normalizePositions(guild)
    const top = highestPosition(guild, user.id)
    if (top <= 0) return fail(res, 403, 'Роль бота встаёт под твоей самой высокой ролью — а своих ролей у тебя пока нет')
    let position = guild.roles.length // выше всех: у остальных позиции 1…n
    if (top !== Infinity) {
      position = top
      for (const r of guild.roles) if (!isEveryone(guild, r) && r.position >= top) r.position++
    }
    const role: store.Role = {
      id: store.id(),
      name: bot.displayName.slice(0, 32),
      color: null,
      hoist: false,
      mentionable: false,
      permissions,
      position,
      managed: bot.id,
    }
    guild.roles.push(role)
    guild.memberIds.push(bot.id)
    guild.memberRoles[bot.id] = [role.id]
    guild.bots = { ...guild.bots, [bot.id]: { roleId: role.id, readMessages, addedBy: user.id, addedAt: Date.now() } }
    store.persist()
    emitGuild(guild)
    botJoined(io, bot.id, guild)
    res.json({ guild: serializeGuild(guild, user.id), bot: guildBotView(guild, bot.id) })
  })

  /** «Читать все сообщения» — решает админ сервера */
  app.patch('/api/guilds/:id/bots/:botId', requireAuth, requireAdmin, (req, res) => {
    const guild = guildFor(req, res, fail, 'MANAGE_SERVER')
    if (!guild) return
    const entry = guild.bots?.[String(req.params.botId)]
    if (!entry) return fail(res, 404, 'Такого бота на сервере нет')
    const readMessages: unknown = req.body?.readMessages
    if (typeof readMessages !== 'boolean') return fail(res, 400, 'Неверная настройка «Читать все сообщения»')
    entry.readMessages = readMessages
    store.persist()
    emitGuild(guild)
    const botId = String(req.params.botId)
    res.json({ guild: serializeGuild(guild, userOf(req).id), bot: guildBotView(guild, botId) })
  })

  /** Убрать бота с сервера: «Управлять сервером» — или «Выгонять» (тогда бот должен быть ниже тебя) */
  app.delete('/api/guilds/:id/bots/:botId', requireAuth, requireAdmin, (req, res) => {
    const guild = guildFor(req, res, fail, 'MANAGE_SERVER')
    if (!guild) return
    const user = userOf(req)
    const botId = String(req.params.botId)
    if (!hasGuildPermission(guild, user.id, 'MANAGE_SERVER') && !hasGuildPermission(guild, user.id, 'KICK_MEMBERS')) {
      return fail(res, 403, 'Нет права убирать ботов с сервера')
    }
    if (!guild.bots?.[botId]) return fail(res, 404, 'Такого бота на сервере нет')
    if (!hasGuildPermission(guild, user.id, 'MANAGE_SERVER') && !canKick(guild, user.id, botId)) return fail(res, 403, 'Роль бота не ниже твоей — убрать его нельзя')
    dropMember(guild, botId, 'kicked')
    res.json({ guild: serializeGuild(guild, user.id) })
  })
}

