/**
 * Слэш-команды: проверка описаний до отправки на сервер (PUT /commands) и приведение опций к типам.
 * Правила — из docs/BOTS.md, раздел «Слэш-команды».
 */

export const OPTION_TYPES = /** @type {const} */ (['string', 'integer', 'number', 'boolean', 'user', 'channel', 'role'])
export const MAX_COMMANDS = 25
export const MAX_OPTIONS = 10
export const MAX_DESCRIPTION = 100
const NAME_RE = /^[a-z0-9_-]{1,32}$/

/**
 * @typedef {import('../index.js').CommandDefinition} CommandDefinition
 * @typedef {import('../index.js').CommandOption} CommandOption
 */

/**
 * Проверить описание команды и вернуть чистую копию — только поля из договора.
 * Ошибки — понятным текстом, с именем команды.
 * @param {CommandDefinition | string} def
 * @returns {CommandDefinition}
 */
export function normalizeCommand(def) {
  if (typeof def === 'string') def = { name: def, description: '' }
  if (!def || typeof def !== 'object') throw new TypeError('Команда описывается объектом: { name, description, options }')
  const { name } = def
  if (typeof name !== 'string' || !NAME_RE.test(name)) {
    throw new TypeError(`Имя команды «${name}»: 1–32 символа, латиница в нижнем регистре, цифры, «-» и «_» (без «/»)`)
  }
  const description = checkDescription(def.description, `команды /${name}`)
  const rawOptions = def.options ?? []
  if (!Array.isArray(rawOptions)) throw new TypeError(`/${name}: options — массив опций`)
  if (rawOptions.length > MAX_OPTIONS) throw new TypeError(`/${name}: не больше ${MAX_OPTIONS} опций (сейчас ${rawOptions.length})`)
  const seen = new Set()
  const options = rawOptions.map((o, i) => {
    if (!o || typeof o !== 'object') throw new TypeError(`/${name}: опция №${i + 1} — объект { name, type, description }`)
    if (typeof o.name !== 'string' || !NAME_RE.test(o.name)) {
      throw new TypeError(`/${name}: имя опции «${o.name}» — 1–32 символа, латиница в нижнем регистре, цифры, «-» и «_»`)
    }
    if (seen.has(o.name)) throw new TypeError(`/${name}: опция «${o.name}» повторяется`)
    seen.add(o.name)
    const type = o.type ?? 'string'
    if (!OPTION_TYPES.includes(type)) throw new TypeError(`/${name} ${o.name}: тип «${type}» неизвестен. Можно: ${OPTION_TYPES.join(', ')}`)
    /** @type {CommandOption} */
    const clean = { name: o.name, description: checkDescription(o.description, `опции ${o.name} в /${name}`), type, required: o.required === true }
    return clean
  })
  return { name, description, options }
}

function checkDescription(value, where) {
  if (value == null) return ''
  if (typeof value !== 'string') throw new TypeError(`Описание ${where} — строка`)
  const text = value.trim()
  if (text.length > MAX_DESCRIPTION) throw new TypeError(`Описание ${where} длиннее ${MAX_DESCRIPTION} символов (${text.length})`)
  return text
}

/**
 * Проверить весь список (имена не повторяются, не больше 25).
 * @param {CommandDefinition[]} list
 */
export function checkCommandList(list) {
  if (list.length > MAX_COMMANDS) throw new TypeError(`Не больше ${MAX_COMMANDS} команд у бота (сейчас ${list.length})`)
  const names = new Set()
  for (const c of list) {
    if (names.has(c.name)) throw new TypeError(`Команда /${c.name} объявлена дважды`)
    names.add(c.name)
  }
}

const ID = '[A-Za-z0-9_-]+'
const USER_MENTION = new RegExp(`^<@!?(${ID})>$`)
const ROLE_MENTION = new RegExp(`^<@&(${ID})>$`)
const CHANNEL_MENTION = new RegExp(`^<#(${ID})>$`)
const TRUE = new Set(['true', '1', 'yes', 'y', 'on', 'да', 'д', '+'])
const FALSE = new Set(['false', '0', 'no', 'n', 'off', 'нет', 'н', '-'])

/**
 * Значение одной опции → нужный тип. Сервер уже присылает правильные типы; это страховка
 * (и разбор, если значение пришло строкой). Не получилось — undefined.
 * @param {CommandOption['type']} type
 * @param {unknown} value
 */
export function coerceOption(type, value) {
  if (value === undefined || value === null) return undefined
  switch (type) {
    case 'string':
      return typeof value === 'string' ? value : String(value)
    case 'integer': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && /^[+-]?\d+$/.test(value.trim()) ? Number(value.trim()) : NaN
      return Number.isSafeInteger(n) ? n : undefined
    }
    case 'number': {
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value.trim().replace(',', '.')) : NaN
      return Number.isFinite(n) ? n : undefined
    }
    case 'boolean': {
      if (typeof value === 'boolean') return value
      const s = String(value).trim().toLowerCase()
      return TRUE.has(s) ? true : FALSE.has(s) ? false : undefined
    }
    case 'user':
      return idFrom(value, USER_MENTION, true)
    case 'role':
      return idFrom(value, ROLE_MENTION, false)
    case 'channel':
      return idFrom(value, CHANNEL_MENTION, false)
    default:
      return value
  }
}

/** id из `{ id }`, «<@id>» / «<#id>» / «<@&id>» или просто id */
function idFrom(value, re, allowLogin) {
  if (value && typeof value === 'object' && typeof (/** @type {any} */ (value).id) === 'string') return /** @type {any} */ (value).id
  if (typeof value !== 'string') return undefined
  const s = value.trim()
  const m = re.exec(s)
  if (m) return m[1]
  // «@логин» сервер должен был уже превратить в id; если нет — отдаём как есть, без «@»
  if (allowLogin && s.startsWith('@')) return s.slice(1) || undefined
  return s || undefined
}

/**
 * Опции из interaction:create → объект `имя → значение` нужного типа.
 * Если сервер опций не прислал (старый сервер), разбираем `text` по порядку опций:
 * слова через пробел, последняя опция типа string забирает весь остаток.
 * @param {CommandOption[]} defs
 * @param {Record<string, unknown> | null | undefined} raw
 * @param {string} [text]
 * @returns {Record<string, any>}
 */
export function normalizeOptions(defs, raw, text) {
  const source = raw && typeof raw === 'object' ? raw : parseText(defs, text ?? '')
  /** @type {Record<string, any>} */
  const out = {}
  for (const [k, v] of Object.entries(source)) out[k] = v
  for (const d of defs) {
    if (!(d.name in source)) continue
    const v = coerceOption(d.type, source[d.name])
    if (v === undefined) delete out[d.name]
    else out[d.name] = v
  }
  return out
}

/**
 * Разобрать текст после имени команды по описанию опций.
 * @param {CommandOption[]} defs
 * @param {string} text
 */
export function parseText(defs, text) {
  /** @type {Record<string, string>} */
  const out = {}
  let rest = text.trim()
  defs.forEach((d, i) => {
    if (!rest) return
    const last = i === defs.length - 1
    if (d.type === 'string' && last) {
      out[d.name] = rest
      rest = ''
      return
    }
    const m = /^(\S+)\s*([\s\S]*)$/.exec(rest)
    if (!m) return
    out[d.name] = m[1]
    rest = m[2]
  })
  return out
}
