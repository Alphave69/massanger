import { useEffect, useState } from 'react'
import { create } from 'zustand'
import { api, type BotCommand, type BotLookup, type Guild, type Message, type Permission, type User } from './api'
import { useChat } from './store'

/**
 * Боты на стороне приложения: слэш-команды ботов в подсказках «/», «бот думает…» после команды,
 * скрытые ответы («видно только тебе» — живут только в этой вкладке) и ссылка ?addbot=<id>.
 */

/** Сколько ждём ответа бота, прежде чем убрать «думает…» */
export const THINK_MS = 8000

/** Скрытый ответ бота: только у меня и только до перезагрузки */
export interface EphemeralMessage extends Message {
  ephemeral: true
}

interface Thinking {
  botId: string
  command: string
  until: number
}

interface BotsState {
  /** channelId → какие боты «думают» над моей командой */
  thinking: Record<string, Thinking[]>
  /** channelId → скрытые ответы */
  ephemeral: Record<string, EphemeralMessage[]>
}

export const useBots = create<BotsState>(() => ({ thinking: {}, ephemeral: {} }))

const set = useBots.setState
const get = useBots.getState

const timers = new Map<string, number>()
/** Когда бот в последний раз ответил мне в канале: ответ мог прийти раньше, чем сервер подтвердил команду */
const replied = new Map<string, number>()
const key = (channelId: string, botId: string) => `${channelId}:${botId}`
let seq = 0

export const bots = {
  /** Команду приняли — показываем «бот думает…», пока не ответит (или THINK_MS). sentAt — когда отправили команду */
  startThinking(channelId: string, botId: string, command: string, sentAt = Date.now()) {
    const k = key(channelId, botId)
    if ((replied.get(k) ?? 0) >= sentAt) return
    window.clearTimeout(timers.get(k))
    timers.set(
      k,
      window.setTimeout(() => bots.stopThinking(channelId, botId), THINK_MS),
    )
    set((st) => ({
      thinking: {
        ...st.thinking,
        [channelId]: [...(st.thinking[channelId] ?? []).filter((t) => t.botId !== botId), { botId, command, until: Date.now() + THINK_MS }],
      },
    }))
  },

  stopThinking(channelId: string, botId: string) {
    const k = key(channelId, botId)
    replied.set(k, Date.now())
    window.clearTimeout(timers.get(k))
    timers.delete(k)
    const list = get().thinking[channelId]
    if (!list?.some((t) => t.botId === botId)) return
    set((st) => ({ thinking: { ...st.thinking, [channelId]: list.filter((t) => t.botId !== botId) } }))
  },

  /** Пришло сообщение — если это ответ бота, который «думал», он больше не думает */
  onMessage(m: Message) {
    const me = useChat.getState().me?.id
    if (!m.interaction && !get().thinking[m.channelId]?.length) return
    // ответ на чужую команду — не наш
    if (m.interaction && m.interaction.userId !== me) return
    bots.stopThinking(m.channelId, m.authorId)
  },

  /** Скрытый ответ на мою команду (событие command:ephemeral) */
  addEphemeral({ channelId, botId, interactionId, content }: { channelId: string; botId: string; interactionId: string; content: string }) {
    const me = useChat.getState().me?.id ?? ''
    const command = get().thinking[channelId]?.find((t) => t.botId === botId)?.command
    const message: EphemeralMessage = {
      id: `eph-${interactionId}-${++seq}`,
      channelId,
      authorId: botId,
      content: String(content ?? ''),
      createdAt: Date.now(),
      ...(command ? { interaction: { userId: me, command } } : {}),
      ephemeral: true,
    }
    bots.stopThinking(channelId, botId)
    set((st) => ({ ephemeral: { ...st.ephemeral, [channelId]: [...(st.ephemeral[channelId] ?? []), message] } }))
  },

  /** «Скрыть» у скрытого ответа */
  dismissEphemeral(channelId: string, id: string) {
    set((st) => ({ ephemeral: { ...st.ephemeral, [channelId]: (st.ephemeral[channelId] ?? []).filter((m) => m.id !== id) } }))
  },

  reset() {
    for (const t of timers.values()) window.clearTimeout(t)
    timers.clear()
    replied.clear()
    set({ thinking: {}, ephemeral: {} }, true)
  },
}

export const isEphemeral = (m: Message): m is EphemeralMessage => (m as Partial<EphemeralMessage>).ephemeral === true

// ============ слэш-команды ботов ============

/** Команда бота на этом сервере — для подсказки над полем ввода */
export interface BotCommandRef {
  botId: string
  botName: string
  command: BotCommand
}

const NO_BOT_COMMANDS: BotCommandRef[] = []

/** Все команды ботов сервера (по порядку ботов, внутри — по имени) */
export function botCommandsOf(guild: Guild | undefined, users: Record<string, User>): BotCommandRef[] {
  if (!guild?.bots?.length) return NO_BOT_COMMANDS
  const out: BotCommandRef[] = []
  for (const b of guild.bots) {
    const botName = users[b.id]?.displayName ?? guild.members.find((m) => m.id === b.id)?.displayName ?? 'Бот'
    for (const command of [...(b.commands ?? [])].sort((x, y) => x.name.localeCompare(y.name))) out.push({ botId: b.id, botName, command })
  }
  return out
}

/** Как вызывать: «<sides> [text]» — обязательные в угловых скобках, остальные в квадратных */
export function commandUsage(c: BotCommand): string {
  return (c.options ?? []).map((o) => (o.required ? `<${o.name}>` : `[${o.name}]`)).join(' ')
}

/** «/roll 20» → { name: 'roll', text: '20' }; не команда — null */
export function parseCommand(text: string): { name: string; text: string } | null {
  const m = /^\/([a-z0-9_-]{1,32})(?:\s+([\s\S]*))?$/i.exec(text)
  if (!m) return null
  return { name: m[1].toLowerCase(), text: m[2] ?? '' }
}

// ============ добавление бота на сервер ============

/**
 * Права, которые предлагаем боту при добавлении — только те, что бот может применить через Bot API
 * (голосовых нет — в голос боты пока не заходят; «Администратора» — никогда)
 */
export const BOT_PERMISSION_GROUPS: { title: string; perms: Permission[] }[] = [
  { title: 'Сообщения', perms: ['VIEW_CHANNEL', 'SEND_MESSAGES', 'MANAGE_MESSAGES', 'MENTION_EVERYONE'] },
  { title: 'Модерация', perms: ['MANAGE_ROLES', 'KICK_MEMBERS'] },
]

export const BOT_DEFAULT_PERMS: Permission[] = ['VIEW_CHANNEL', 'SEND_MESSAGES']

/** Что значит галочка «Читать все сообщения» */
export const READ_ALL_HINT =
  'Бот видит всю переписку и историю в каналах, которые видит его роль. Без этого ему приходят только команды, упоминания и ответы на его сообщения.'

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

/** id бота из того, что вставили: сам id или ссылка вида https://сайт/?addbot=<id> */
export function botIdFrom(input: string): string {
  const raw = input.trim()
  if (!raw) return ''
  try {
    const fromLink = new URL(raw, window.location.origin).searchParams.get('addbot')
    if (fromLink) return fromLink.trim()
  } catch {
    // не ссылка — разберём как есть
  }
  const param = /[?&]addbot=([^&#\s]+)/.exec(raw)?.[1]
  if (param) return decodeURIComponent(param)
  return UUID.exec(raw)?.[0] ?? raw
}

/** Ссылка-приглашение бота */
export const botInviteLink = (botId: string) => `${window.location.origin}/?addbot=${botId}`

// ============ что за бот (карточка профиля) ============

/** Описание и автор бота — для карточки профиля; минуту помним, чтобы не спрашивать сервер на каждый клик */
const infoCache = new Map<string, { at: number; value: Promise<BotLookup | null> }>()

function botInfo(botId: string): Promise<BotLookup | null> {
  const hit = infoCache.get(botId)
  if (hit && Date.now() - hit.at < 60_000) return hit.value
  // чужой непубличный бот — 404: тогда просто без подробностей
  const value = api.lookupBot(botId).catch(() => null)
  infoCache.set(botId, { at: Date.now(), value })
  return value
}

export function useBotInfo(botId: string | null): BotLookup | null {
  const [info, setInfo] = useState<BotLookup | null>(null)
  useEffect(() => {
    setInfo(null)
    if (!botId) return
    let alive = true
    void botInfo(botId).then((v) => alive && setInfo(v))
    return () => {
      alive = false
    }
  }, [botId])
  return info
}

// ============ ссылка ?addbot=<id> ============

const ADDBOT_KEY = 'nuntius.addbot'
let pendingAddBot: string | null = null

/**
 * При запуске: запоминаем ?addbot=<id> (переживёт вход в аккаунт — форма входа меняет адрес) и убираем его из адреса,
 * чтобы окно не открывалось снова после перезагрузки.
 */
export function captureAddBotLink() {
  let id: string | null = null
  try {
    const url = new URL(window.location.href)
    id = url.searchParams.get('addbot')
    if (id === null) return
    url.searchParams.delete('addbot')
    window.history.replaceState(window.history.state, '', `${url.pathname}${url.search}${url.hash}`)
  } catch {
    return
  }
  id = id.trim()
  if (!id) return
  pendingAddBot = id
  try {
    sessionStorage.setItem(ADDBOT_KEY, id)
  } catch {
    // приватный режим — хватит и памяти
  }
}

/** Забрать отложенную ссылку (один раз) */
export function takeAddBotLink(): string | null {
  let id = pendingAddBot
  try {
    id = id ?? sessionStorage.getItem(ADDBOT_KEY)
    sessionStorage.removeItem(ADDBOT_KEY)
  } catch {
    // нет sessionStorage — только то, что в памяти
  }
  pendingAddBot = null
  return id
}

// ============ буфер обмена ============

/** Скопировать текст; без clipboard API (сайт по http в локальной сети) — через скрытое поле. false — не вышло */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // ниже — старый способ
  }
  try {
    const el = document.createElement('textarea')
    el.value = text
    el.setAttribute('readonly', '')
    el.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none'
    document.body.appendChild(el)
    el.select()
    const ok = document.execCommand('copy')
    el.remove()
    return ok
  } catch {
    return false
  }
}
