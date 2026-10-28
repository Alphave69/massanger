import { useState, type CSSProperties } from 'react'
import { Bot, Check, MessageCircle, UserMinus, UserPlus, X } from 'lucide-react'
import { acceptFriend, openDmWith, removeFriend, sendFriendRequest } from '../lib/actions'
import { DAYS, daysSince } from '../lib/badges'
import { formatSince, plural } from '../lib/format'
import { useBotInfo } from '../lib/bots'
import { accentRgb } from '../lib/profileMedia'
import { STATUS_LABEL } from '../lib/status'
import { chat, presenceOf, useChat } from '../lib/store'
import { ui } from '../lib/ui'
import { Avatar } from './Avatar'
import { BadgeRow } from './badges/BadgeRow'
import { StatusIcon } from './StatusIcon'
import { UserTags } from './UserTags'

interface Props {
  userId: string
  /** Уже в личке с этим человеком — кнопка «Написать» не нужна */
  inDm?: boolean
}

/** Профиль: используется и во всплывающей карточке, и в правой колонке лички */
export function ProfileView({ userId, inDm }: Props) {
  const user = useChat((s) => s.users[userId])
  const status = useChat((s) => presenceOf(s, userId))
  const meId = useChat((s) => s.me!.id)
  const relation = useChat((s) => s.friends.find((f) => f.userId === userId)?.state)
  const mutual = useChat((s) => s.guilds.filter((g) => g.members.some((m) => m.id === userId)).map((g) => g.name).join(', '))
  // у бота — описание и автор (чужого непубличного сервер не покажет — тогда без них)
  const botInfo = useBotInfo(user?.bot ? userId : null)
  if (!user) return null

  const isMe = userId === meId
  const days = daysSince(user.createdAt)

  const add = async () => {
    const res = await sendFriendRequest(user.username)
    chat.toast('error' in res ? { title: 'Не получилось', text: res.error } : { title: user.displayName, text: res.accepted ? 'Теперь вы друзья ✦' : 'Заявка отправлена ✦' })
  }

  return (
    <div className={`profile${user.accent ? ' profile--accent' : ''}`} style={accentStyle(user.accent)}>
      <ProfileBanner banner={user.banner} />
      {user.number > 0 && <UserNumber n={user.number} />}
      <div className="profile__avatar">
        <Avatar user={user} size={84} status={status} ring />
      </div>

      <div className="profile__body">
        <h3 className="profile__name">
          <span>{user.displayName}</span>
          <UserTags user={user} size={18} />
        </h3>
        <div className="profile__tag">@{user.username}</div>
        <BadgeRow user={user} max={10} />

        <div className="profile__status">
          <StatusIcon status={status} size={12} />
          {STATUS_LABEL[status]}
        </div>
        {user.customStatus && <div className="profile__custom">«{user.customStatus}»</div>}

        <dl className="profile__facts">
          {user.bio && (
            <div>
              <dt>О себе</dt>
              <dd className="profile__bio">{user.bio}</dd>
            </div>
          )}
          {botInfo?.bot.description && (
            <div>
              <dt>О боте</dt>
              <dd className="profile__bio">{botInfo.bot.description}</dd>
            </div>
          )}
          {botInfo?.owner && (
            <div>
              <dt>Автор</dt>
              <dd>
                <button className="link" onClick={(e) => ui.showProfile(botInfo.owner!.id, e.currentTarget)}>
                  {botInfo.owner.displayName}
                </button>{' '}
                <span className="profile__days">@{botInfo.owner.username}</span>
              </dd>
            </div>
          )}
          <div>
            <dt>В Nuntius с</dt>
            <dd>
              {formatSince(user.createdAt)} <span className="profile__days">· {days === 0 ? 'сегодня' : plural(days, DAYS)}</span>
            </dd>
          </div>
          {!isMe && mutual && (
            <div>
              <dt>Общие серверы</dt>
              <dd>{mutual}</dd>
            </div>
          )}
        </dl>

        {user.bot ? (
          // боту нельзя написать в личку и нельзя добавить его в друзья — зовут его командами на сервере
          <div className="profile__note profile__note--bot">
            <Bot size={15} /> Это бот. Ему не пишут в личку и не зовут в друзья — набери «/» в канале, где он есть, и увидишь его команды.
          </div>
        ) : isMe ? (
          <div className="profile__note">
            Это ты ✦ Статус — по клику на своё имя внизу слева,{' '}
            <button className="link" onClick={() => ui.openSettings('profile')}>
              профиль — в настройках
            </button>
            .
          </div>
        ) : (
          <div className="profile__actions">
            {!inDm && (
              <button className="btn btn--primary" onClick={() => void openDmWith(userId)}>
                <MessageCircle size={16} /> Написать
              </button>
            )}
            {relation === 'friends' && (
              <button className="btn btn--ghost" onClick={() => void removeFriend(userId)}>
                <UserMinus size={16} /> Удалить из друзей
              </button>
            )}
            {relation === 'incoming' && (
              <>
                <button className="btn btn--outline" onClick={() => void acceptFriend(userId)}>
                  <Check size={16} /> Принять заявку
                </button>
                <button className="btn btn--ghost" onClick={() => void removeFriend(userId)}>
                  <X size={16} /> Отклонить
                </button>
              </>
            )}
            {relation === 'outgoing' && (
              <button className="btn btn--ghost" onClick={() => void removeFriend(userId)}>
                <X size={16} /> Отменить заявку
              </button>
            )}
            {!relation && (
              <button className="btn btn--outline" onClick={() => void add()}>
                <UserPlus size={16} /> Добавить в друзья
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

/** «№ 7» в углу баннера — какой по счёту человек в Nuntius */
export function UserNumber({ n }: { n: number }) {
  return (
    <span className={`profile__number${n === 1 ? ' is-first' : n <= 10 ? ' is-early' : ''}`} aria-label={`Пользователь номер ${n}`}>
      <span className="profile__number-sign">№</span>
      {n}
    </span>
  )
}

/** Цвет профиля — CSS-переменная для лёгкого оттенка (полоска сверху, свечение у аватарки, градиент баннера) */
export function accentStyle(accent: string | null | undefined): CSSProperties | undefined {
  const rgb = accentRgb(accent)
  return rgb ? ({ '--pf-accent-rgb': rgb } as CSSProperties) : undefined
}

/** Баннер профиля: своя картинка, иначе — узор (с цветом профиля — в его оттенке) */
export function ProfileBanner({ banner }: { banner?: string | null }) {
  // картинка не загрузилась — показываем обычный узор
  const [broken, setBroken] = useState<string | null>(null)
  const src = banner && banner !== broken ? banner : null
  return (
    <div className={`profile__banner${src ? ' profile__banner--img' : ''}`}>
      {src && <img src={src} alt="" decoding="async" draggable={false} onError={() => setBroken(src)} />}
    </div>
  )
}
