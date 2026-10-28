import { format } from 'node:util'

/**
 * Токен бота: `nbt_<id бота>.<секрет>`.
 * id — то, что выдал сервер (буквы, цифры, «-»), секрет — base64/base64url.
 */
const TOKEN_RE = /^nbt_([A-Za-z0-9-]{1,64})\.([A-Za-z0-9_\-+/=]{8,256})$/

/**
 * Проверить токен и достать из него id бота. Сам токен в тексте ошибки не показываем.
 * @param {unknown} raw
 * @returns {{ token: string, botId: string }}
 */
export function parseToken(raw) {
  if (typeof raw !== 'string' || !raw.trim()) {
    throw new TypeError('Не задан токен бота. Передай его в new Bot({ token }) — обычно из переменной окружения NUNTIUS_TOKEN')
  }
  let token = raw.trim()
  // Скопировали вместе с «Bot » из примера заголовка — уберём
  if (/^bot\s+/i.test(token)) token = token.replace(/^bot\s+/i, '')
  const m = TOKEN_RE.exec(token)
  if (!m) {
    const hint = token.startsWith('nbt_') ? 'похоже, скопирован не целиком' : 'токен бота начинается с «nbt_»'
    throw new TypeError(`Токен бота в неверном формате (${hint}). Ожидается nbt_<id бота>.<секрет> — его показывают один раз при создании бота или сбросе токена`)
  }
  return { token, botId: m[1] }
}

/** Скрыть токен в строке (на случай, если он попал в текст ошибки) */
export function redact(text, token) {
  if (!token || typeof text !== 'string') return text
  return text.split(token).join('nbt_***')
}

/**
 * Адрес сайта: `https://nuntius.site` (без /api). Проверяем сразу, чтобы ошибка была понятной.
 * @param {unknown} raw
 */
export function normalizeUrl(raw) {
  if (raw == null || raw === '') {
    throw new TypeError('Не задан адрес сервера Nuntius. Передай его в new Bot({ url }) — например https://nuntius.site (обычно из NUNTIUS_URL)')
  }
  if (typeof raw !== 'string') throw new TypeError('Адрес сервера (url) должен быть строкой, например https://nuntius.site')
  let url
  try {
    url = new URL(raw.trim())
  } catch {
    throw new TypeError(`Адрес сервера «${raw}» — не ссылка. Пример: https://nuntius.site`)
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new TypeError('Адрес сервера должен начинаться с https:// (или http:// для локального сервера)')
  if (url.username || url.password) throw new TypeError('В адресе сервера не должно быть логина и пароля')
  // https://nuntius.site/ , https://nuntius.site/api/bot/v1 → https://nuntius.site
  const path = url.pathname.replace(/\/+$/, '').replace(/\/api(\/bot(\/v1)?)?$/, '')
  return `${url.origin}${path}`
}

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)))

/**
 * Скользящее окно: не больше `max` запусков за `windowMs`.
 * `take()` ждёт, пока в окне освободится место.
 */
export class SlidingWindow {
  /** @param {number} max @param {number} windowMs */
  constructor(max, windowMs) {
    this.max = max
    this.windowMs = windowMs
    /** @type {number[]} */
    this.stamps = []
  }

  /** Сколько ждать до свободного места (0 — можно сейчас) */
  wait(now = Date.now()) {
    while (this.stamps.length && now - this.stamps[0] >= this.windowMs) this.stamps.shift()
    if (this.stamps.length < this.max) return 0
    // небольшой запас: часы сервера и задержка сети
    return this.stamps[0] + this.windowMs - now + 25
  }

  async take() {
    for (;;) {
      const ms = this.wait()
      if (ms === 0) {
        this.stamps.push(Date.now())
        return
      }
      await sleep(ms)
    }
  }

  /** Окно давно пустое — можно выбросить */
  idle(now = Date.now()) {
    return !this.stamps.length || now - this.stamps[this.stamps.length - 1] >= this.windowMs
  }
}

/**
 * Очереди по ключу: задачи с одним ключом выполняются строго по одной, по порядку.
 * Пустые очереди удаляются, чтобы не копились ключи по тысячам каналов.
 */
export class KeyedQueue {
  constructor() {
    /** @type {Map<string, { tail: Promise<unknown>, pending: number }>} */
    this.queues = new Map()
  }

  /**
   * @template T
   * @param {string} key
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  run(key, task) {
    let q = this.queues.get(key)
    if (!q) {
      q = { tail: Promise.resolve(), pending: 0 }
      this.queues.set(key, q)
    }
    q.pending++
    const result = q.tail.then(task)
    const entry = q
    q.tail = result.then(
      () => undefined,
      () => undefined,
    )
    void q.tail.then(() => {
      entry.pending--
      if (entry.pending === 0 && this.queues.get(key) === entry) this.queues.delete(key)
    })
    return result
  }

  /** Сколько задач ждёт или выполняется по ключу */
  size(key) {
    return this.queues.get(key)?.pending ?? 0
  }
}

/** Упоминание человека в тексте сообщения */
export const mention = (userId) => `<@${userId}>`
/** Упоминание роли */
export const roleMention = (roleId) => `<@&${roleId}>`
/** Ссылка на канал */
export const channelMention = (channelId) => `<#${channelId}>`

/**
 * Логгер по умолчанию: console с пометкой [nuntius-bot]. `false`/`null` — молчать.
 * Каждая строка проходит через redact — токен в лог не попадёт.
 * @param {import('../index.js').Logger | false | null | undefined} logger
 * @param {() => string} getToken
 * @param {boolean} debug
 */
export function makeLog(logger, getToken, debug) {
  const target =
    logger === false || logger === null
      ? null
      : logger ?? {
          debug: (s) => console.debug(`[nuntius-bot] ${s}`),
          info: (s) => console.log(`[nuntius-bot] ${s}`),
          warn: (s) => console.warn(`[nuntius-bot] ${s}`),
          error: (s) => console.error(`[nuntius-bot] ${s}`),
        }
  const write = (level) => (...args) => {
    if (!target || (level === 'debug' && !debug)) return
    const fn = target[level] ?? target.info ?? target.log
    if (typeof fn !== 'function') return
    const text = args.map((a) => (a instanceof Error ? a.stack || `${a.name}: ${a.message}` : a))
    fn.call(target, redact(format(...text), getToken()))
  }
  return { debug: write('debug'), info: write('info'), warn: write('warn'), error: write('error') }
}

/** Первая строка текста ошибки, не длиннее max символов */
export function shortText(err, max = 150) {
  const raw = err instanceof Error ? err.message : String(err)
  const line = (raw || 'неизвестная ошибка').split('\n')[0].trim()
  return line.length > max ? `${line.slice(0, max - 1)}…` : line
}
