import { MonitorUp, Music, PhoneOff, Video } from 'lucide-react'
import { useMusic } from '../../lib/music'
import { canShareScreen } from '../../lib/platform'
import { describeRoom, openRoom } from '../../lib/rooms'
import { screenSheet } from '../../lib/screenSheet'
import { useChat } from '../../lib/store'
import { leaveVoice, toggleCamera, toggleScreen, useVoice } from '../../lib/voice'

/** Показ экрана: телефоны (iPhone, Android) так не умеют — там кнопку не показываем */
const canShare = canShareScreen()

/** Плашка «Голос подключён» над своей панелью — видна, где бы ты ни был в приложении */
export function VoicePanel() {
  const roomId = useVoice((s) => s.roomId)
  const status = useVoice((s) => s.status)
  const ping = useVoice((s) => s.ping)
  // через сервер идёт связь хотя бы с одним — пусть будет видно в подсказке к пингу
  const relay = useVoice((s) => {
    const paths = Object.values(s.links).map((l) => l.path)
    return paths.includes('relay-tcp') ? 'через сервер (TCP)' : paths.includes('relay-udp') ? 'через сервер' : paths.includes('direct') ? 'напрямую' : null
  })
  const camera = useVoice((s) => Boolean(s.localCamera))
  const screen = useVoice((s) => Boolean(s.localScreen))
  const music = useMusic((s) => s.now?.title)
  // подписка на чат нужна, чтобы название обновлялось при переименовании
  useChat((s) => s.guilds)
  useChat((s) => s.dms)
  if (!roomId) return null
  const where = describeRoom(roomId)
  const quality = ping === null ? 'unknown' : ping < 120 ? 'good' : ping < 300 ? 'ok' : 'bad'
  // немного юмора на крайних значениях
  const pingTip =
    (ping === null ? 'Пинг измеряется…' : ping <= 5 ? `Пинг ${ping} мс · ⚡ скорость света` : ping >= 400 ? `Пинг ${ping} мс · 🐢 черепашья почта` : `Пинг ${ping} мс`) +
    (relay ? ` · ${relay}` : '')

  return (
    <div className={`voice-panel voice-panel--${status}`}>
      <div className="voice-panel__top">
        <span className={`signal signal--${quality}`} data-tip={pingTip}>
          <i />
          <i />
          <i />
        </span>
        <div className="voice-panel__text">
          <b>{status === 'connected' ? 'Голос подключён' : 'Подключаемся…'}</b>
          <button className="voice-panel__where truncate" onClick={() => openRoom(roomId)}>
            {where ? `${where.title} · ${where.subtitle}` : 'Звонок'}
          </button>
        </div>
        <button className="icon-btn voice-panel__leave" onClick={() => leaveVoice()} data-tip="Отключиться" aria-label="Отключиться">
          <PhoneOff size={18} />
        </button>
      </div>
      <div className={`voice-panel__actions${canShare ? '' : ' voice-panel__actions--one'}`}>
        <button className={`voice-panel__btn${camera ? ' is-on' : ''}`} onClick={() => void toggleCamera()}>
          <Video size={16} /> Камера
        </button>
        {canShare && (
          <button className={`voice-panel__btn${screen ? ' is-on' : ''}`} data-sshare-trigger onClick={(e) => (screen ? void toggleScreen() : screenSheet.toggleAt(e.currentTarget))}>
            <MonitorUp size={16} /> Экран
          </button>
        )}
      </div>
      {/* что играет — видно и из текстового канала; щелчок открывает окно «Музыка» */}
      {music && (
        <button className="voice-panel__music truncate" onClick={() => useMusic.setState({ open: true })} data-tip="Музыка">
          <Music size={13} /> {music}
        </button>
      )}
    </div>
  )
}
