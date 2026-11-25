import { create } from 'zustand'
import type { Socket } from 'socket.io-client'
import { useSettings } from './settings'
import { chat } from './store'
import { useVoice, voiceOutput } from './voice'

/**
 * Музыка в голосе. Сервер раздаёт поток комнаты (server/src/music.ts), а мы играем его в общий звук звонка:
 * «выключить звук», общая громкость и выбор колонок действуют и на музыку. Своя громкость музыки — у каждого своя.
 */

export interface MusicTrack {
  id: string
  title: string
  url: string | null
  /** Кто добавил */
  by: string
  /** Секунды; null — неизвестно */
  duration: number | null
}

interface NowPlaying extends MusicTrack {
  /** Ключ потока этой дорожки; на паузе потока нет */
  key: string | null
  /** Сколько секунд песни уже сыграло на момент сообщения */
  position: number
  paused: boolean
}

interface MusicState {
  roomId: string
  now: NowPlaying | null
  queue: MusicTrack[]
}

interface MusicStore {
  now: NowPlaying | null
  queue: MusicTrack[]
  /** Когда дорожка началась — по нашим часам (для полоски времени) */
  since: number
  /** Открыто ли окно «Музыка» */
  open: boolean
}

export const useMusic = create<MusicStore>(() => ({ now: null, queue: [], since: 0, open: false }))

let socket: Socket | null = null
let el: HTMLAudioElement | null = null
let gain: GainNode | null = null
let boundTo: AudioContext | null = null
let retries = 0

const streamUrl = (key: string) => `/api/music/stream/${key}`

function applyVolume() {
  if (gain) gain.gain.value = useSettings.getState().musicVolume / 100
}

/** Поток оборвался, а песня ещё идёт (моргнула сеть, сервер отключил за отставание) — подключаемся заново, уже «вживую» */
function reconnect() {
  const key = useMusic.getState().now?.key
  if (!key || retries >= 5) return
  retries++
  window.setTimeout(() => {
    if (useMusic.getState().now?.key !== key || !el) return
    el.src = streamUrl(key)
    void el.play().catch(() => {})
  }, 1500)
}

/** Переключиться на поток дорожки; null — тишина */
function tune(key: string | null) {
  retries = 0
  if (!key) {
    if (!el) return
    el.pause()
    el.removeAttribute('src')
    el.load()
    return
  }
  const out = voiceOutput()
  if (!out) return
  if (!el || boundTo !== out.ctx) {
    el = new Audio()
    gain = out.ctx.createGain()
    out.ctx.createMediaElementSource(el).connect(gain).connect(out.master)
    boundTo = out.ctx
    el.addEventListener('error', reconnect)
    el.addEventListener('ended', reconnect)
    el.addEventListener('playing', () => (retries = 0))
    applyVolume()
  }
  el.src = streamUrl(key)
  void el.play().catch(() => {})
}

export function attachMusic(s: Socket) {
  socket = s
  s.on('music:state', (st: MusicState) => {
    if (st.roomId !== useVoice.getState().roomId) return
    const before = useMusic.getState().now?.key
    useMusic.setState({ now: st.now, queue: st.queue, since: Date.now() - (st.now?.position ?? 0) * 1000 })
    if (st.now?.key !== before) tune(st.now?.key ?? null)
  })
  s.on('music:error', ({ text }: { text: string }) => chat.toast({ title: 'Музыка', text, error: true }))
}

// Вышли из голоса или перешли в другой канал — музыка прежней комнаты замолкает (в новой сервер расскажет, что играет)
useVoice.subscribe((s, prev) => {
  if (s.roomId === prev.roomId) return
  tune(null)
  useMusic.setState({ now: null, queue: [], ...(s.roomId ? null : { open: false }) })
})

useSettings.subscribe((s, prev) => s.musicVolume !== prev.musicVolume && applyVolume())

interface Answer {
  ok?: boolean
  error?: string
  title?: string
  queued?: boolean
}

function send(event: string, payload?: unknown): Promise<Answer> {
  return new Promise((resolve) => {
    if (!socket?.connected) return resolve({ error: 'Нет связи с сервером' })
    // поиск песни на сервере идёт несколько секунд, а перед ним может быть очередь из чужих поисков
    socket.timeout(90_000).emit(event, payload ?? null, (err: Error | null, res: Answer) => resolve(err ? { error: 'Сервер не ответил' } : (res ?? {})))
  })
}

async function act(event: string, payload?: unknown): Promise<Answer | null> {
  const res = await send(event, payload)
  if (!res.error) return res
  chat.toast({ title: 'Музыка', text: res.error, error: true })
  return null
}

/** Включить (или поставить в очередь) ссылку или песню по названию. true — получилось */
export async function playMusic(query: string): Promise<boolean> {
  const res = await act('music:play', { query })
  if (res?.title) chat.toast({ title: res.queued ? 'Добавлено в очередь' : 'Включаю', text: res.title })
  return res !== null
}

export const skipMusic = async () => (await act('music:skip')) !== null
/** Пауза или продолжение — одной кнопкой */
export const pauseMusic = async () => (await act('music:pause')) !== null
export const stopMusic = async () => (await act('music:stop')) !== null

/** «/play ссылка или название», «/pause», «/skip», «/stop» из поля сообщения. null — это не команда музыки */
export function musicCommand(text: string): Promise<boolean> | null {
  const m = /^\/(play|pause|skip|stop)(?:\s+([\s\S]+))?$/i.exec(text.trim())
  if (!m) return null
  const name = m[1].toLowerCase()
  if (name === 'skip') return skipMusic()
  if (name === 'pause') return pauseMusic()
  if (name === 'stop') return stopMusic()
  if (m[2]) return playMusic(m[2].trim())
  chat.toast({ title: 'Музыка', text: 'Так: /play ссылка или название песни', error: true })
  return Promise.resolve(false)
}
