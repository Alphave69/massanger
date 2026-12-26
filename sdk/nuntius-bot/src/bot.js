import { EventEmitter } from 'node:events'
import { io } from 'socket.io-client'
import { NuntiusApiError } from './errors.js'
import { RestClient } from './rest.js'
import { checkCommandList, normalizeCommand, normalizeOptions } from './commands.js'
import { CommandContext, Message } from './structures.js'
import { makeLog, normalizeUrl, parseToken, shortText } from './util.js'

export const VERSION = '0.1.0'
export const MAX_MESSAGE_LENGTH = 4000

/**
 * @typedef {import('../index.js').BotOptions} BotOptions
 * @typedef {import('../index.js').CommandDefinition} CommandDefinition
 * @typedef {import('../index.js').CommandHandler} CommandHandler
 * @typedef {import('../index.js').BotUser} BotUser
 * @typedef {import('../index.js').GuildRef} GuildRef
 */

/** События gateway → события библиотеки */
const EVENTS = {
  'message:create': 'message',
  'message:update': 'messageUpdate',
  'message:delete': 'messageDelete',
  'member:add': 'memberAdd',
  'member:remove': 'memberRemove',
  'guild:join': 'guildJoin',
  'guild:leave': 'guildLeave',
}

/** Текст сообщения: строка 1–4000 символов (число превращаем в строку) */
function checkContent(content, what = 'Текст сообщения') {
  if (typeof content === 'number' || typeof content === 'bigint') content = String(content)
  if (typeof content !== 'string') throw new TypeError(`${what} — строка`)
  if (!content.trim()) throw new TypeError(`${what} пустой`)
  if (content.length > MAX_MESSAGE_LENGTH) throw new RangeError(`${what} длиннее ${MAX_MESSAGE_LENGTH} символов (${content.length})`)
  return content
}

/** id для пути: непустая строка без «/» */
function checkId(value, what) {
  if (typeof value === 'number') value = String(value)
  if (typeof value !== 'string' || !value || value.includes('/') || value.length > 128) throw new TypeError(`Нужен ${what} (строка)`)
  return encodeURIComponent(value)
}

/** Ответ сервера бывает { message: {...} } или сразу сообщением */
function unwrap(res, key) {
  if (res && typeof res === 'object' && !Array.isArray(res) && res[key] && typeof res[key] === 'object') return res[key]
  return res
}

/**
 * Бот Nuntius: команды, события, методы Bot API.
 *
 * ```js
 * const bot = new Bot({ token: process.env.NUNTIUS_TOKEN, url: process.env.NUNTIUS_URL })
 * bot.command({ name: 'ping', description: 'Проверка' }, (ctx) => ctx.reply('pong'))
 * await bot.start()
 * ```
 */
export class Bot extends EventEmitter {
  /**
   * Паузы перед повтором, если gateway ответил rate_limited (мс). Сервер пускает ~10 подключений
   * в минуту: к третьему повтору (через 65 с) окно гарантированно освободится; дальше — раз в минуту
   */
  static RATE_LIMITED_DELAYS = [20_000, 20_000, 25_000, 60_000]

  /** @type {string} */
  #token
  /** @type {Map<string, { def: CommandDefinition, handler: CommandHandler }>} */
  #commands = new Map()
  /** @type {import('socket.io-client').Socket | null} */
  #socket = null
  /** @type {Promise<Bot> | null} */
  #starting = null
  #started = false
  #stopped = false
  /** @type {ReturnType<typeof setTimeout> | null} */
  #syncTimer = null
  #readyCount = 0
  /** @type {((err: Error) => void) | null} */
  #abortConnect = null
  /** Сколько раз подряд сервер ответил rate_limited на подключение */
  #limited = 0
  /** @type {ReturnType<typeof setTimeout> | null} */
  #retryTimer = null

  /** @param {BotOptions} options */
  constructor(options) {
    super()
    if (!options || typeof options !== 'object') throw new TypeError('new Bot({ token, url }) — нужны токен бота и адрес сервера')
    const { token, botId } = parseToken(options.token)
    this.#token = token
    /** Адрес сайта без / на конце */
    this.url = normalizeUrl(options.url)
    /** id бота (известен из токена ещё до подключения) */
    this.id = botId
    /** Бот как пользователь — после start() */
    /** @type {BotUser | null} */
    this.user = null
    /** Серверы, где есть бот — после start(), обновляются по guildJoin/guildLeave */
    /** @type {GuildRef[]} */
    this.guilds = []
    this.options = {
      syncCommands: options.syncCommands !== false,
      readyTimeout: options.readyTimeout ?? 60_000,
      socketOptions: options.socketOptions ?? {},
    }
    this.log = makeLog(options.logger, () => this.#token, options.debug === true)
    this.rest = new RestClient({
      url: this.url,
      token,
      log: this.log,
      maxRetries: options.rest?.maxRetries,
      maxRetryAfter: options.rest?.maxRetryAfter,
      timeout: options.rest?.timeout,
      rateLimit: options.rest?.rateLimit,
      fetch: options.rest?.fetch,
      userAgent: `nuntius-bot/${VERSION} (Node ${process.versions.node})`,
    })
  }

  /** Подключён ли поток событий прямо сейчас */
  get connected() {
    return !!this.#socket?.connected
  }

  // ============ команды ============

  /**
   * Объявить слэш-команду. На сервер список уходит в start() (PUT /commands);
   * если бот уже запущен — чуть позже, одним запросом.
   * @param {CommandDefinition | string} definition
   * @param {CommandHandler} handler
   */
  command(definition, handler) {
    const def = normalizeCommand(definition)
    if (typeof handler !== 'function') throw new TypeError(`/${def.name}: второй аргумент — функция-обработчик (ctx) => …`)
    const next = new Map(this.#commands)
    next.set(def.name, { def, handler })
    checkCommandList([...next.values()].map((c) => c.def))
    this.#commands = next
    if (this.#started && this.options.syncCommands) this.#scheduleSync()
    return this
  }

  /** Описания команд — в том виде, в каком уходят на сервер */
  get commands() {
    return [...this.#commands.values()].map((c) => c.def)
  }

  /** Отправить список команд на сервер (PUT /commands) — заменяет прежний */
  async syncCommands() {
    if (this.#syncTimer) clearTimeout(this.#syncTimer)
    this.#syncTimer = null
    const list = this.commands
    await this.rest.request('PUT', '/commands', { body: list })
    this.log.info(list.length ? `команды на сервере: ${list.map((c) => `/${c.name}`).join(', ')}` : 'команд нет — список на сервере очищен')
    return list
  }

  #scheduleSync() {
    if (this.#syncTimer) clearTimeout(this.#syncTimer)
    this.#syncTimer = setTimeout(() => {
      this.#syncTimer = null
      this.syncCommands().catch((err) => this.#report(err, 'регистрация команд'))
    }, 200)
  }

  // ============ запуск ============

  /**
   * Запустить бота: проверить токен (GET /me), зарегистрировать команды (PUT /commands),
   * подключиться к gateway. Промис выполняется, когда сервер прислал ready.
   * @returns {Promise<Bot>}
   */
  start() {
    if (this.#starting) return this.#starting
    this.#stopped = false
    this.#starting = (async () => {
      const me = await this.me()
      this.#applyMe(me)
      if (this.options.syncCommands) await this.syncCommands()
      await this.#connect()
      this.#started = true
      return this
    })()
    this.#starting.catch(() => {
      this.#starting = null
      this.#closeSocket()
    })
    return this.#starting
  }

  /** Отключиться от gateway (HTTP-методы продолжают работать) */
  async stop() {
    const wasConnected = this.connected
    this.#stopped = true
    this.#started = false
    this.#starting = null
    if (this.#syncTimer) clearTimeout(this.#syncTimer)
    this.#syncTimer = null
    this.#abortConnect?.(new Error('bot.stop() вызван во время запуска'))
    this.#closeSocket()
    if (wasConnected) {
      this.log.info('gateway: отключился')
      this.#emit('disconnect', { reason: 'io client disconnect', reconnecting: false })
    }
  }

  #closeSocket() {
    if (this.#retryTimer) clearTimeout(this.#retryTimer)
    this.#retryTimer = null
    const s = this.#socket
    this.#socket = null
    if (s) {
      s.removeAllListeners()
      s.io.removeAllListeners()
      s.disconnect()
    }
  }

  #applyMe(me) {
    if (!me || typeof me !== 'object') return
    const user = me.user ?? me.bot ?? (me.id ? me : null)
    if (user && typeof user === 'object') this.user = user
    if (Array.isArray(me.guilds)) this.guilds = me.guilds.map((g) => ({ id: g.id, name: g.name }))
  }

  /** Подключиться к /bot; выполняется на первом ready */
  #connect() {
    return new Promise((resolve, reject) => {
      const base = new URL(this.url)
      const prefix = base.pathname.replace(/\/+$/, '')
      const socket = io(`${base.origin}/bot`, {
        // Клиент пользователя и бот в одном процессе должны переподключаться независимо.
        forceNew: true,
        path: `${prefix}/socket.io`,
        reconnectionDelay: 1000,
        reconnectionDelayMax: 30_000,
        randomizationFactor: 0.5,
        timeout: 20_000,
        ...this.options.socketOptions,
        auth: { token: this.#token },
        autoConnect: false,
      })
      this.#socket = socket
      let settled = false
      /** @type {ReturnType<typeof setTimeout> | null} */
      let timer = null
      const finish = (err) => {
        if (settled) return
        settled = true
        this.#abortConnect = null
        if (timer) clearTimeout(timer)
        if (err) reject(err)
        else resolve(undefined)
      }
      this.#abortConnect = finish
      // ждём ready не дольше readyTimeout на одну попытку (пауза после rate_limited не считается)
      const armTimer = () => {
        if (timer) clearTimeout(timer)
        timer = null
        if (settled || !(this.options.readyTimeout > 0)) return
        timer = setTimeout(() => {
          finish(new NuntiusApiError({ status: 0, message: `Gateway не прислал ready за ${Math.round(this.options.readyTimeout / 1000)} с — проверь адрес сервера` }))
        }, this.options.readyTimeout)
      }
      armTimer()

      socket.on('connect', () => this.log.debug('gateway: подключён, жду ready'))

      socket.on('ready', (data) => {
        this.#readyCount++
        this.#limited = 0
        const reconnected = this.#readyCount > 1
        this.#applyMe(data)
        if (reconnected) this.log.info('gateway: снова на связи')
        else this.log.info(`в сети как ${this.user?.displayName ?? this.user?.username ?? this.id} · серверов: ${this.guilds.length}`)
        finish()
        this.#emit('ready', { user: this.user, guilds: this.guilds, reconnected })
      })

      socket.on('connect_error', (err) => {
        const unauthorized = err?.message === 'unauthorized'
        // Слишком часто подключаемся (сервер пускает ~10 раз в минуту): ждём и пробуем сами —
        // после отказа на сервере socket.io больше не переподключается
        if (err?.message === 'rate_limited') {
          const delays = Bot.RATE_LIMITED_DELAYS
          // если сервер подскажет, сколько ждать (err.data.retryAfter, секунды), — верим ему
          const hint = Number(/** @type {any} */ (err)?.data?.retryAfter)
          const delay = Number.isFinite(hint) && hint > 0 ? Math.min(hint * 1000 + 250, 120_000) : delays[Math.min(this.#limited, delays.length - 1)]
          this.#limited++
          this.log.warn(`gateway: сервер просит не подключаться так часто — следующая попытка через ${Math.round(delay / 1000)} с`)
          if (this.#retryTimer) clearTimeout(this.#retryTimer)
          if (timer) clearTimeout(timer)
          this.#retryTimer = setTimeout(() => {
            this.#retryTimer = null
            if (this.#socket !== socket || this.#stopped) return
            armTimer()
            this.#emit('reconnecting', { attempt: this.#limited })
            socket.connect()
          }, delay)
          return
        }
        // ошибка в проверке на сервере (не сеть) — socket.io сам больше не переподключается
        if (unauthorized || !socket.active) {
          const error = new NuntiusApiError({
            status: unauthorized ? 401 : 0,
            message: unauthorized ? 'Gateway не принял токен (неверный, сброшен или бот заблокирован)' : `Gateway отказал в подключении: ${err?.message ?? err}`,
            cause: err,
          })
          this.#closeSocket()
          if (!settled) return finish(error)
          this.#report(error, 'gateway')
          this.#emit('disconnect', { reason: unauthorized ? 'unauthorized' : 'connect error', reconnecting: false })
          return
        }
        this.log.warn(`gateway: нет связи (${err?.message ?? err}) — пробую ещё`)
      })

      socket.on('disconnect', (reason) => {
        const reconnecting = socket.active && !this.#stopped
        if (reason === 'io client disconnect') this.log.info('gateway: отключился')
        else if (reason === 'io server disconnect') {
          this.log.warn('gateway: сервер отключил бота — запущена вторая копия с тем же токеном, токен сбросили или бота убрали. Переподключаться не буду')
        } else this.log.warn(`gateway: связь потеряна (${reason}) — переподключаюсь`)
        this.#emit('disconnect', { reason, reconnecting })
      })

      socket.io.on('reconnect_attempt', (attempt) => this.#emit('reconnecting', { attempt }))

      for (const [from, to] of Object.entries(EVENTS)) socket.on(from, (data) => this.#onGateway(to, data))
      socket.on('interaction:create', (data) => void this.#handleInteraction(data))

      socket.connect()
    })
  }

  #onGateway(event, data) {
    if (!data || typeof data !== 'object') return
    switch (event) {
      case 'message': {
        // свои сервер не присылает; на всякий случай не реагируем на себя (иначе эхо-бот зациклится)
        if (data.authorId && data.authorId === this.id) return
        this.#emit(event, new Message(this, data))
        return
      }
      case 'messageUpdate': {
        // тут свои приходят: например, на сообщение бота поставили реакцию (опросы)
        this.#emit(event, new Message(this, data))
        return
      }
      case 'guildJoin': {
        const g = data.guild ?? data
        if (g?.id && !this.guilds.some((x) => x.id === g.id)) this.guilds.push({ id: g.id, name: g.name })
        break
      }
      case 'guildLeave': {
        this.guilds = this.guilds.filter((g) => g.id !== data.guildId)
        break
      }
    }
    this.#emit(event, data)
  }

  async #handleInteraction(raw) {
    if (!raw || typeof raw !== 'object' || raw.id == null) return
    const entry = this.#commands.get(raw.command)
    const ctx = new CommandContext(this, raw, normalizeOptions(entry?.def.options ?? [], raw.options, raw.text))
    const listeners = this.listenerCount('interaction')
    this.#emit('interaction', ctx)
    if (!entry) {
      if (!listeners) {
        this.log.warn(`пришла команда /${ctx.command}, но обработчика нет`)
        await ctx.reply({ content: 'Эта команда у бота больше не работает', ephemeral: true }).catch(() => {})
      }
      return
    }
    try {
      await entry.handler(ctx)
    } catch (err) {
      this.#report(err, `команда /${ctx.command}`)
      if (!ctx.replied) {
        try {
          await ctx.reply({ content: `Команда упала: ${shortText(err)}`, ephemeral: true })
        } catch (e) {
          this.log.warn(`не смог сообщить об ошибке в /${ctx.command}: ${shortText(e)}`)
        }
      }
    }
  }

  /** Вызвать обработчики события; ошибки (и отклонённые промисы) — в лог и событие error */
  #emit(event, ...args) {
    for (const listener of this.rawListeners(event)) {
      try {
        const result = /** @type {Function} */ (listener).apply(this, args)
        if (result && typeof result.then === 'function') result.then(undefined, (err) => this.#report(err, `обработчик «${event}»`))
      } catch (err) {
        this.#report(err, `обработчик «${event}»`)
      }
    }
  }

  /** Ошибка в коде бота или в работе библиотеки: в лог и подписчикам error */
  #report(err, where) {
    this.log.error(`${where}:`, err)
    for (const listener of this.rawListeners('error')) {
      try {
        const r = /** @type {Function} */ (listener).call(this, err, { where })
        if (r && typeof r.then === 'function') r.then(undefined, (e) => this.log.error('обработчик «error» упал:', e))
      } catch (e) {
        this.log.error('обработчик «error» упал:', e)
      }
    }
  }

  // ============ Bot API ============

  /**
   * Любой запрос к Bot API — для того, чего ещё нет в методах ниже.
   * @param {string} method
   * @param {string} path путь внутри /api/bot/v1
   * @param {unknown} [body]
   * @param {Record<string, string | number | undefined>} [query]
   */
  api(method, path, body, query) {
    return this.rest.request(method, path, { body, query })
  }

  /** Бот и список серверов, где он есть (GET /me) */
  me() {
    return this.rest.request('GET', '/me')
  }

  /**
   * Сервер: каналы (видимые боту), роли, участники
   * @param {string} guildId
   */
  async guild(guildId) {
    const res = await this.rest.request('GET', `/guilds/${checkId(guildId, 'id сервера')}`)
    return unwrap(res, 'guild')
  }

  /**
   * История канала (нужно «Читать все сообщения»): до 100 за раз, новые в конце
   * @param {string} channelId
   * @param {{ limit?: number, before?: string }} [opts]
   */
  async history(channelId, opts = {}) {
    const limit = opts.limit === undefined ? undefined : Math.max(1, Math.min(100, Math.floor(Number(opts.limit)) || 50))
    const res = await this.rest.request('GET', `/channels/${checkId(channelId, 'id канала')}/messages`, { query: { limit, before: opts.before } })
    const list = Array.isArray(res) ? res : Array.isArray(res?.messages) ? res.messages : []
    return list.map((m) => new Message(this, m))
  }

  /**
   * Написать в канал.
   * @param {string} channelId
   * @param {string | { content: string, replyTo?: string }} content
   * @param {{ replyTo?: string }} [opts] replyTo — id сообщения, на которое отвечаем
   */
  async send(channelId, content, opts = {}) {
    const body = typeof content === 'object' && content !== null ? content : { content, replyTo: opts.replyTo }
    const payload = { content: checkContent(body.content) }
    const replyTo = body.replyTo ?? opts.replyTo
    if (replyTo != null) payload.replyTo = String(replyTo)
    const res = await this.rest.request('POST', `/channels/${checkId(channelId, 'id канала')}/messages`, { body: payload })
    return new Message(this, unwrap(res, 'message'))
  }

  /**
   * Изменить своё сообщение
   * @param {string} channelId
   * @param {string} messageId
   * @param {string} content
   */
  async edit(channelId, messageId, content) {
    const res = await this.rest.request('PATCH', `/channels/${checkId(channelId, 'id канала')}/messages/${checkId(messageId, 'id сообщения')}`, {
      body: { content: checkContent(content) },
    })
    const msg = unwrap(res, 'message')
    return msg && typeof msg === 'object' && msg.id ? new Message(this, msg) : null
  }

  /**
   * Удалить сообщение (своё; чужое — с MANAGE_MESSAGES)
   * @param {string} channelId
   * @param {string} messageId
   */
  async delete(channelId, messageId) {
    await this.rest.request('DELETE', `/channels/${checkId(channelId, 'id канала')}/messages/${checkId(messageId, 'id сообщения')}`)
  }

  /**
   * Поставить реакцию
   * @param {string} channelId
   * @param {string} messageId
   * @param {string} emoji
   */
  async react(channelId, messageId, emoji) {
    await this.rest.request('PUT', this.#reactionPath(channelId, messageId, emoji))
  }

  /**
   * Убрать свою реакцию
   * @param {string} channelId
   * @param {string} messageId
   * @param {string} emoji
   */
  async unreact(channelId, messageId, emoji) {
    await this.rest.request('DELETE', this.#reactionPath(channelId, messageId, emoji))
  }

  #reactionPath(channelId, messageId, emoji) {
    if (typeof emoji !== 'string' || !emoji.trim()) throw new TypeError('Нужен эмодзи — например «👍»')
    return `/channels/${checkId(channelId, 'id канала')}/messages/${checkId(messageId, 'id сообщения')}/reactions/${encodeURIComponent(emoji.trim())}`
  }

  /**
   * «Печатает…» на несколько секунд
   * @param {string} channelId
   */
  async typing(channelId) {
    await this.rest.request('POST', `/channels/${checkId(channelId, 'id канала')}/typing`)
  }

  /**
   * Выдать роль (MANAGE_ROLES, роль ниже роли бота)
   * @param {string} guildId
   * @param {string} userId
   * @param {string} roleId
   */
  async addRole(guildId, userId, roleId) {
    await this.rest.request('PUT', `/guilds/${checkId(guildId, 'id сервера')}/members/${checkId(userId, 'id участника')}/roles/${checkId(roleId, 'id роли')}`)
  }

  /**
   * Забрать роль
   * @param {string} guildId
   * @param {string} userId
   * @param {string} roleId
   */
  async removeRole(guildId, userId, roleId) {
    await this.rest.request('DELETE', `/guilds/${checkId(guildId, 'id сервера')}/members/${checkId(userId, 'id участника')}/roles/${checkId(roleId, 'id роли')}`)
  }

  /**
   * Выгнать с сервера (KICK_MEMBERS, человек ниже бота)
   * @param {string} guildId
   * @param {string} userId
   */
  async kick(guildId, userId) {
    await this.rest.request('DELETE', `/guilds/${checkId(guildId, 'id сервера')}/members/${checkId(userId, 'id участника')}`)
  }

  /**
   * Ответить на команду. Обычно вызывают ctx.reply(), а не это.
   * @param {string} interactionId
   * @param {string} content
   * @param {{ ephemeral?: boolean, channelId?: string, guildId?: string }} [opts]
   * @returns {Promise<Message | null>}
   */
  async replyInteraction(interactionId, content, opts = {}) {
    const body = { content: checkContent(content, 'Ответ на команду') }
    if (opts.ephemeral) body.ephemeral = true
    // обычный ответ — сообщение в канал: сервер считает его в лимит «5 сообщений за 5 секунд в канал»
    const channel = opts.ephemeral ? undefined : opts.channelId
    const res = await this.rest.request('POST', `/interactions/${checkId(interactionId, 'id команды')}/reply`, { body, channel })
    const msg = unwrap(res, 'message')
    if (!msg || typeof msg !== 'object' || !msg.id || opts.ephemeral) return null
    return new Message(this, { guildId: opts.guildId, ...msg })
  }
}
