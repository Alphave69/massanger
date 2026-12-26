import { create } from 'zustand'
import { api, SYSTEM_AUTHOR, type DmView, type FriendEntry, type FriendState, type Guild, type HistoryMode, type InitialState, type Me, type Message, type Presence, type User } from './api'
import { HistoryLoad, WINDOW_SIZE, type PageEdges } from './history'
import { isMobile } from './mobile'
import { selfPresence } from './status'
import { useUi } from './ui'

export type FriendsTab = 'online' | 'all' | 'pending' | 'add'

/** channelId у сервера — только чтобы открыть нужный канал (из уведомления); в состоянии не хранится */
export type View = { kind: 'home'; tab: FriendsTab } | { kind: 'dm'; dmId: string } | { kind: 'guild'; guildId: string; channelId?: string }

export interface FriendRef {
  userId: string
  state: FriendState
  since: number
}

export interface DmRef {
  id: string
  kind: 'dm' | 'group'
  name: string
  ownerId: string | null
  memberIds: string[]
  /** Собеседник в личке (у группы — null) */
  userId: string | null
  lastMessageAt: number
}

export interface Toast {
  id: number
  title: string
  text?: string
  userId?: string
  action?: View
  /** ошибка: на экране одновременно не больше одной такой */
  error?: boolean
}

interface ChatState {
  me: Me | null
  users: Record<string, User>
  guilds: Guild[]
  friends: FriendRef[]
  dms: DmRef[]
  presence: Record<string, Presence>
  messages: Record<string, Message[]>
  pages: Record<string, PageEdges>
  historyEpoch: number
  typing: Record<string, Record<string, number>>
  unread: Record<string, number>
  /** Сколько непрочитанных упоминаний меня в канале («@» у канала и сервера) */
  mentions: Record<string, number>
  view: View
  channelByGuild: Record<string, string>
  connected: boolean
  ready: boolean
  toasts: Toast[]
}

const initial: ChatState = {
  me: null,
  users: {},
  guilds: [],
  friends: [],
  dms: [],
  presence: {},
  messages: {},
  pages: {},
  historyEpoch: 0,
  typing: {},
  unread: {},
  mentions: {},
  view: { kind: 'home', tab: 'online' },
  channelByGuild: {},
  connected: true,
  ready: false,
  toasts: [],
}

export const useChat = create<ChatState>(() => initial)

const set = useChat.setState
const get = useChat.getState

/** Забыть сообщения, «печатает…» и непрочитанное в каналах, которых у нас больше нет */
function forgetChannels(st: ChatState, ids: string[]): Partial<ChatState> {
  if (!ids.length) return {}
  const messages = { ...st.messages }
  const pages = { ...st.pages }
  const typing = { ...st.typing }
  const unread = { ...st.unread }
  const mentions = { ...st.mentions }
  for (const id of ids) {
    delete messages[id]
    delete pages[id]
    requests.delete(id)
    staleChannels.delete(id)
    delete typing[id]
    delete unread[id]
    delete mentions[id]
  }
  return { messages, pages, typing, unread, mentions }
}

function withUsers(users: Record<string, User>, list: (User | null | undefined)[]) {
  const next = { ...users }
  for (const u of list) if (u) next[u.id] = u
  return next
}

const toFriendRef = (f: FriendEntry): FriendRef => ({ userId: f.user.id, state: f.state, since: f.since })
const toDmRef = (d: DmView): DmRef => ({
  id: d.id,
  kind: d.kind,
  name: d.name,
  ownerId: d.ownerId,
  memberIds: d.members.map((m) => m.id),
  userId: d.user?.id ?? null,
  lastMessageAt: d.lastMessageAt,
})

/** Название переписки: имя собеседника, название группы или имена участников */
export function dmTitle(st: ChatState, dm: DmRef): string {
  if (dm.kind === 'dm') return (dm.userId && st.users[dm.userId]?.displayName) || 'Переписка'
  if (dm.name) return dm.name
  const names = dm.memberIds.filter((id) => id !== st.me?.id).map((id) => st.users[id]?.displayName ?? '…')
  return names.length ? names.join(', ') : 'Пустая группа'
}

// ============ селекторы ============

export function activeChannelId(st: ChatState = get()): string | null {
  const v = st.view
  if (v.kind === 'dm') return v.dmId
  if (v.kind === 'guild') {
    const guild = st.guilds.find((g) => g.id === v.guildId)
    if (!guild) return null
    // Открыт может быть и голосовой канал (тогда в середине — «сцена» звонка)
    const remembered = guild.channels.find((c) => c.id === st.channelByGuild[guild.id])
    return (remembered ?? guild.channels.find((c) => c.type === 'text'))?.id ?? null
  }
  return null
}

export function presenceFrom(presence: Record<string, Presence>, me: Me | null, userId: string): Presence {
  if (me && userId === me.id) return selfPresence(me.status)
  return presence[userId] ?? 'offline'
}

export const presenceOf = (st: ChatState, userId: string) => presenceFrom(st.presence, st.me, userId)

export const isDmChannel = (st: ChatState, channelId: string) => st.dms.some((d) => d.id === channelId)

// ============ действия ============

let toastSeq = 0
/** Каналы, чья загруженная история могла устареть (было переподключение) — перезагрузим при открытии */
const staleChannels = new Set<string>()
const requests = new Map<string, HistoryLoad>()
let readingAbove: string | null = null

export const chat = {
  reset() {
    staleChannels.clear()
    requests.clear()
    readingAbove = null
    set(initial, true)
  },

  init(s: InitialState) {
    const st = get()
    const visible = new Set([...s.guilds.flatMap((g) => g.channels.map((c) => c.id)), ...s.dms.map((d) => d.id)])
    const gone = [...new Set([...Object.keys(st.messages), ...requests.keys()])].filter((id) => !visible.has(id))
    // Повторная загрузка (после обрыва связи) не должна выкидывать с открытого экрана
    const v = st.view
    const keepView =
      st.ready &&
      (v.kind === 'home' || (v.kind === 'dm' && s.dms.some((d) => d.id === v.dmId)) || (v.kind === 'guild' && s.guilds.some((g) => g.id === v.guildId)))
    // Снимок мог собраться раньше, чем пришёл me:update с новым значком, — новое не теряем
    const me =
      st.me?.id === s.user.id
        ? {
            ...s.user,
            badges: [...s.user.badges, ...st.me.badges.filter((b) => !s.user.badges.some((x) => x.id === b.id))],
            eggs: [...s.user.eggs, ...st.me.eggs.filter((e) => !s.user.eggs.some((x) => x.id === e.id))],
          }
        : s.user
    set({
      ...forgetChannels(st, gone),
      me,
      users: withUsers(st.users, [
        s.user,
        ...s.guilds.flatMap((g) => g.members),
        ...s.friends.map((f) => f.user),
        ...s.dms.flatMap((d) => d.members),
      ]),
      guilds: s.guilds,
      friends: s.friends.map(toFriendRef),
      dms: s.dms.filter((d) => d.kind === 'group' || d.user).map(toDmRef),
      presence: s.presence,
      view: keepView ? st.view : s.guilds[0] ? { kind: 'guild', guildId: s.guilds[0].id } : { kind: 'home', tab: 'online' },
      ready: true,
    })
  },

  setView(view: View) {
    if (view.kind === 'guild' && view.channelId) return chat.openGuildChannel(view.guildId, view.channelId)
    set({ view })
    chat.markRead()
  },

  openGuildChannel(guildId: string, channelId: string) {
    set((st) => ({ view: { kind: 'guild', guildId }, channelByGuild: { ...st.channelByGuild, [guildId]: channelId } }))
    chat.markRead()
  },

  /** Сбросить непрочитанное у открытого канала */
  markRead() {
    const id = activeChannelId()
    if (id && get().unread[id]) set((st) => ({ unread: { ...st.unread, [id]: 0 } }))
    if (id && get().mentions[id]) set((st) => ({ mentions: { ...st.mentions, [id]: 0 } }))
  },

  setConnected(connected: boolean) {
    set({ connected })
  },

  setMe(me: Me) {
    set((st) => ({ me, users: withUsers(st.users, [me]) }))
  },

  upsertUser(user: User) {
    set((st) => ({
      users: withUsers(st.users, [user]),
      me: st.me && st.me.id === user.id ? { ...st.me, ...user } : st.me,
      guilds: st.guilds.map((g) =>
        g.members.some((m) => m.id === user.id) ? { ...g, members: g.members.map((m) => (m.id === user.id ? user : m)) } : g,
      ),
    }))
  },

  setPresence(presence: Record<string, Presence>) {
    set({ presence })
  },

  upsertGuild(guild: Guild) {
    set((st) => {
      // Удалённые каналы забываем совсем — иначе их непрочитанные навсегда висели бы в заголовке вкладки
      const gone = (st.guilds.find((g) => g.id === guild.id)?.channels ?? []).filter((c) => !guild.channels.some((x) => x.id === c.id)).map((c) => c.id)
      return {
        guilds: st.guilds.some((g) => g.id === guild.id) ? st.guilds.map((g) => (g.id === guild.id ? guild : g)) : [...st.guilds, guild],
        users: withUsers(st.users, guild.members),
        ...forgetChannels(st, gone),
      }
    })
  },

  setFriends(list: FriendEntry[]) {
    set((st) => ({ friends: list.map(toFriendRef), users: withUsers(st.users, list.map((f) => f.user)) }))
  },

  upsertDm(dm: DmView) {
    if (dm.kind === 'dm' && !dm.user) return
    set((st) => ({
      dms: [toDmRef(dm), ...st.dms.filter((d) => d.id !== dm.id)],
      users: withUsers(st.users, dm.members),
    }))
  },

  /** Нас убрали из группы (или мы вышли) */
  removeDm(dmId: string) {
    set((st) => ({
      dms: st.dms.filter((d) => d.id !== dmId),
      view: st.view.kind === 'dm' && st.view.dmId === dmId ? { kind: 'home', tab: 'online' } : st.view,
      // Вернут в группу — историю загрузим заново, без «дыры» за время отсутствия
      ...forgetChannels(st, [dmId]),
    }))
  },

  /** Сервер удалили или нас с него убрали */
  removeGuild(guildId: string) {
    set((st) => {
      const guilds = st.guilds.filter((g) => g.id !== guildId)
      const viewing = st.view.kind === 'guild' && st.view.guildId === guildId
      const channelIds = st.guilds.find((g) => g.id === guildId)?.channels.map((c) => c.id) ?? []
      return {
        guilds,
        view: viewing ? (guilds[0] ? { kind: 'guild', guildId: guilds[0].id } : { kind: 'home', tab: 'online' }) : st.view,
        ...forgetChannels(st, channelIds),
      }
    })
  },

  /** Сообщение удалили (автор или модератор) */
  removeMessage(channelId: string, messageId: string) {
    requests.get(channelId)?.remove(messageId)
    set((st) => {
      const list = st.messages[channelId]
      if (!list?.some((m) => m.id === messageId)) return {}
      return { messages: { ...st.messages, [channelId]: list.filter((m) => m.id !== messageId) } }
    })
  },

  /** Сообщение изменилось (реакции, правка) — заменить, если оно у нас загружено */
  updateMessage(m: Message) {
    requests.get(m.channelId)?.update(m)
    set((st) => {
      const list = st.messages[m.channelId]
      if (!list?.some((x) => x.id === m.id)) return {}
      return { messages: { ...st.messages, [m.channelId]: list.map((x) => (x.id === m.id ? m : x)) } }
    })
  },

  /** Меня упомянули в канале, который сейчас не на экране */
  bumpMention(channelId: string) {
    set((st) => ({ mentions: { ...st.mentions, [channelId]: (st.mentions[channelId] ?? 0) + 1 } }))
  },

  /** Пропущенный звонок — как непрочитанное в переписке */
  bumpUnread(channelId: string) {
    set((st) => ({ unread: { ...st.unread, [channelId]: (st.unread[channelId] ?? 0) + 1 } }))
  },

  markMessagesStale() {
    for (const id of Object.keys(get().messages)) staleChannels.add(id)
    requests.clear()
    set((st) => ({ historyEpoch: st.historyEpoch + 1 }))
  },

  isStale(channelId: string) {
    return staleChannels.has(channelId)
  },

  readingAbove(channelId: string | null) {
    readingAbove = channelId
  },

  /** Один актуальный запрос на канал. При смене сессии, потере прав или новом запросе старый ответ игнорируем. */
  async loadHistory(channelId: string, mode: HistoryMode = 'latest', around?: string, beforeCommit?: () => void) {
    const list = get().messages[channelId]
    const anchor = mode === 'before' ? list?.[0]?.id : mode === 'after' ? list?.at(-1)?.id : around
    if (mode !== 'latest' && !anchor) return false
    if ((mode === 'before' || mode === 'after') && requests.has(channelId)) return false
    const load = new HistoryLoad()
    requests.set(channelId, load)
    try {
      const page = await api.messages(channelId, mode, anchor)
      if (requests.get(channelId) !== load) return false
      const st = get()
      const { messages, ...edges } = load.merge(mode, page, st.messages[channelId] ?? [], st.pages[channelId])
      beforeCommit?.()
      staleChannels.delete(channelId)
      set({ messages: { ...st.messages, [channelId]: messages }, pages: { ...st.pages, [channelId]: edges } })
      return true
    } catch (error) {
      if (requests.get(channelId) !== load) return false
      throw error
    } finally {
      if (requests.get(channelId) === load) requests.delete(channelId)
    }
  },

  /** Добавить сообщение; возвращает, новое ли оно и открыт ли сейчас этот канал */
  addMessage(m: Message) {
    const st = get()
    const list = st.messages[m.channelId]
    const pending = requests.get(m.channelId)
    if (list?.some((x) => x.id === m.id) || (pending && !pending.add(m))) return { isNew: false, isActive: false, mine: false }

    const mine = m.authorId === st.me?.id
    // «Открыт» — только если чат и правда на экране: на телефоне со списка его не видно
    const isActive = activeChannelId(st) === m.channelId && !document.hidden && (!isMobile() || useUi.getState().mobileMain)
    const typingHere = st.typing[m.channelId]
    let typing = st.typing
    if (typingHere?.[m.authorId]) {
      const { [m.authorId]: _gone, ...rest } = typingHere
      typing = { ...st.typing, [m.channelId]: rest }
    }

    const edges = st.pages[m.channelId]
    const full = list && list.length >= WINDOW_SIZE
    const keepPlace = !mine && full && readingAbove === m.channelId
    const append = list && !edges?.hasNewer && !keepPlace
    const page = full && !edges?.hasNewer
      ? { hasOlder: append || Boolean(edges?.hasOlder), hasNewer: !append }
      : null
    const jump = isActive && mine && edges?.hasNewer
    if (jump) staleChannels.add(m.channelId)
    set({
      messages: append ? { ...st.messages, [m.channelId]: [...list, m].slice(-WINDOW_SIZE) } : st.messages,
      pages: page ? { ...st.pages, [m.channelId]: page } : st.pages,
      historyEpoch: jump ? st.historyEpoch + 1 : st.historyEpoch,
      // служебные сообщения («теперь вы друзья») не считаем непрочитанными
      unread: !mine && !isActive && m.authorId !== SYSTEM_AUTHOR ? { ...st.unread, [m.channelId]: (st.unread[m.channelId] ?? 0) + 1 } : st.unread,
      typing,
    })
    return { isNew: true, isActive, mine }
  },

  setTyping(channelId: string, userId: string, until: number) {
    set((st) => ({ typing: { ...st.typing, [channelId]: { ...st.typing[channelId], [userId]: until } } }))
  },

  pruneTyping() {
    const now = Date.now()
    const st = get()
    let changed = false
    const next: ChatState['typing'] = {}
    for (const [ch, users] of Object.entries(st.typing)) {
      next[ch] = {}
      for (const [uid, until] of Object.entries(users)) {
        if (until > now) next[ch][uid] = until
        else changed = true
      }
    }
    if (changed) set({ typing: next })
  },

  toast(t: Omit<Toast, 'id'>) {
    const id = ++toastSeq
    // Такой же уже на экране — не дублируем, а показываем заново (таймер с начала);
    // новая ошибка заменяет прежнюю — стопки «Не отправлено» сверху не будет
    const same = (x: Toast) => x.title === t.title && x.text === t.text && x.userId === t.userId
    set((st) => ({ toasts: [...st.toasts.filter((x) => !same(x) && !(t.error && x.error)).slice(-3), { ...t, id }] }))
    window.setTimeout(() => chat.dismissToast(id), 4500)
  },

  dismissToast(id: number) {
    set((st) => ({ toasts: st.toasts.filter((t) => t.id !== id) }))
  },
}
