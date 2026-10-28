/**
 * Ошибка Bot API: сервер ответил кодом ошибки (или до него не достучались — тогда status 0).
 *
 * В ошибке нет ни токена, ни заголовков запроса — её можно спокойно печатать в лог.
 */
export class NuntiusApiError extends Error {
  /**
   * @param {object} init
   * @param {number} init.status HTTP-код ответа; 0 — нет связи с сервером или вышло время ожидания
   * @param {string} init.message понятный текст (обычно `error` из ответа сервера)
   * @param {string} [init.method] метод запроса
   * @param {string} [init.path] путь запроса внутри /api/bot/v1
   * @param {unknown} [init.body] тело ответа сервера, если было
   * @param {number} [init.retryAfter] для 429 — сколько секунд просил подождать сервер
   * @param {unknown} [init.cause] исходная ошибка (сетевой сбой)
   */
  constructor({ status, message, method, path, body, retryAfter, cause }) {
    super(message, cause === undefined ? undefined : { cause })
    this.name = 'NuntiusApiError'
    /** @type {number} */
    this.status = status
    /** @type {string | undefined} */
    this.method = method
    /** @type {string | undefined} */
    this.path = path
    /** @type {unknown} */
    this.body = body
    /** @type {number | undefined} */
    this.retryAfter = retryAfter
  }
}

/** Понятный текст для кода, если сервер не прислал свой */
export function defaultErrorText(status) {
  switch (status) {
    case 400:
      return 'Неверный запрос'
    case 401:
      return 'Токен бота не подошёл (неверный, сброшен или бот заблокирован)'
    case 403:
      return 'Нет прав на это действие'
    case 404:
      return 'Не найдено'
    case 413:
      return 'Слишком большой запрос'
    case 429:
      return 'Слишком много запросов — сервер просит подождать'
    default:
      return status >= 500 ? `Ошибка на сервере (HTTP ${status})` : `HTTP ${status}`
  }
}
