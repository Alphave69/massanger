import { useEffect, useState, type FormEvent } from 'react'
import { SkipForward, Square } from 'lucide-react'
import { playMusic, skipMusic, stopMusic, useMusic, type MusicTrack } from '../../lib/music'
import { setSetting, useSettings } from '../../lib/settings'
import { useChat } from '../../lib/store'
import { useVoice } from '../../lib/voice'
import { Modal } from '../Modal'
import { Slider } from '../settings/controls'

const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`

const close = () => useMusic.setState({ open: false })

/** Окно «Музыка»: включить ссылку или песню по названию, что играет, очередь и своя громкость */
export function MusicModal() {
  const open = useMusic((s) => s.open)
  const inVoice = useVoice((s) => Boolean(s.roomId))
  return open && inVoice ? <MusicWindow /> : null
}

function MusicWindow() {
  const now = useMusic((s) => s.now)
  const queue = useMusic((s) => s.queue)
  const volume = useSettings((s) => s.musicVolume)
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const query = value.trim()
    if (!query || busy) return
    setBusy(true)
    const ok = await playMusic(query)
    setBusy(false)
    if (ok) setValue('')
  }

  return (
    <Modal title="Музыка" subtitle="Играет для всех, кто сидит в этом голосовом канале. В чате то же самое: /play, /skip, /stop" onClose={close}>
      <form onSubmit={submit} className="music__add">
        <input
          className="input"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Ссылка или название песни"
          aria-label="Ссылка или название песни"
          maxLength={500}
          autoFocus
          spellCheck={false}
        />
        <button type="submit" className="btn btn--primary" disabled={!value.trim() || busy}>
          {busy ? 'Ищу…' : now ? 'В очередь' : 'Включить'}
        </button>
      </form>
      <p className="music__hint">Название песни или ссылка: Яндекс Музыка, YouTube, прямая ссылка на файл, аудио из Nuntius</p>

      {now && (
        <div className="music__now">
          <span className="label">Сейчас играет</span>
          <TrackLine track={now} />
          <Progress duration={now.duration} />
          <div className="music__buttons">
            <button type="button" className="btn btn--ghost" onClick={() => void skipMusic()}>
              <SkipForward size={16} /> Пропустить
            </button>
            <button type="button" className="btn btn--ghost" onClick={() => void stopMusic()}>
              <Square size={15} /> Выключить
            </button>
          </div>
        </div>
      )}

      {queue.length > 0 && (
        <div className="music__queue">
          <span className="label">Дальше · {queue.length}</span>
          <ol>
            {queue.map((t) => (
              <li key={t.id}>
                <TrackLine track={t} />
              </li>
            ))}
          </ol>
        </div>
      )}

      <Slider label="Громкость музыки (только у тебя)" value={volume} min={0} max={100} step={5} format={(v) => `${v}%`} onChange={(v) => setSetting('musicVolume', v)} />
    </Modal>
  )
}

function TrackLine({ track }: { track: MusicTrack }) {
  const by = useChat((s) => s.users[track.by]?.displayName)
  return (
    <div className="music__track">
      {track.url ? (
        <a className="music__title truncate" href={track.url} target="_blank" rel="noreferrer">
          {track.title}
        </a>
      ) : (
        <span className="music__title truncate">{track.title}</span>
      )}
      <span className="music__by truncate">
        {by ? `добавил(а) ${by}` : ''}
        {track.duration ? `${by ? ' · ' : ''}${clock(track.duration)}` : ''}
      </span>
    </div>
  )
}

/** Сколько уже играет (и полоска, если длина известна) */
function Progress({ duration }: { duration: number | null }) {
  const since = useMusic((s) => s.since)
  const [, tick] = useState(0)
  useEffect(() => {
    const timer = window.setInterval(() => tick((n) => n + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const played = Math.max(0, (Date.now() - since) / 1000)
  const shown = duration ? Math.min(played, duration) : played
  return (
    <div className="music__progress">
      {duration && <progress value={shown} max={duration} />}
      <span>{duration ? `${clock(shown)} / ${clock(duration)}` : clock(shown)}</span>
    </div>
  )
}
