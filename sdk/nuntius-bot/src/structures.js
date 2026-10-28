/**
 * Обёртки над данными сервера: сообщение с .reply()/.react() и контекст команды (ctx).
 * Все поля с сервера копируются как есть; ссылка на бота спрятана в приватном поле —
 * console.log(msg) показывает только данные.
 */

/**
 * @typedef {import('./bot.js').Bot} Bot
 * @typedef {import('../index.js').ReplyInput} ReplyInput
 */

/**
 * Скопировать поля с сервера, не затирая методы и геттеры класса (поле «delete» с сервера
 * не должно сломать msg.delete()).
 * @param {object} target
 * @param {Record<string, any>} raw
 */
function assignData(target, raw) {
  if (!raw || typeof raw !== 'object') return
  const proto = Object.getPrototypeOf(target)
  for (const [k, v] of Object.entries(raw)) {
    if (k in proto || k === '__proto__') continue
    /** @type {any} */ (target)[k] = v
  }
}

export class Message {
  /** @type {Bot} */
  #bot

  /**
   * @param {Bot} bot
   * @param {Record<string, any>} raw сообщение с сервера (+ guildId)
   */
  constructor(bot, raw) {
    this.#bot = bot
    assignData(this, raw)
    /** @type {string} */ this.id
    /** @type {string} */ this.channelId
    /** @type {string} */ this.authorId
    /** @type {string} */ this.content
    if (typeof this.content !== 'string') this.content = ''
    /** @type {string | null | undefined} */ this.guildId
  }

  /** Бот упомянут в сообщении (<@id бота>) */
  get mentionsMe() {
    const me = this.#bot.id
    if (!me) return false
    const users = /** @type {any} */ (this).mentions?.users
    if (Array.isArray(users) && users.includes(me)) return true
    return this.content.includes(`<@${me}>`)
  }

  /** Это ответ на сообщение бота */
  get isReplyToMe() {
    return !!this.#bot.id && /** @type {any} */ (this).replyTo?.authorId === this.#bot.id
  }

  /** Сообщение написал сам бот */
  get isMine() {
    return !!this.#bot.id && this.authorId === this.#bot.id
  }

  /** Текст без упоминания бота (удобно для «эхо»-ботов) */
  get cleanContent() {
    const me = this.#bot.id
    return (me ? this.content.split(`<@${me}>`).join('') : this.content).replace(/\s+/g, ' ').trim()
  }

  /**
   * Ответить на это сообщение (с цитатой).
   * @param {ReplyInput} content
   */
  reply(content) {
    const body = typeof content === 'object' && content !== null ? content : { content }
    return this.#bot.send(this.channelId, body.content, { replyTo: this.id })
  }

  /** @param {string} emoji */
  react(emoji) {
    return this.#bot.react(this.channelId, this.id, emoji)
  }

  /** @param {string} emoji */
  unreact(emoji) {
    return this.#bot.unreact(this.channelId, this.id, emoji)
  }

  /**
   * Изменить текст (только своё сообщение)
   * @param {string} content
   */
  edit(content) {
    return this.#bot.edit(this.channelId, this.id, content)
  }

  /** Удалить (своё; чужое — с правом MANAGE_MESSAGES) */
  delete() {
    return this.#bot.delete(this.channelId, this.id)
  }

  toJSON() {
    return { ...this }
  }
}

/** Сколько ответов можно дать на одну команду: первый + ещё 5 */
export const MAX_REPLIES = 6

/** Контекст слэш-команды: то, что пришло в interaction:create, + reply/followUp */
export class CommandContext {
  /** @type {Bot} */
  #bot
  #replies = 0

  /**
   * @param {Bot} bot
   * @param {Record<string, any>} raw данные interaction:create
   * @param {Record<string, any>} options уже приведённые опции
   */
  constructor(bot, raw, options) {
    this.#bot = bot
    /** id вызова — для POST /interactions/:id/reply */
    this.id = String(raw.id)
    /** Имя команды без «/» */
    this.command = String(raw.command ?? '')
    /** Опции: имя → значение нужного типа (integer — число, user — id человека). Не указали — undefined */
    this.options = options
    /** Всё, что написали после имени команды, как есть */
    this.text = typeof raw.text === 'string' ? raw.text : ''
    this.guildId = raw.guildId
    this.channelId = raw.channelId
    /** Кто вызвал команду */
    this.user = raw.user
    /** Участник сервера: { roles: [id ролей] } */
    this.member = raw.member ?? { roles: [] }
    /** Когда пришла команда (мс) — отвечать можно 15 минут */
    this.receivedAt = Date.now()
    this.raw = raw
  }

  /** Уже ответили хотя бы раз */
  get replied() {
    return this.#replies > 0
  }

  /** Сколько ответов уже отправлено */
  get replyCount() {
    return this.#replies
  }

  /**
   * Ответить на команду. Строка — обычный ответ в канал; `{ content, ephemeral: true }` — увидит
   * только вызвавший. Можно вызывать несколько раз (всего до 6 ответов за 15 минут).
   * @param {ReplyInput} input
   * @returns {Promise<import('./structures.js').Message | null>} сообщение (у скрытого ответа — null)
   */
  async reply(input) {
    const body = typeof input === 'object' && input !== null ? { content: input.content, ephemeral: input.ephemeral === true } : { content: /** @type {string} */ (input), ephemeral: false }
    const res = await this.#bot.replyInteraction(this.id, body.content, { ephemeral: body.ephemeral, channelId: this.channelId, guildId: this.guildId })
    this.#replies++
    return res
  }

  /**
   * Ещё один ответ после первого (то же самое, что reply — для читаемости кода).
   * @param {ReplyInput} input
   */
  followUp(input) {
    return this.reply(input)
  }

  /** Короткий скрытый ответ: увидит только вызвавший */
  ephemeral(content) {
    return this.reply({ content, ephemeral: true })
  }

  toJSON() {
    return { id: this.id, command: this.command, options: this.options, text: this.text, guildId: this.guildId, channelId: this.channelId, user: this.user, member: this.member }
  }
}
