import { memo, type MouseEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { CornerDownRight, CornerUpRight, EyeOff } from 'lucide-react'
import type { Message, MessageFlavor } from '../../lib/api'
import { nameColor } from '../../lib/color'
import { isWishTime } from '../../lib/eggs'
import { formatStamp, formatTime } from '../../lib/format'
import { useLongPress } from '../../lib/mobile'
import { messageRights, msgUi, useMsgUi } from '../../lib/msgActions'
import { useChat } from '../../lib/store'
import { useSettings } from '../../lib/settings'
import { mentionsMe } from '../../lib/mentions'
import { bots, type EphemeralMessage } from '../../lib/bots'
import { ui } from '../../lib/ui'
import { MessageActions } from '../guild/MessageActions'
import { MentionText } from './MentionText'
import { MessageEditor } from './MessageEditor'
import { isBareMedia, MessageMedia } from './MessageMedia'
import { Reactions } from './Reactions'
import { ReplyQuote } from './ReplyQuote'

/** Подписи у результатов команд */
const CMD_LABEL: Record<Exclude<MessageFlavor, 'me'>, string> = { roll: '/roll', flip: '/flip', ball: '/8ball' }

/**
 * Правый клик по сообщению — своё меню вместо браузерного.
 * В поле правки и с зажатым Shift остаётся обычное (вставить, проверка орфографии…).
 */
function onContextMenu(e: MouseEvent<HTMLElement>, message: Message) {
  if (e.shiftKey || (e.target instanceof Element && e.target.closest('textarea, input'))) return
  e.preventDefault()
  // выделили кусок текста в этом сообщении — предложим скопировать именно его
  const sel = window.getSelection()
  const picked = sel && !sel.isCollapsed && sel.anchorNode && e.currentTarget.contains(sel.anchorNode) ? sel.toString() : ''
  // одни пробелы — не выделение; а копируем ровно выделенное, как Ctrl+C
  const selection = picked.trim() ? picked : ''
  msgUi.openMenu(message, { kind: 'point', x: e.clientX, y: e.clientY }, 'menu', 'context', selection, linkAt(e.target))
}

/** Ссылка в тексте сообщения под курсором или пальцем */
const linkAt = (el: EventTarget | Element | null) => (el instanceof Element ? (el.closest('a.msg-link')?.getAttribute('href') ?? '') : '')

/**
 * Долгое нажатие пальцем — то же меню (iPhone не присылает contextmenu).
 * Android присылает и contextmenu — второй раз меню не открываем.
 */
function useTouchMenu(message: Message) {
  const press = useLongPress((x, y) => {
    // клавиатуру убираем — меню выезжает снизу на её место
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    window.getSelection()?.removeAllRanges()
    msgUi.openMenu(message, { kind: 'point', x, y }, 'menu', 'context', '', linkAt(document.elementFromPoint(x, y)))
  })
  const onMenu = (e: MouseEvent<HTMLElement>) => {
    press.cancel()
    if (press.justFired()) return e.preventDefault()
    onContextMenu(e, message)
  }
  return { ...press.handlers, onContextMenu: onMenu }
}

/** Подсветка и «активность» строки сообщения: прыгнули к нему по ответу / открыто его меню */
function useRowState(messageId: string) {
  return useMsgUi(
    useShallow((s) => ({
      flash: s.flash === messageId,
      active: s.menu?.messageId === messageId,
      editing: s.editing === messageId,
    })),
  )
}

interface ItemProps {
  message: Message
  /** Пришло только что — с анимацией */
  fresh: boolean
  /** Имя и цвет автора (для «/me») */
  name: string
  color: string | null
}

/** Строка перерисовывается, только когда поменялись её данные (memo) — и ещё при смене формата времени */
const useClockFormat = () => useSettings((s) => `${s.clock24}${s.clockSeconds}`)

/** Сообщение человека: цитата ответа, пузырь, реакции */
export const MessageItem = memo(function MessageItem({ message: m, fresh, name, color }: ItemProps) {
  const { flash, active, editing } = useRowState(m.id)
  useClockFormat()
  const canReact = useChat((s) => messageRights(s, m).canReact)
  // меня упомянули — полоска слева и мягкий фон (пересланное не в счёт: это чужой разговор)
  const pinged = useChat((s) => !m.forwarded && mentionsMe(s, m))
  const touch = useTouchMenu(m)
  return (
    <div
      className={`msg${flash ? ' is-flash' : ''}${active ? ' is-active' : ''}${editing ? ' is-editing' : ''}${pinged ? ' is-mention' : ''}`}
      data-mid={m.id}
      {...touch}
    >
      {m.replyTo && <ReplyQuote reply={m.replyTo} channelId={m.channelId} />}
      {m.interaction && <InteractionHead interaction={m.interaction} />}
      {editing ? (
        <div className="bubble bubble--editing">
          {/* правится только подпись — файлы остаются как были */}
          {!m.forwarded && m.attachments?.length ? (
            <div className="msg-editor__media">
              <MessageMedia attachments={m.attachments} />
            </div>
          ) : null}
          <MessageEditor message={m} />
        </div>
      ) : (
        <Bubble message={m} fresh={fresh} name={name} color={color} />
      )}
      <Reactions message={m} canReact={canReact} />
    </div>
  )
})

/** Над ответом бота на команду: «↳ Алиса использовал /roll» */
function InteractionHead({ interaction }: { interaction: NonNullable<Message['interaction']> }) {
  const name = useChat((s) => s.users[interaction.userId]?.displayName ?? 'Кто-то')
  return (
    <div className="ia-head">
      <CornerDownRight size={13} strokeWidth={2.4} className="ia-head__arrow" />
      <button type="button" className="ia-head__who truncate" onClick={(e) => ui.showProfile(interaction.userId, e.currentTarget)}>
        {name}
      </button>
      <span className="ia-head__verb">использовал</span>
      <span className="ia-head__cmd">/{interaction.command}</span>
    </div>
  )
}

/** Скрытый ответ бота: видно только мне, в истории его нет — после перезагрузки пропадёт */
export const EphemeralItem = memo(function EphemeralItem({ message: m, fresh }: { message: EphemeralMessage; fresh: boolean }) {
  useClockFormat()
  return (
    <div className="msg msg--ephemeral" data-mid={m.id}>
      {m.interaction && <InteractionHead interaction={m.interaction} />}
      <div className={`bubble bubble--ephemeral${fresh ? ' bubble--fresh' : ''}`}>
        <span className="bubble__text">
          <MentionText message={m} />
        </span>
        <time className="bubble__time" title={formatStamp(m.createdAt)}>
          {formatTime(m.createdAt)}
        </time>
      </div>
      <div className="ephemeral-note">
        <EyeOff size={12} />
        <span>Видно только тебе</span>
        <span className="ephemeral-note__dot">·</span>
        <button type="button" className="ephemeral-note__hide" onClick={() => bots.dismissEphemeral(m.channelId, m.id)}>
          Скрыть
        </button>
      </div>
    </div>
  )
})

/** Служебное сообщение («теперь вы друзья») — по центру, тоже с реакциями */
export const SystemItem = memo(function SystemItem({ message: m, fresh }: { message: Message; fresh: boolean }) {
  const { flash, active } = useRowState(m.id)
  useClockFormat()
  const canReact = useChat((s) => messageRights(s, m).canReact)
  const touch = useTouchMenu(m)
  return (
    <div className={`msg msg--sys${flash ? ' is-flash' : ''}${active ? ' is-active' : ''}`} data-mid={m.id} {...touch}>
      <div className={`sysmsg${fresh ? ' sysmsg--fresh' : ''}`}>
        <span className="sysmsg__text">{m.content}</span>
        <time>{formatTime(m.createdAt)}</time>
        {isWishTime(m.createdAt) && <Wish />}
        <MessageActions message={m} />
      </div>
      <Reactions message={m} canReact={canReact} />
    </div>
  )
})

/** Звёздочка у времени 11:11 и 22:22 */
export function Wish() {
  return (
    <span className="wish" data-tip="Загадай желание" aria-label="Загадай желание">
      ✦
    </span>
  )
}

/** Пузырь: обычное сообщение, «/me» (курсивом от третьего лица), результат команды или пересланное */
function Bubble({ message: m, fresh, name, color }: ItemProps) {
  const flavor = m.flavor
  const kind = m.forwarded ? ' bubble--fwd' : flavor === 'me' ? ' bubble--me' : flavor ? ' bubble--cmd' : ''
  // с файлами: сверху вложения, под ними подпись и время; только фото/видео — без пузыря, время поверх
  const media = !m.forwarded && m.attachments?.length ? (isBareMedia(m) ? ' bubble--media bubble--bare' : ' bubble--media') : ''
  const time = (
    <time className="bubble__time" title={formatStamp(m.createdAt)}>
      {formatTime(m.createdAt)}
    </time>
  )
  return (
    <div className={`bubble${kind}${media}${fresh ? ' bubble--fresh' : ''}`}>
      {m.forwarded ? (
        <>
          <ForwardedBody message={m} />
          {time}
        </>
      ) : media ? (
        <>
          <MessageMedia attachments={m.attachments!} />
          <div className="bubble__caption">
            {(m.content || m.editedAt) && <Body message={m} name={name} color={color} />}
            {time}
          </div>
        </>
      ) : (
        <>
          <Body message={m} name={name} color={color} />
          {time}
        </>
      )}
      {isWishTime(m.createdAt) && <Wish />}
      <MessageActions message={m} />
    </div>
  )
}

/** Текст сообщения с учётом команды / «/me» и пометкой «изменено» */
function Body({ message: m, name, color }: { message: Message; name: string; color: string | null }) {
  const flavor = m.flavor
  return (
    <>
      {flavor && flavor !== 'me' && <span className="bubble__cmd">{CMD_LABEL[flavor] ?? '/'}</span>}
      <span className="bubble__text">
        {flavor === 'me' && (
          <>
            <b style={nameColor(color)}>{name}</b>{' '}
          </>
        )}
        <MentionText message={m} />
        {m.editedAt && (
          <span className="bubble__edited" data-tip={`Изменено: ${formatStamp(m.editedAt).toLowerCase()}`}>
            (изменено)
          </span>
        )}
      </span>
    </>
  )
}

/** Пересланное: «↪ Переслано · Алиса», текст оригинала цитатой и откуда он */
function ForwardedBody({ message: m }: { message: Message }) {
  const fwd = m.forwarded!
  const author = useChat((s) => s.users[fwd.authorId])
  const name = author?.displayName ?? 'Неизвестный'
  return (
    <div className="fwd">
      <div className="fwd__head">
        <CornerUpRight size={13} strokeWidth={2.4} />
        <span>Переслано</span>
        <span className="fwd__dot">·</span>
        <b className="truncate">{name}</b>
      </div>
      <div className={`fwd__quote${m.flavor === 'me' ? ' fwd__quote--me' : ''}`}>
        {m.attachments?.length ? <MessageMedia attachments={m.attachments} /> : null}
        {(m.content || !m.attachments?.length) && <Body message={m} name={name} color={null} />}
      </div>
      <div className="fwd__from" title={`Написано ${formatStamp(fwd.createdAt).toLowerCase()}`}>
        {fwd.from} · {formatStamp(fwd.createdAt)}
      </div>
    </div>
  )
}
