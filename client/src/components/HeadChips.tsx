import type { Guild } from '../lib/api'
import { isOnline } from '../lib/status'
import { useChat } from '../lib/store'
import { useVoice } from '../lib/voice'

/** Чип в шапке: сколько участников сервера сейчас в сети и сколько всего */
export function MembersChip({ guild }: { guild: Guild }) {
  const presence = useChat((s) => s.presence)
  const meId = useChat((s) => s.me?.id)
  const online = guild.members.filter((m) => m.id === meId || isOnline(presence[m.id])).length
  return (
    <span className="chip" data-tip="В сети · всего">
      <i className="chip__dot" />
      в сети <b>{online}</b>
      <span className="chip__muted">/ {guild.members.length}</span>
    </span>
  )
}

/** Чип в шапке голосового канала: пинг до сервера, пока мы в этом голосе */
export function PingChip({ roomId }: { roomId: string }) {
  const here = useVoice((s) => s.roomId === roomId)
  const ping = useVoice((s) => s.ping)
  const status = useVoice((s) => s.status)
  if (!here) return null
  const quality = ping === null ? 'wait' : ping < 120 ? 'good' : ping < 300 ? 'ok' : 'bad'
  return (
    <span className={`chip chip--ping chip--${quality}`} data-tip={status === 'connected' ? 'Задержка до сервера' : 'Подключаемся…'}>
      <i className={`chip__dot${quality === 'good' ? '' : ' chip__dot--off'}`} />
      пинг <b>{ping === null ? '…' : `${ping} мс`}</b>
    </span>
  )
}
