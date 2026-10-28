import type { Server, Socket } from 'socket.io'
import * as store from './store.js'
import { on, reply } from './safe.js'
import { createLimiter, slowDown } from './spam.js'
import { canView, findRole, isEveryone } from './permissions.js'
import { isBotOnline, toBot } from './botGateway.js'
import { botUsable } from './bots.js'
import { MAX_LENGTH, type Messages } from './messages.js'

/**
 * Слэш-команды ботов: бот регистрирует их сам (PUT /commands), человек вызывает событием сокета command:run,
 * бот получает interaction:create и отвечает через POST /interactions/:id/reply (botApi.ts).
 * Вызовы живут в памяти 15 минут: после перезапуска сервера ответить на старую команду уже нельзя.
 */

const NAME_RE = /^[a-z0-9_-]{1,32}$/
const MAX_COMMANDS = 25
const MAX_OPTIONS = 10
const MAX_DESCRIPTION = 100

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Описание: строка до 100 символов (нет — пустое) */
function description(raw: unknown): string | null {
  if (raw === undefined) return ''
  if (typeof raw !== 'string') return null
  const text = raw.trim().replace(/\s+/g, ' ')
  return text.length <= MAX_DESCRIPTION ? text : null
}

/** Список команд из PUT /commands; строка — текст ошибки */
export function cleanCommands(raw: unknown): store.BotCommand[] | string {
  if (!Array.isArray(raw)) return 'Нужен список команд'
  if (raw.length > MAX_COMMANDS) return `Не больше ${MAX_COMMANDS} команд`
  const out: store.BotCommand[] = []
  for (const [i, c] of raw.entries()) {
    if (!isObject(c)) return `Команда №${i + 1}: нужен объект { name, description, options }`
    if (typeof c.name !== 'string' || !NAME_RE.test(c.name)) return `Команда №${i + 1}: имя — 1–32 символа: латиница в нижнем регистре, цифры, - и _`
    const name = c.name
    if (out.some((x) => x.name === name)) return `Команда /${name} указана дважды`
    const desc = description(c.description)
    if (desc === null) return `/${name}: описание — строка до ${MAX_DESCRIPTION} символов`
    const rawOptions = c.options ?? []
    if (!Array.isArray(rawOptions) || rawOptions.length > MAX_OPTIONS) return `/${name}: опции — список, не больше ${MAX_OPTIONS}`
    const options: store.BotCommandOption[] = []
    for (const [j, o] of rawOptions.entries()) {
      if (!isObject(o)) return `/${name}: опция №${j + 1} — нужен объект { name, description, type, required }`
      if (typeof o.name !== 'string' || !NAME_RE.test(o.name)) return `/${name}: имя опции №${j + 1} — 1–32 символа: латиница в нижнем регистре, цифры, - и _`
      const optName = o.name
      if (options.some((x) => x.name === optName)) return `/${name}: опция ${optName} указана дважды`
      const optDesc = description(o.description)
      if (optDesc === null) return `/${name} ${optName}: описание — строка до ${MAX_DESCRIPTION} символов`
      if (!store.BOT_OPTION_TYPES.includes(o.type as store.BotOptionType)) return `/${name} ${optName}: тип — ${store.BOT_OPTION_TYPES.join(', ')}`
      if (o.required !== undefined && typeof o.required !== 'boolean') return `/${name} ${optName}: required — true или false`
      options.push({ name: optName, description: optDesc, type: o.type as store.BotOptionType, required: o.required === true })
    }
    out.push({ name, description: desc, options })
  }
  return out
}

// ============ разбор того, что написал человек ============

/** «Как: /roll <sides> [count]» — обязательные в <>, остальные в [] */
const usage = (c: store.BotCommand) => ['/' + c.name, ...c.options.map((o) => (o.required ? `<${o.name}>` : `[${o.name}]`))].join(' ')

const QUOTES: Record<string, string> = { '"': '"', '«': '»', '“': '”' }

type Token = { value: string; end: number } | { error: string } | null

/** Следующее слово с позиции from: "в кавычках" — целиком. null — текст кончился */
function nextToken(text: string, from: number): Token {
  let i = from
  while (i < text.length && /\s/.test(text[i])) i++
  if (i >= text.length) return null
  const close = QUOTES[text[i]]
  if (close) {
    const j = text.indexOf(close, i + 1)
    if (j < 0) return { error: 'Не закрыта кавычка' }
    return { value: text.slice(i + 1, j), end: j + 1 }
  }
  let j = i
  while (j < text.length && !/\s/.test(text[j])) j++
  return { value: text.slice(i, j), end: j }
}

/** Весь остаток текста (для последней опции-строки); целиком в кавычках — без них */
function rest(text: string, from: number): string {
  const value = text.slice(from).trim()
  return value.length >= 2 && QUOTES[value[0]] === value[value.length - 1] ? value.slice(1, -1) : value
}

const TRUE = ['true', 'yes', 'on', '1', 'да', 'вкл']
const FALSE = ['false', 'no', 'off', '0', 'нет', 'выкл']

type Value = string | number | boolean

/** Значение опции нужного типа; { error } — что не так */
function convert(o: store.BotCommandOption, raw: string, guild: store.Guild, userId: string): { value: Value } | { error: string } {
  switch (o.type) {
    case 'string':
      return { value: raw }
    case 'integer': {
      const n = /^[+-]?\d{1,15}$/.test(raw) ? Number(raw) : NaN
      return Number.isSafeInteger(n) ? { value: n } : { error: `${o.name} — нужно целое число` }
    }
    case 'number': {
      const t = raw.replace(',', '.')
      const n = /^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(t) ? Number(t) : NaN
      return Number.isFinite(n) ? { value: n } : { error: `${o.name} — нужно число` }
    }
    case 'boolean': {
      const t = raw.toLowerCase()
      if (TRUE.includes(t)) return { value: true }
      if (FALSE.includes(t)) return { value: false }
      return { error: `${o.name} — да или нет (true / false)` }
    }
    case 'user': {
      // <@id> или @логин — участник этого сервера
      const id = /^<@([\w-]{1,64})>$/.exec(raw)?.[1] ?? store.findUserByName(raw.replace(/^@/, ''))?.id
      return id && guild.memberIds.includes(id) ? { value: id } : { error: `${o.name} — нет такого участника на сервере` }
    }
    case 'channel': {
      // <#id> или #название — канал, который видит сам вызвавший
      const id = /^<#([\w-]{1,64})>$/.exec(raw)?.[1]
      const name = raw.replace(/^#/, '').toLowerCase()
      const channel = guild.channels.find((c) => (id ? c.id === id : c.name.toLowerCase() === name) && canView(guild, c, userId))
      return channel ? { value: channel.id } : { error: `${o.name} — нет такого канала` }
    }
    case 'role': {
      const id = /^<@&([\w-]{1,64})>$/.exec(raw)?.[1]
      const name = raw.replace(/^@/, '').toLowerCase()
      const role = id ? findRole(guild, id) : guild.roles.find((r) => r.name.toLowerCase() === name)
      return role && !isEveryone(guild, role) ? { value: role.id } : { error: `${o.name} — нет такой роли` }
    }
  }
}

/**
 * Опции из текста после имени команды — по порядку. Значение в кавычках может быть с пробелами;
 * последняя опция, если она строка, забирает весь остаток текста. Ошибка — с подсказкой «Как: …»
 */
export function parseOptions(command: store.BotCommand, text: string, guild: store.Guild, userId: string): { options: Record<string, Value> } | { error: string } {
  const options: Record<string, Value> = {}
  const fail = (why: string) => ({ error: `${why}. Как: ${usage(command)}` })
  let pos = 0
  for (const [i, o] of command.options.entries()) {
    let raw: string | null
    if (o.type === 'string' && i === command.options.length - 1) {
      raw = rest(text, pos) || null
      pos = text.length
    } else {
      const token = nextToken(text, pos)
      if (token && 'error' in token) return fail(token.error)
      raw = token ? token.value : null
      if (token) pos = token.end
    }
    if (raw === null || raw === '') {
      if (o.required) return fail(`Нужно указать ${o.name}`)
      continue
    }
    const converted = convert(o, raw, guild, userId)
    if ('error' in converted) return fail(converted.error)
    options[o.name] = converted.value
  }
  return { options }
}

// ============ вызовы ============

/** Ответить на команду можно 15 минут: первый ответ и ещё до 5 */
export const INTERACTION_TTL = 15 * 60_000
export const MAX_REPLIES = 6

export interface Interaction {
  id: string
  botId: string
  guildId: string
  channelId: string
  userId: string
  command: string
  createdAt: number
  replies: number
}

const live = new Map<string, Interaction>()

setInterval(() => {
  const now = Date.now()
  for (const [id, i] of live) if (now - i.createdAt > INTERACTION_TTL) live.delete(id)
}, 60_000).unref()

/** Вызов, на который этот бот ещё может ответить (чужой, старый и несуществующий — одинаково undefined) */
export function interactionFor(botId: string, id: string): Interaction | undefined {
  const i = live.get(id)
  if (!i || i.botId !== botId) return undefined
  if (Date.now() - i.createdAt > INTERACTION_TTL) {
    live.delete(id)
    return undefined
  }
  return i
}

/** Не чаще 5 команд за 5 секунд от одного человека */
const runLimit = createLimiter({ max: 5, windowMs: 5000, cooldowns: [2000, 4000, 8000], forgiveMs: 30_000 })

interface Deps {
  io: Server
  messages: Messages
}

export function createInteractions({ io, messages }: Deps) {
  /** Почему человек не может вызвать эту команду здесь; иначе — всё, что нужно для вызова */
  function check(userId: string, payload: Record<string, unknown>) {
    const { channelId, botId, command } = payload
    const text = payload.text ?? ''
    if (typeof channelId !== 'string' || typeof botId !== 'string' || typeof command !== 'string' || typeof text !== 'string') return { error: 'Не удалось вызвать команду' }
    if (text.length > MAX_LENGTH) return { error: `Слишком длинно — максимум ${MAX_LENGTH} символов` }
    const access = store.channelAccess(channelId, userId)
    if (!access || access.kind !== 'guild' || access.channel.type !== 'text') return { error: 'Команды ботов работают только в текстовых каналах серверов' }
    const why = messages.writeProblem(access, userId)
    if (why) return { error: why }
    const { guild, channel } = access
    const bot = store.findUser(botId)
    if (!guild.bots?.[botId] || !guild.memberIds.includes(botId) || !botUsable(bot)) return { error: 'Этого бота нет на сервере' }
    const def = bot.bot.commands.find((c) => c.name === command)
    if (!def) return { error: `У ${bot.displayName} нет команды /${command}` }
    if (!canView(guild, channel, botId)) return { error: `${bot.displayName} не видит этот канал` }
    if (!isBotOnline(botId)) return { error: 'Бот сейчас не в сети' }
    return { guild, channel, bot, def, text }
  }

  function attach(socket: Socket, userId: string) {
    on(socket, 'command:run', (payload: unknown, ack?: unknown) => {
      const answer = reply(ack)
      const wait = runLimit.hit(userId)
      if (wait !== null) {
        answer(slowDown(wait, 'Полегче с командами — секундочку'))
        return
      }
      const found = check(userId, isObject(payload) ? payload : {})
      if ('error' in found) {
        answer({ error: found.error })
        return
      }
      const { guild, channel, bot, def, text } = found
      const parsed = parseOptions(def, text, guild, userId)
      if ('error' in parsed) {
        answer({ error: parsed.error })
        return
      }
      const user = store.findUser(userId)
      if (!user) return
      const interaction: Interaction = {
        id: store.id(),
        botId: bot.id,
        guildId: guild.id,
        channelId: channel.id,
        userId,
        command: def.name,
        createdAt: Date.now(),
        replies: 0,
      }
      live.set(interaction.id, interaction)
      toBot(io, bot.id, 'interaction:create', {
        id: interaction.id,
        command: def.name,
        options: parsed.options,
        text,
        guildId: guild.id,
        channelId: channel.id,
        user: store.publicUser(user),
        member: { roles: guild.memberRoles[userId] ?? [] },
      })
      answer({ ok: true })
    })
  }

  return { attach }
}
