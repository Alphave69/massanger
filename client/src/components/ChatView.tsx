import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { ArrowLeft, ArrowUp, LoaderCircle, Lock, PanelRight, Phone, UserPlus, Users, Video } from 'lucide-react'
import { ApiError, SYSTEM_AUTHOR, type HistoryMode, type Message, type User, type VoiceMember } from '../lib/api'
import { botCommandsOf, commandUsage, isEphemeral, parseCommand, useBots, type BotCommandRef, type EphemeralMessage } from '../lib/bots'
import { nameColor } from '../lib/color'
import { findEgg, introClick, isAprilFools } from '../lib/eggs'
import { formatDay, formatStamp, MEMBERS, plural, sameDay } from '../lib/format'
import { messageRights, msgUi, useMsgUi } from '../lib/msgActions'
import { can, guildOfChannel, roleColor } from '../lib/perms'
import { musicCommand } from '../lib/music'
import { runBotCommand, sendMessage, sendTyping } from '../lib/realtime'
import { STATUS_LABEL } from '../lib/status'
import { activeChannelId, chat, dmTitle, presenceOf, useChat } from '../lib/store'
import { ui, useUi } from '../lib/ui'
import { joinVoice, toggleCamera, useVoice } from '../lib/voice'
import { isMobile, useIsMobile } from '../lib/mobile'
import { useSettings } from '../lib/settings'
import { Avatar } from './Avatar'
import { BotTag, UserTags } from './UserTags'
import { GroupAvatar } from './groups/GroupAvatar'
import { EphemeralItem, MessageItem, SystemItem } from './chat/MessageItem'
import { ReplyBar } from './chat/ReplyQuote'
import { MentionHints } from './chat/MentionHints'
import { SlowWarning, useSlowLeft } from './chat/SlowWarning'
import { mentionables, suggest, toTokens, type Suggestion } from '../lib/mentions'
import { nudgeSlow, useSlow } from '../lib/antispam'
import { AttachButton, AttachmentStrip, DropOverlay, useComposerFiles, useDropTarget, useFileDrop } from './chat/Attachments'
import { VoiceStage } from './voice/VoiceStage'
import { MembersChip } from './HeadChips'

const GROUP_WINDOW = 7 * 60 * 1000
const UNKNOWN: User = { id: 'unknown', username: 'unknown', displayName: 'Неизвестный', customStatus: '', bio: '', createdAt: 0, verified: false, number: 0, badges: [] }
const NO_MEMBERS: VoiceMember[] = []
/** Столько секунд «печатает…» без перерыва — уже не сообщение, а поэма (пасхалка) */
const POEM_AFTER = 40_000

interface Command {
  name: string
  args?: string
  hint: string
}

/** Команды, которые понимает сервер (подсказка над полем ввода) */
const COMMANDS: Command[] = [
  { name: 'roll', args: '[N | NdM]', hint: 'Бросить кубик: d6, /roll 20 или /roll 2d6' },
  { name: 'flip', hint: 'Подбросить монетку — орёл или решка' },
  { name: '8ball', args: 'вопрос', hint: 'Спросить магический шар' },
  { name: 'me', args: 'действие', hint: 'Написать о себе в третьем лице' },
  { name: 'shrug', args: '[текст]', hint: 'Пожать плечами ¯\\_(ツ)_/¯' },
  { name: 'tableflip', args: '[текст]', hint: 'Перевернуть стол (╯°□°)╯︵ ┻━┻' },
  { name: 'unflip', hint: 'Поставить стол на место ┬─┬ ノ( ゜-゜ノ)' },
  { name: 'lenny', hint: 'Загадочное лицо ( ͡° ͜ʖ ͡°)' },
  { name: 'play', args: 'ссылка или название', hint: 'Музыка в голосовом канале, где ты сидишь' },
  { name: 'pause', hint: 'Музыка: пауза или продолжить' },
  { name: 'skip', hint: 'Пропустить песню' },
  { name: 'stop', hint: 'Выключить музыку и очистить очередь' },
]

/** Пункт подсказки «/»: встроенная команда или команда бота */
type Hint = { kind: 'builtin'; name: string; cmd: Command } | { kind: 'bot'; name: string; ref: BotCommandRef }

const hintKey = (h: Hint) => (h.kind === 'bot' ? `${h.ref.botId}:${h.name}` : h.name)

/** Скрытые ответы ботов — в ленту по времени, среди настоящих сообщений */
function withEphemeral(messages: Message[] | undefined, extra: EphemeralMessage[] | undefined): Message[] | undefined {
  if (!messages || !extra?.length) return messages
  const out: Message[] = []
  let j = 0
  for (const m of messages) {
    while (j < extra.length && extra[j].createdAt < m.createdAt) out.push(extra[j++])
    out.push(m)
  }
  while (j < extra.length) out.push(extra[j++])
  return out
}

/** Позвонить в личку/группу (или зайти в уже идущий звонок), по желанию — сразу с камерой */
async function startCall(roomId: string, video: boolean) {
  await joinVoice(roomId)
  if (video && !useVoice.getState().localCamera) void toggleCamera()
}

/** Телефон: «назад» к списку каналов и личек — слева в шапке. Точка — есть непрочитанное в других чатах */
export function BackButton() {
  const mobile = useIsMobile()
  const elsewhere = useChat((s) => {
    const here = activeChannelId(s)
    return Object.entries(s.unread).some(([id, n]) => n > 0 && id !== here)
  })
  if (!mobile) return null
  return (
    <button className="icon-btn main__back" onClick={ui.showNav} aria-label="Назад к списку">
      <ArrowLeft size={22} />
      {elsewhere && <span className="main__back-dot" />}
    </button>
  )
}

export function ChatView() {
  const view = useChat((s) => s.view)
  const channelId = useChat((s) => activeChannelId(s))
  const guild = useChat((s) => (s.view.kind === 'guild' ? s.guilds.find((g) => g.id === (s.view as { guildId: string }).guildId) : undefined))
  const dm = useChat((s) => (s.view.kind === 'dm' ? s.dms.find((d) => d.id === (s.view as { dmId: string }).dmId) : undefined))
  const dmUser = useChat((s) => (dm?.userId ? s.users[dm.userId] : undefined))
  const dmStatus = useChat((s) => (dm?.userId ? presenceOf(s, dm.userId) : 'offline'))
  const group = dm?.kind === 'group' ? dm : undefined
  const groupTitle = useChat((s) => (group ? dmTitle(s, group) : ''))
  const callMembers = useVoice((s) => (dm ? (s.rooms[dm.id] ?? NO_MEMBERS) : NO_MEMBERS))
  const inCall = useVoice((s) => Boolean(dm) && s.roomId === dm?.id)
  const history = useChat((s) => (channelId ? s.messages[channelId] : undefined))
  const edges = useChat((s) => (channelId ? s.pages[channelId] : undefined))
  const historyEpoch = useChat((s) => s.historyEpoch)
  const ephemeral = useBots((s) => (channelId ? s.ephemeral[channelId] : undefined))
  // лента: история + скрытые ответы ботов мне (их нет на сервере)
  const messages = useMemo(() => {
    const start = edges?.hasOlder ? history?.[0]?.createdAt : undefined
    const end = edges?.hasNewer ? history?.at(-1)?.createdAt : undefined
    return withEphemeral(history, ephemeral?.filter((m) => (!start || m.createdAt >= start) && (!end || m.createdAt <= end)))
  }, [history, ephemeral, edges])
  const groups = useMemo(() => groupMessages(messages ?? []), [messages])
  // какие боты «думают» над моей командой в этом канале
  const thinking = useBots(useShallow((s) => (channelId ? (s.thinking[channelId] ?? []).map((t) => t.botId) : [])))
  const users = useChat((s) => s.users)
  const meId = useChat((s) => s.me!.id)
  const typingIds = useChat(useShallow((s) => (channelId ? Object.keys(s.typing[channelId] ?? {}) : [])))
  // поменяли формат времени во «Внешнем виде» — перерисуем подписи у сообщений сразу
  useSettings((s) => `${s.clock24}${s.clockSeconds}`)
  const asideOpen = useUi((s) => s.asideOpen)
  const mobile = useIsMobile()
  // файлы, которые тащат мышью на чат
  const drop = useFileDrop()

  const channel = guild?.channels.find((c) => c.id === channelId)

  // История канала — при первом открытии (и если после переподключения она могла устареть).
  // Не загрузилась — повторяем сами (2, 4, 8, потом каждые 15 с; сразу — когда вернулась связь)
  const [historyFailed, setHistoryFailed] = useState(false)
  const [historyTry, setHistoryTry] = useState(0)
  const [paging, setPaging] = useState<HistoryMode | null>(null)
  useEffect(() => {
    setHistoryFailed(false)
    setPaging(null)
    if (!channelId || channel?.type === 'voice') return
    const state = useChat.getState()
    if (state.messages[channelId] && !state.pages[channelId]?.hasNewer && !chat.isStale(channelId)) return
    let alive = true
    let timer = 0
    let fails = 0
    const load = () => {
      timer = 0
      chat.loadHistory(channelId, 'latest', undefined, () => {
        if (alive) stickToBottom.current = true
      })
        .then((applied) => {
          if (!alive || !applied) return
          setHistoryFailed(false)
        })
        .catch(() => {
          if (!alive) return
          setHistoryFailed(true)
          timer = window.setTimeout(load, [2000, 4000, 8000][fails++] ?? 15_000)
        })
    }
    load()
    const now = () => {
      if (!timer) return
      window.clearTimeout(timer)
      load()
    }
    window.addEventListener('online', now)
    const stop = useChat.subscribe((st, prev) => st.connected && !prev.connected && now())
    return () => {
      alive = false
      window.clearTimeout(timer)
      window.removeEventListener('online', now)
      stop()
    }
  }, [channelId, channel?.type, historyTry, historyEpoch])

  // --- прокрутка и анимация только новых сообщений ---
  const scrollRef = useRef<HTMLDivElement>(null)
  const stickToBottom = useRef(true)
  const anchor = useRef<{ id: string; top: number } | null>(null)
  const lastTop = useRef(0)
  const baseline = useRef<{ channelId: string | null; ids: Set<string> | null }>({ channelId: null, ids: null })
  if (baseline.current.channelId !== channelId) {
    baseline.current = { channelId, ids: null }
    stickToBottom.current = true
    anchor.current = null
    lastTop.current = 0
  }
  if (!baseline.current.ids && messages) baseline.current.ids = new Set(messages.map((m) => m.id))
  const known = baseline.current.ids

  // К своему сообщению прокручиваем, только когда оно новое — а не когда поставили реакцию где-то выше
  const lastId = useRef<string | undefined>(undefined)
  // Пока открыто меню сообщения, ленту не дёргаем (иначе оно закрылось бы) — докрутим, когда закроют
  const pendingScroll = useRef(false)
  const menuOpen = useMsgUi((s) => s.menu !== null)

  useLayoutEffect(() => () => chat.readingAbove(null), [channelId])

  const loadPage = async (mode: 'before' | 'after' | 'latest') => {
    if (!channelId || paging) return
    setPaging(mode)
    try {
      await chat.loadHistory(channelId, mode, undefined, () => {
        if (activeChannelId() !== channelId) return
        const el = scrollRef.current
        if (!el) return
        baseline.current.ids = null
        if (mode === 'latest') {
          stickToBottom.current = true
          return
        }
        // Запоминаем положение видимого сообщения непосредственно перед заменой списка.
        // Сравнивать только scrollHeight нельзя — с другой стороны окна тоже исчезает страница.
        const top = el.getBoundingClientRect().top
        const row = Array.from(el.querySelectorAll<HTMLElement>('[data-mid]')).find((n) => n.getBoundingClientRect().bottom > top)
        if (row?.dataset.mid) anchor.current = { id: row.dataset.mid, top: row.getBoundingClientRect().top }
      })
    } catch (error) {
      if (activeChannelId() !== channelId) return
      if (error instanceof ApiError && error.status === 409) chat.markMessagesStale()
      else chat.toast({ title: 'Не удалось загрузить историю', text: 'Повтори попытку, когда появится связь', error: true })
    } finally {
      if (activeChannelId() === channelId) setPaging(null)
    }
  }

  useLayoutEffect(() => {
    const el = scrollRef.current
    if (!el || !messages) return
    const last = messages[messages.length - 1]
    const appended = last?.id !== lastId.current
    lastId.current = last?.id
    const saved = anchor.current
    anchor.current = null
    if (saved) {
      const row = el.querySelector<HTMLElement>(`[data-mid="${CSS.escape(saved.id)}"]`)
      if (row) {
        el.scrollTop += row.getBoundingClientRect().top - saved.top
        lastTop.current = el.scrollTop
        stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        chat.readingAbove(stickToBottom.current ? null : channelId)
      }
      return
    }
    // своё новое сообщение и скрытый ответ бота мне — показываем, даже если читали выше
    if (!stickToBottom.current && !(appended && last && (last.authorId === meId || isEphemeral(last)))) return
    if (useMsgUi.getState().menu) {
      pendingScroll.current = true
      return
    }
    el.scrollTo({ top: el.scrollHeight, behavior: known && known.size < messages.length ? 'smooth' : 'auto' })
  }, [messages, meId, known, channelId])

  useEffect(() => {
    const el = scrollRef.current
    if (menuOpen || !pendingScroll.current || !el) return
    pendingScroll.current = false
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' })
  }, [menuOpen])

  const onScroll = () => {
    const el = scrollRef.current
    if (!el) return
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight
    stickToBottom.current = bottom < 80
    chat.readingAbove(stickToBottom.current ? null : channelId)
    if (el.scrollTop < lastTop.current && el.scrollTop < 120 && edges?.hasOlder) void loadPage('before')
    if (el.scrollTop > lastTop.current && bottom < 120 && edges?.hasNewer) void loadPage('after')
    lastTop.current = el.scrollTop
  }

  // Лента стала ниже (выехала клавиатура телефона, над полем ввода появился ответ, поле выросло) —
  // если читали самый низ, он и остаётся на виду
  const hasFeed = Boolean(channelId) && !(view.kind === 'guild' && !channel) && !(view.kind === 'dm' && !dmUser && !group)
  useEffect(() => {
    const el = scrollRef.current
    if (!hasFeed || !el || typeof ResizeObserver === 'undefined') return
    let height = el.clientHeight
    const ro = new ResizeObserver(() => {
      const h = el.clientHeight
      if (h < height && stickToBottom.current) el.scrollTop = el.scrollHeight
      height = h
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [hasFeed, channelId])

  if (!channelId || (view.kind === 'guild' && !channel) || (view.kind === 'dm' && !dmUser && !group)) {
    // На телефоне и пустой экран (например, удалили все текстовые каналы) — с кнопкой «назад» к списку
    return (
      <section className="main panel">
        {mobile && (
          <header className="main__head">
            <BackButton />
          </header>
        )}
      </section>
    )
  }

  const placeholder = group ? `Написать в «${groupTitle}»` : dmUser ? `Написать @${dmUser.username}` : `Написать в #${channel!.name}`
  const typers = typingIds.filter((id) => id !== meId)
  // На сервере писать можно не везде — без права SEND_MESSAGES вместо поля ввода плашка
  const canSend = !guild || can(guild, 'SEND_MESSAGES', channelId)
  // файлы — отдельное право (в личках и группах можно всегда)
  const canAttach = canSend && (!guild || can(guild, 'ATTACH_FILES', channelId))
  const april = isAprilFools()

  return (
    <section className="main panel glow chat" {...drop.handlers}>
      <DropOverlay on={drop.over} allowed={canAttach} />
      <header className="main__head">
        <BackButton />
        {group ? (
          <div className="main__title">
            <GroupAvatar memberIds={group.memberIds} size={30} />
            <h2 className="truncate">{groupTitle}</h2>
            <span className="main__sub">{plural(group.memberIds.length, MEMBERS)}</span>
          </div>
        ) : dmUser ? (
          <button className="main__title main__title--user" onClick={(e) => ui.showProfile(dmUser.id, e.currentTarget)}>
            <Avatar user={dmUser} size={30} status={dmStatus} />
            <h2>{dmUser.displayName}</h2>
            <UserTags user={dmUser} size={16} />
            <span className="main__sub">{dmUser.customStatus || STATUS_LABEL[dmStatus]}</span>
          </button>
        ) : (
          <div className="main__title">
            <span className="hash-tile">#</span>
            <h2>{channel!.name}</h2>
            <span className="main__sub">текстовый канал · {guild!.name}</span>
          </div>
        )}
        <div className="main__actions">
          {guild && (
            <span className="main__chips">
              <MembersChip guild={guild} />
            </span>
          )}
          {dm && !inCall && (
            <>
              <button className="icon-btn" onClick={() => void startCall(dm.id, false)} data-tip={callMembers.length ? 'Присоединиться к звонку' : 'Голосовой звонок'}>
                <Phone size={19} />
              </button>
              <button className="icon-btn" onClick={() => void startCall(dm.id, true)} data-tip="Видеозвонок">
                <Video size={19} />
              </button>
            </>
          )}
          {group && (
            <button className="icon-btn" onClick={() => ui.openGroupModal({ mode: 'add', dmId: group.id })} data-tip="Добавить друзей">
              <UserPlus size={19} />
            </button>
          )}
          <button className={`icon-btn${asideOpen ? ' is-active' : ''}`} onClick={ui.toggleAside} data-tip={dmUser ? 'Профиль' : 'Участники'}>
            {dmUser ? <PanelRight size={19} /> : <Users size={19} />}
          </button>
        </div>
      </header>

      {dm && inCall && <VoiceStage roomId={dm.id} variant="call" />}
      {dm && !inCall && callMembers.length > 0 && <CallBanner members={callMembers} onJoin={() => void startCall(dm.id, false)} />}

      <div className="main__scroll chat__scroll" ref={scrollRef} onScroll={onScroll}>
        <div className="chat__spacer" />

        {edges?.hasOlder ? (
          <button type="button" className="btn btn--ghost chat__page" disabled={Boolean(paging)} onClick={() => void loadPage('before')}>
            {paging === 'before' ? 'Загружаю…' : 'Загрузить предыдущие сообщения'}
          </button>
        ) : !messages ? null : group ? (
          <Welcome
            key={channelId}
            channelId={channelId}
            visual={<GroupAvatar memberIds={group.memberIds} size={84} />}
            title={groupTitle}
            text={
              april ? (
                <>
                  Это конец группы <b>{groupTitle}</b>… Шутка, с 1 апреля ✦ Это только начало — переписывайтесь и созванивайтесь всем вместе.
                </>
              ) : (
                <>
                  Это начало группы <b>{groupTitle}</b>. Здесь можно переписываться и созваниваться всем вместе.
                </>
              )
            }
          />
        ) : dmUser ? (
          <Welcome
            key={channelId}
            channelId={channelId}
            visual={<Avatar user={dmUser} size={84} status={dmStatus} ring />}
            title={
              <>
                {dmUser.displayName} <UserTags user={dmUser} size={22} />
              </>
            }
            tag={`@${dmUser.username}`}
            text={
              april ? (
                <>
                  Это конец вашей личной переписки с <b>{dmUser.displayName}</b>… Шутка, с 1 апреля ✦ Только вы двое — и это только начало.
                </>
              ) : (
                <>
                  Это начало вашей личной переписки с <b>{dmUser.displayName}</b>. Только вы двое.
                </>
              )
            }
          />
        ) : (
          <Welcome
            key={channelId}
            channelId={channelId}
            visual={<span className="welcome__hash">#</span>}
            title={`Добро пожаловать в #${channel!.name}!`}
            text={
              april
                ? `Это конец канала #${channel!.name}. Дальше ничего нет… Шутка, с 1 апреля ✦ Напиши что-нибудь первым.`
                : `Это начало канала #${channel!.name}. Напиши что-нибудь первым.`
            }
          />
        )}

        {messages === undefined && !historyFailed && <MessageSkeleton />}
        {historyFailed && (
          <div className="chat__retry">
            <span>Не загрузилось — пробуем ещё раз…</span>
            <button className="btn btn--ghost" onClick={() => setHistoryTry((n) => n + 1)}>
              Повторить
            </button>
          </div>
        )}

        {groups.map((g) => {
          if (g.authorId === SYSTEM_AUTHOR) {
            return (
              <Fragment key={g.messages[0].id}>
                {g.newDay && (
                  <div className="divider">
                    <span>{formatDay(g.messages[0].createdAt)}</span>
                  </div>
                )}
                {g.messages.map((m) => (
                  <SystemItem key={m.id} message={m} fresh={Boolean(known && !known.has(m.id))} />
                ))}
              </Fragment>
            )
          }
          const mine = g.authorId === meId
          const author = users[g.authorId] ?? UNKNOWN
          // цвет имени — цвет высшей цветной роли на сервере
          const color = guild ? roleColor(guild, g.authorId) : null
          return (
            <Fragment key={g.messages[0].id}>
              {g.newDay && (
                <div className="divider">
                  <span>{formatDay(g.messages[0].createdAt)}</span>
                </div>
              )}
              <div className={`mgroup${mine ? ' mgroup--mine' : ''}`}>
                {!mine && (
                  <button className="mgroup__avatar" onClick={(e) => ui.showProfile(author.id, e.currentTarget)}>
                    <Avatar user={author} size={38} />
                  </button>
                )}
                <div className="mgroup__body">
                  {!mine && (
                    <div className="mgroup__meta">
                      <button
                        className={`mgroup__author${color ? ' has-color' : ''}`}
                        style={nameColor(color)}
                        onClick={(e) => ui.showProfile(author.id, e.currentTarget)}
                      >
                        {author.displayName}
                      </button>
                      <UserTags user={author} />
                      <time>{formatStamp(g.messages[0].createdAt)}</time>
                    </div>
                  )}
                  {g.messages.map((m) =>
                    isEphemeral(m) ? (
                      <EphemeralItem key={m.id} message={m} fresh={Boolean(known && !known.has(m.id))} />
                    ) : (
                      <MessageItem key={m.id} message={m} fresh={Boolean(known && !known.has(m.id))} name={author.displayName} color={color} />
                    ),
                  )}
                </div>
              </div>
            </Fragment>
          )
        })}
        {edges?.hasNewer && (
          <button type="button" className="btn btn--ghost chat__page" disabled={Boolean(paging)} onClick={() => void loadPage('after')}>
            {paging === 'after' ? 'Загружаю…' : 'Загрузить следующие сообщения'}
          </button>
        )}
      </div>

      {edges?.hasNewer && (
        <button type="button" className="btn btn--ghost chat__latest" disabled={Boolean(paging)} onClick={() => void loadPage('latest')}>
          К последним сообщениям ↓
        </button>
      )}
      {canSend ? (
        <Composer key={channelId} channelId={channelId} placeholder={placeholder} canAttach={canAttach} />
      ) : (
        <div className="composer">
          <div className="composer__locked">
            <Lock size={15} />
            <span className="truncate">
              У тебя нет прав писать в <b>#{channel?.name}</b>
            </span>
          </div>
        </div>
      )}

      <TypingBar key={`typing:${channelId}`} ids={typers} thinking={thinking} />
    </section>
  )
}

/** Плашка «идёт звонок» — если звонят без нас */
function CallBanner({ members, onJoin }: { members: VoiceMember[]; onJoin: () => void }) {
  const users = useChat((s) => s.users)
  return (
    <div className="call-banner">
      <span className="call-banner__pulse" />
      <div className="call-banner__avatars">
        {members.slice(0, 4).map((m) => users[m.userId] && <Avatar key={m.userId} user={users[m.userId]} size={26} />)}
      </div>
      <span className="call-banner__text">
        <b>Идёт звонок</b> · {plural(members.length, MEMBERS)}
      </span>
      <button className="btn btn--primary btn--sm" onClick={onJoin}>
        <Phone size={15} /> Присоединиться
      </button>
    </div>
  )
}

interface Group {
  authorId: string
  newDay: boolean
  messages: Message[]
}

function groupMessages(list: Message[]): Group[] {
  const groups: Group[] = []
  let prev: Message | undefined
  for (const m of list) {
    const newDay = !prev || !sameDay(prev.createdAt, m.createdAt)
    const last = groups[groups.length - 1]
    if (last && !newDay && prev!.authorId === m.authorId && m.createdAt - prev!.createdAt < GROUP_WINDOW) {
      last.messages.push(m)
    } else {
      groups.push({ authorId: m.authorId, newDay, messages: [m] })
    }
    prev = m
  }
  return groups
}

/** Начало чата. Три клика по заголовку или тексту — спрятанная строка (пасхалка «Начало начал») */
function Welcome({ channelId, visual, title, tag, text }: { channelId: string; visual: ReactNode; title: ReactNode; tag?: string; text: ReactNode }) {
  const [secret, setSecret] = useState(false)
  const click = () => {
    if (introClick(channelId)) setSecret(true)
  }
  return (
    <div className="welcome">
      {visual}
      <h3 onClick={click}>{title}</h3>
      {tag && <span className="welcome__tag">{tag}</span>}
      <p onClick={click}>{text}</p>
      {secret && <p className="welcome__secret">…а где-то там, далеко, — его конец</p>}
    </div>
  )
}

/** «печатает…»; кто печатает без перерыва 40 секунд — «пишет поэму…»; после моей команды — «бот думает…» */
function TypingBar({ ids, thinking }: { ids: string[]; thinking: string[] }) {
  const users = useChat((s) => s.users)
  const since = useRef(new Map<string, number>())
  const [, tick] = useState(0)

  // Запоминаем, с какого момента человек печатает (ушёл больше чем на пару секунд — отсчёт заново)
  const now = Date.now()
  const map = since.current
  for (const id of ids) if (!map.has(id)) map.set(id, now)
  for (const id of map.keys()) if (!ids.includes(id)) map.delete(id)
  const poets = ids.filter((id) => now - (map.get(id) ?? now) >= POEM_AFTER)
  const hasPoet = poets.length > 0

  // Перерисоваться ровно тогда, когда кто-то «дописал до поэмы»
  useEffect(() => {
    const waiting = ids.filter((id) => !poets.includes(id))
    if (!waiting.length) return
    const next = Math.min(...waiting.map((id) => (map.get(id) ?? Date.now()) + POEM_AFTER)) - Date.now()
    const timer = window.setTimeout(() => tick((n) => n + 1), Math.max(0, next) + 50)
    return () => window.clearTimeout(timer)
  })

  useEffect(() => {
    if (hasPoet) findEgg('poem')
  }, [hasPoet])

  const names = ids.map((id) => users[id]?.displayName ?? '…')
  const verb =
    ids.length === 1 ? (hasPoet ? 'пишет поэму…' : 'печатает…') : poets.length === ids.length ? 'пишут поэму…' : 'печатают…'
  const botNames = thinking.map((id) => users[id]?.displayName ?? 'Бот')
  const shown = ids.length > 0 || thinking.length > 0

  return (
    <div className={`typing${shown ? ' is-visible' : ''}${hasPoet ? ' is-poem' : ''}`}>
      {shown && (
        <>
          <span className="typing__dots">
            <i />
            <i />
            <i />
          </span>
          <span className="truncate">
            {ids.length > 0 && (
              <>
                <b>{names.slice(0, 3).join(', ')}</b> {verb}
              </>
            )}
            {ids.length > 0 && thinking.length > 0 && ' · '}
            {thinking.length > 0 && (
              <span className="typing__bot">
                <b>{botNames.slice(0, 3).join(', ')}</b> {thinking.length === 1 ? 'думает…' : 'думают…'}
              </span>
            )}
          </span>
        </>
      )}
    </div>
  )
}

function Composer({ channelId, placeholder, canAttach }: { channelId: string; placeholder: string; canAttach: boolean }) {
  const [value, setValue] = useState('')
  const files = useComposerFiles(canAttach)
  useDropTarget(files.addFiles, canAttach)
  const [sending, setSending] = useState(false)
  // отправка затянулась (связь зависла, досылаем после переподключения) — крутилка на кнопке
  const [slowSend, setSlowSend] = useState(false)
  useEffect(() => {
    if (!sending) return setSlowSend(false)
    const timer = window.setTimeout(() => setSlowSend(true), 800)
    return () => window.clearTimeout(timer)
  }, [sending])
  const [burst, setBurst] = useState(0)
  // подсказка команд: закрыли по Esc — не показываем, пока не сотрут «/»
  const [hintsClosed, setHintsClosed] = useState(false)
  const [sel, setSel] = useState(0)
  // где курсор — от него ищем «@…» для подсказки упоминаний
  const [caret, setCaret] = useState(0)
  // подсказку упоминаний закрыли по Esc — не показываем для этого же «@»
  const [mentionClosedAt, setMentionClosedAt] = useState(-1)
  const ref = useRef<HTMLTextAreaElement>(null)
  // куда поставить курсор после вставки упоминания
  const caretAfter = useRef<number | null>(null)

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = '0px'
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`
    if (caretAfter.current !== null) {
      el.setSelectionRange(caretAfter.current, caretAfter.current)
      caretAfter.current = null
    }
  }, [value])

  // команды ботов этого сервера (в личках ботов нет)
  const guild = useChat((s) => guildOfChannel(s.guilds, channelId))
  const people = useChat((s) => s.users)
  const botCommands = useMemo(() => botCommandsOf(guild, people), [guild, people])
  // выбрали команду бота в подсказке — запоминаем, какого именно (у двух ботов может быть одна и та же /команда)
  const [picked, setPicked] = useState<{ name: string; botId: string } | null>(null)

  // Пока набирают первое слово после «/», подсказываем команды: сначала встроенные, потом команды ботов
  const query = /^\/(\S*)$/.exec(value)?.[1]?.toLowerCase()
  const matches = useMemo<Hint[]>(() => {
    if (query === undefined || hintsClosed) return []
    return [
      ...COMMANDS.filter((c) => c.name.startsWith(query)).map((cmd): Hint => ({ kind: 'builtin', name: cmd.name, cmd })),
      ...botCommands.filter((r) => r.command.name.startsWith(query)).map((ref): Hint => ({ kind: 'bot', name: ref.command.name, ref })),
    ]
  }, [query, hintsClosed, botCommands])
  const active = Math.min(sel, Math.max(0, matches.length - 1))
  // «@» в начале слова перед курсором — подсказываем, кого упомянуть
  const mentionAt = /(^|[\s([{«"'„“])@([^\s@]{0,32})$/.exec(value.slice(0, caret))
  const mentionStart = mentionAt ? caret - mentionAt[2].length - 1 : -1
  // список зависит от участников, ролей и того, кто в сети — на них и подписываемся
  const guilds = useChat((s) => s.guilds)
  const presence = useChat((s) => s.presence)
  const mentionList = useMemo(
    () => (mentionAt && mentionStart !== mentionClosedAt && !matches.length ? suggest(useChat.getState(), channelId, mentionAt[2]) : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [mentionAt?.[2], mentionStart, mentionClosedAt, matches.length, channelId, guilds, people, presence],
  )
  const mentionActive = Math.min(sel, Math.max(0, mentionList.length - 1))

  const pickMention = (s: Suggestion) => {
    const head = value.slice(0, mentionStart) + s.label + ' '
    caretAfter.current = head.length
    setValue(head + value.slice(caret).replace(/^ /, ''))
    setCaret(head.length)
    setSel(0)
    ref.current?.focus()
  }

  // Анти-спам: пока идёт пауза, не отправляем — поле только вздрагивает
  const slowLeft = useSlowLeft()
  const nudge = useSlow((s) => s.nudge)
  const firstNudge = useRef(nudge)
  const [shake, setShake] = useState(false)
  useEffect(() => {
    if (nudge === firstNudge.current) return
    setShake(true)
    const timer = window.setTimeout(() => setShake(false), 420)
    return () => window.clearTimeout(timer)
  }, [nudge])

  const complete = (h: Hint) => {
    setValue(`/${h.name} `)
    setPicked(h.kind === 'bot' ? { name: h.name, botId: h.ref.botId } : null)
    setSel(0)
    ref.current?.focus()
  }

  /**
   * Это команда бота? Выбранная в подсказке — того самого бота; набранная руками — единственного бота с такой командой
   * (встроенная /roll сильнее бота, если бота не выбрали явно). 'ambiguous' — у нескольких ботов, а какого — не выбрали
   */
  const botTarget = (typed: string, explicit?: { name: string; botId: string } | null): { ref: BotCommandRef; text: string } | 'ambiguous' | null => {
    const parsed = parseCommand(typed)
    if (!parsed || !botCommands.length) return null
    const candidates = botCommands.filter((r) => r.command.name === parsed.name)
    if (!candidates.length) return null
    const choice = explicit ?? picked
    const chosen = choice && choice.name === parsed.name ? candidates.find((r) => r.botId === choice.botId) : undefined
    if (chosen) return { ref: chosen, text: parsed.text }
    if (COMMANDS.some((c) => c.name === parsed.name)) return null
    if (candidates.length > 1) return 'ambiguous'
    return { ref: candidates[0], text: parsed.text }
  }

  const replyId = useMsgUi((s) => s.replies[channelId])

  const send = async (explicit?: { name: string; botId: string } | null) => {
    const typed = value.trim()
    if ((!typed && !files.sendable) || sending) return
    if (slowLeft > 0) {
      nudgeSlow()
      return
    }
    // «/команда текст» для бота — не сообщение, а вызов команды (ответит сам бот)
    const target = botTarget(typed, explicit)
    if (target === 'ambiguous') {
      chat.toast({ title: 'Какой бот?', text: `${typed.split(/\s/)[0]} есть у нескольких ботов — выбери нужного в подсказке`, error: true })
      return
    }
    if (target) {
      if (files.items.length) {
        chat.toast({ title: 'Команда без файлов', text: 'Боту нельзя отправить файлы командой — убери вложения', error: true })
        return
      }
      setSending(true)
      const text = target.text ? toTokens(target.text, mentionables(useChat.getState(), channelId)) : ''
      const ok = await runBotCommand(channelId, target.ref.botId, target.ref.command.name, text)
      setSending(false)
      if (ok) {
        setValue((v) => (v.trim() === typed ? '' : v))
        setPicked(null)
        setBurst((n) => n + 1)
      }
      ref.current?.focus()
      return
    }
    // /play, /pause, /skip, /stop — музыка в голосе: не сообщение, а действие (lib/music.ts)
    const music = files.items.length ? null : musicCommand(typed)
    if (music) {
      setSending(true)
      const ok = await music
      setSending(false)
      if (ok) setValue((v) => (v.trim() === typed ? '' : v))
      ref.current?.focus()
      return
    }
    // «@логин» и «@Роль» → метки упоминаний (их проверит сервер)
    const content = typed ? toTokens(typed, mentionables(useChat.getState(), channelId)) : ''
    setSending(true)
    // файлы ещё грузятся — дожидаемся и отправляем вместе с текстом
    await files.waitAll()
    const done = files.done()
    if (!content && !done.length) {
      setSending(false)
      return
    }
    const ok = await sendMessage(channelId, content, replyId, done.map((f) => f.attachment!.id))
    setSending(false)
    if (ok) {
      // пока связь восстанавливалась и сообщение досылалось, могли набрать новое — его не стираем
      setValue((v) => (v.trim() === typed ? '' : v))
      files.clear(done.map((f) => f.key))
      setBurst((n) => n + 1)
      msgUi.cancelReply(channelId)
    }
    ref.current?.focus()
  }

  /** ↑ в пустом поле — изменить своё последнее сообщение (как в Discord) */
  const editLast = () => {
    const st = useChat.getState()
    const list = st.messages[channelId] ?? []
    for (let i = list.length - 1; i >= 0; i--) {
      if (messageRights(st, list[i]).canEdit) {
        msgUi.edit(list[i].id)
        return true
      }
    }
    return false
  }

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (mentionList.length > 0 && !e.nativeEvent.isComposing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const step = e.key === 'ArrowDown' ? 1 : -1
        setSel((mentionActive + step + mentionList.length) % mentionList.length)
        return
      }
      if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault()
        pickMention(mentionList[mentionActive])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setMentionClosedAt(mentionStart)
        return
      }
    }
    if (matches.length > 0 && !e.nativeEvent.isComposing) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const step = e.key === 'ArrowDown' ? 1 : -1
        setSel((active + step + matches.length) % matches.length)
        return
      }
      if (e.key === 'Tab' && !e.shiftKey) {
        e.preventDefault()
        complete(matches[active])
        return
      }
      // Enter на полной команде бота из подсказки — сразу вызвать именно этого бота
      const hint = matches[active]
      if (e.key === 'Enter' && !e.shiftKey && hint.kind === 'bot' && hint.name === query) {
        e.preventDefault()
        void send({ name: hint.name, botId: hint.ref.botId })
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        setHintsClosed(true)
        return
      }
      // Enter на недописанной команде («/fl») — дописывает её, на полной — отправляет
      if (e.key === 'Enter' && !e.shiftKey && matches[active].name !== query) {
        e.preventDefault()
        complete(matches[active])
        return
      }
    }
    if (e.nativeEvent.isComposing) return
    // Esc — передумали отвечать
    if (e.key === 'Escape' && replyId) {
      e.preventDefault()
      e.stopPropagation()
      msgUi.cancelReply(channelId)
      return
    }
    if (e.key === 'ArrowUp' && !value && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
      if (editLast()) e.preventDefault()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      void send()
    }
  }

  const ready = value.trim().length > 0 || files.sendable

  return (
    <div className="composer">
      {mentionList.length > 0 && <MentionHints items={mentionList} active={mentionActive} onHover={setSel} onPick={pickMention} />}
      {matches.length > 0 && <CommandHints items={matches} active={active} builtinTitle={botCommands.length ? 'Встроенные' : 'Команды'} onHover={setSel} onPick={complete} />}
      <SlowWarning left={slowLeft} />
      <ReplyBar channelId={channelId} />
      <AttachmentStrip files={files} />
      <div className={`composer__box glow${canAttach ? ' composer__box--attach' : ''}${shake ? ' is-shake' : ''}${slowLeft > 0 ? ' is-cooling' : ''}`}>
        {canAttach && <AttachButton onFiles={files.addFiles} />}
        <textarea
          ref={ref}
          rows={1}
          value={value}
          // на телефоне клавиатура не выскакивает сама при входе в чат — только по нажатию на поле
          autoFocus={!isMobile()}
          placeholder={placeholder}
          aria-autocomplete="list"
          aria-expanded={matches.length > 0 || mentionList.length > 0}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart ?? 0)}
          onChange={(e) => {
            const v = e.target.value
            setValue(v)
            setCaret(e.target.selectionStart ?? v.length)
            setSel(0)
            if (!v.startsWith('/')) setHintsClosed(false)
            // стёрли выбранную команду бота — выбор больше не действует
            if (picked && !new RegExp(`^/${picked.name}(\\s|$)`).test(v)) setPicked(null)
            if (v) sendTyping(channelId)
          }}
          onKeyDown={onKeyDown}
          onPaste={files.onPaste}
        />
        <button className={`composer__send${ready ? ' is-ready' : ''}`} onClick={() => void send()} aria-label="Отправить" disabled={!ready || sending}>
          {sending && (files.busy || slowSend) ? <LoaderCircle size={19} className="spin" /> : <ArrowUp size={19} strokeWidth={2.5} />}
          {burst > 0 && <span key={burst} className="composer__ring" />}
        </button>
      </div>
    </div>
  )
}

/** Подсказка над полем ввода после «/»: встроенные команды, потом команды ботов — каждого бота своей группой */
function CommandHints({ items, active, builtinTitle, onHover, onPick }: { items: Hint[]; active: number; builtinTitle: string; onHover: (i: number) => void; onPick: (h: Hint) => void }) {
  const users = useChat((s) => s.users)
  const presence = useChat((s) => s.presence)
  const listRef = useRef<HTMLDivElement>(null)
  // выбранная стрелками команда всегда на виду (с командами ботов список бывает длинным)
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>('.cmd-hint.is-active')?.scrollIntoView({ block: 'nearest' })
  }, [active, items.length])

  return (
    <div className="cmd-hints" role="listbox" aria-label="Команды" ref={listRef}>
      {items[0]?.kind === 'builtin' && <div className="cmd-hints__head">{builtinTitle}</div>}
      {items.map((h, i) => {
        const prev = items[i - 1]
        const botHead = h.kind === 'bot' && (prev?.kind !== 'bot' || prev.ref.botId !== h.ref.botId)
        const bot = h.kind === 'bot' ? users[h.ref.botId] : undefined
        const args = h.kind === 'bot' ? commandUsage(h.ref.command) : h.cmd.args
        return (
          <Fragment key={hintKey(h)}>
            {h.kind === 'bot' && botHead && (
              <div className="cmd-hints__head cmd-hints__head--bot">
                {bot && <Avatar user={bot} size={16} />}
                <span className="truncate">{h.ref.botName}</span>
                <BotTag size={11} />
              </div>
            )}
            <button
              type="button"
              role="option"
              aria-selected={i === active}
              className={`cmd-hint${h.kind === 'bot' ? ' cmd-hint--bot' : ''}${i === active ? ' is-active' : ''}`}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHover(i)}
              onClick={() => onPick(h)}
            >
              <span className="cmd-hint__name">
                /{h.name}
                {args && <span className="cmd-hint__args"> {args}</span>}
              </span>
              {h.kind === 'bot' ? (
                <>
                  <span className="cmd-hint__desc truncate">{h.ref.command.description}</span>
                  <span className="cmd-hint__bot truncate">
                    {h.ref.command.description && <span aria-hidden="true">· </span>}
                    {h.ref.botName}
                    {(presence[h.ref.botId] ?? 'offline') === 'offline' && <span className="cmd-hint__off"> · не в сети</span>}
                  </span>
                </>
              ) : (
                <span className="cmd-hint__desc truncate">{h.cmd.hint}</span>
              )}
            </button>
          </Fragment>
        )
      })}
      <div className="cmd-hints__keys">
        <kbd>↑</kbd>
        <kbd>↓</kbd> выбрать · <kbd>Tab</kbd> дописать · <kbd>Esc</kbd> закрыть
      </div>
    </div>
  )
}

function MessageSkeleton() {
  return (
    <div className="skeleton">
      {[0.5, 0.75, 0.35, 0.6].map((w, i) => (
        <div className={`skeleton__row${i % 2 ? ' skeleton__row--mine' : ''}`} key={i} style={{ animationDelay: `${i * 120}ms` }}>
          <span style={{ width: `${w * 100}%` }} />
        </div>
      ))}
    </div>
  )
}
