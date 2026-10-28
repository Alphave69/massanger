import { NuntiusApiError, defaultErrorText } from './errors.js'
import { KeyedQueue, SlidingWindow, sleep } from './util.js'

export const API_PREFIX = '/api/bot/v1'

/**
 * Лимиты из договора (docs/BOTS.md). Библиотека сама не даёт их превысить — запросы ждут своей очереди,
 * а если сервер всё равно ответил 429, ждём Retry-After и повторяем.
 */
export const LIMITS = {
  /** все запросы одного бота */
  global: { max: 60, windowMs: 10_000 },
  /** сообщения одного бота в один канал */
  channelMessages: { max: 5, windowMs: 5_000 },
  /** реакции */
  reactions: { max: 10, windowMs: 5_000 },
}

/** Повторять после сетевого сбоя / 502–504 можно только то, что безопасно отправить дважды */
const IDEMPOTENT = new Set(['GET', 'PUT', 'HEAD'])
const RETRY_STATUSES = new Set([502, 503, 504])

/**
 * Ключ очереди («маршрут»): метод + путь, где id сообщений, участников, ролей и эмодзи заменены на :id.
 * id канала, сервера и команды остаются — лимиты считаются по каналу, а ответы на одну команду идут по порядку.
 * @param {string} method
 * @param {string} path
 */
export function routeKey(method, path) {
  const clean = path.split('?')[0]
  const parts = clean.split('/')
  for (let i = 1; i < parts.length; i++) {
    if (['messages', 'members', 'roles', 'reactions'].includes(parts[i - 1]) && parts[i]) parts[i] = ':id'
  }
  const route = parts.join('/')
  // поставить и убрать реакцию в одном канале — одна очередь
  if (/\/reactions\/:id$/.test(route)) return `REACT ${route}`
  return `${method} ${route}`
}

/**
 * Retry-After: секунды (можно дробные) или HTTP-дата. Нет заголовка — смотрим тело, потом 1 с.
 * @param {string | null} header
 * @param {unknown} body
 * @returns {number} секунды
 */
export function parseRetryAfter(header, body) {
  if (header != null && header !== '') {
    const n = Number(header)
    if (Number.isFinite(n) && n >= 0) return n
    const date = Date.parse(header)
    if (Number.isFinite(date)) return Math.max(0, (date - Date.now()) / 1000)
  }
  const fromBody = body && typeof body === 'object' ? /** @type {any} */ (body).retryAfter : undefined
  if (typeof fromBody === 'number' && Number.isFinite(fromBody) && fromBody >= 0) return fromBody
  return 1
}

/**
 * HTTP-клиент Bot API: заголовок Authorization, очереди по маршрутам, лимиты, повтор на 429.
 */
export class RestClient {
  /** @type {string} */
  #token

  /**
   * @param {object} opts
   * @param {string} opts.url адрес сайта (https://nuntius.site)
   * @param {string} opts.token токен бота (уже проверенный)
   * @param {ReturnType<import('./util.js').makeLog>} opts.log
   * @param {number} [opts.maxRetries] сколько раз повторять после 429 (по умолчанию 3)
   * @param {number} [opts.maxRetryAfter] дольше этого (секунды) не ждём — сразу ошибка (по умолчанию 60)
   * @param {number} [opts.timeout] ожидание ответа, мс (по умолчанию 15000)
   * @param {boolean} [opts.rateLimit] соблюдать лимиты заранее (по умолчанию да)
   * @param {typeof fetch} [opts.fetch]
   * @param {string} [opts.userAgent]
   */
  constructor({ url, token, log, maxRetries = 3, maxRetryAfter = 60, timeout = 15_000, rateLimit = true, fetch: fetchImpl, userAgent }) {
    this.base = `${url}${API_PREFIX}`
    this.#token = token
    this.log = log
    this.maxRetries = maxRetries
    this.maxRetryAfter = maxRetryAfter
    this.timeout = timeout
    this.rateLimit = rateLimit
    this.fetch = fetchImpl ?? globalThis.fetch
    this.userAgent = userAgent
    if (typeof this.fetch !== 'function') throw new Error('Нужен Node.js 18 или новее (в нём есть fetch)')
    this.queue = new KeyedQueue()
    this.global = new SlidingWindow(LIMITS.global.max, LIMITS.global.windowMs)
    this.reactions = new SlidingWindow(LIMITS.reactions.max, LIMITS.reactions.windowMs)
    /** @type {Map<string, SlidingWindow>} */
    this.channelWindows = new Map()
  }

  /** @param {string} token */
  setToken(token) {
    this.#token = token
  }

  /**
   * Запрос к Bot API.
   * @param {string} method GET, POST, PUT, PATCH, DELETE
   * @param {string} path путь внутри /api/bot/v1, например /channels/123/messages
   * @param {{ body?: unknown, query?: Record<string, string | number | undefined>, channel?: string }} [opts]
   *   channel — запрос создаёт сообщение в этом канале (ответ на команду): считать в лимит канала
   * @returns {Promise<any>} разобранный JSON ответа (undefined, если тела нет)
   */
  request(method, path, opts = {}) {
    method = method.toUpperCase()
    if (!path.startsWith('/')) path = `/${path}`
    let full = path
    if (opts.query) {
      const qs = new URLSearchParams()
      for (const [k, v] of Object.entries(opts.query)) if (v !== undefined && v !== null && v !== '') qs.set(k, String(v))
      const s = qs.toString()
      if (s) full += `${path.includes('?') ? '&' : '?'}${s}`
    }
    return this.queue.run(routeKey(method, path), () => this.#send(method, path, full, opts.body, opts.channel))
  }

  /** Окна, через которые проходит запрос (кроме общего) */
  #windowsFor(method, path, channel) {
    if (!this.rateLimit) return []
    const list = [this.global]
    if (/\/reactions\/[^/]+$/.test(path)) list.push(this.reactions)
    const m = method === 'POST' ? /^\/channels\/([^/]+)\/messages$/.exec(path) : null
    const channelId = m ? decodeURIComponent(m[1]) : channel
    if (channelId) {
      // старые окна каналов выбрасываем
      if (this.channelWindows.size > 200) for (const [k, w] of this.channelWindows) if (w.idle()) this.channelWindows.delete(k)
      let w = this.channelWindows.get(channelId)
      if (!w) {
        w = new SlidingWindow(LIMITS.channelMessages.max, LIMITS.channelMessages.windowMs)
        this.channelWindows.set(channelId, w)
      }
      list.push(w)
    }
    return list
  }

  async #send(method, path, full, body, channel) {
    let rateRetries = 0
    let netRetries = 0
    for (;;) {
      for (const w of this.#windowsFor(method, path, channel)) await w.take()
      const started = Date.now()
      /** @type {Response} */
      let res
      try {
        /** @type {Record<string, string>} */
        const headers = { Authorization: `Bot ${this.#token}`, Accept: 'application/json' }
        if (this.userAgent) headers['User-Agent'] = this.userAgent
        if (body !== undefined) headers['Content-Type'] = 'application/json'
        res = await this.fetch(`${this.base}${full}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeout),
        })
      } catch (err) {
        const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError'
        if (IDEMPOTENT.has(method) && netRetries < 2) {
          netRetries++
          this.log.warn(`${method} ${path}: ${timedOut ? 'сервер не ответил' : 'нет связи'} — повтор ${netRetries}/2`)
          await sleep(500 * 3 ** (netRetries - 1))
          continue
        }
        const reason = timedOut ? `сервер не ответил за ${Math.round(this.timeout / 1000)} с` : `нет связи с сервером (${err?.cause?.code || err?.cause?.message || err?.message || err})`
        throw new NuntiusApiError({ status: 0, message: `${method} ${path}: ${reason}`, method, path, cause: err })
      }

      const data = await readBody(res)
      this.log.debug(`${method} ${path} → ${res.status} (${Date.now() - started} мс)`)

      if (res.status === 429) {
        const retryAfter = parseRetryAfter(res.headers.get('retry-after'), data)
        if (rateRetries < this.maxRetries && retryAfter <= this.maxRetryAfter) {
          rateRetries++
          this.log.warn(`${method} ${path}: лимит запросов, жду ${retryAfter} с (повтор ${rateRetries}/${this.maxRetries})`)
          await sleep(retryAfter * 1000 + 50)
          continue
        }
        throw apiError(res.status, data, method, path, retryAfter)
      }
      if (RETRY_STATUSES.has(res.status) && IDEMPOTENT.has(method) && netRetries < 2) {
        netRetries++
        this.log.warn(`${method} ${path}: сервер ответил ${res.status} — повтор ${netRetries}/2`)
        await sleep(500 * 3 ** (netRetries - 1))
        continue
      }
      if (!res.ok) throw apiError(res.status, data, method, path)
      return data
    }
  }
}

/** @param {Response} res */
async function readBody(res) {
  if (res.status === 204) return undefined
  let text = ''
  try {
    text = await res.text()
  } catch {
    return undefined
  }
  if (!text) return undefined
  try {
    return JSON.parse(text)
  } catch {
    return text
  }
}

function apiError(status, data, method, path, retryAfter) {
  const serverText = data && typeof data === 'object' && typeof data.error === 'string' ? data.error : typeof data === 'string' && data.length < 300 && !/<html/i.test(data) ? data.trim() : ''
  return new NuntiusApiError({ status, message: serverText || defaultErrorText(status), method, path, body: data, retryAfter })
}
