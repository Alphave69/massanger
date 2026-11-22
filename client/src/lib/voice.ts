import { create } from 'zustand'
import type { Socket } from 'socket.io-client'
import { setSetting, useSettings, type Settings } from './settings'
import { chat, useChat } from './store'
import { desktopNotify, pauseGlow, tone, toneLoop } from './fx'
import { ui } from './ui'
import { can, guildOfChannel } from './perms'
import { isDesktopApp } from './platform'
import { askMedia, mediaDenied, showMediaHelp } from './mediaHelp'
import { audioContext48k, createDenoise } from './noise'

/**
 * Голосовой движок.
 *
 * Звук идёт напрямую между участниками (WebRTC, «каждый с каждым»), сервер только пересылает
 * служебные сообщения. Чтобы два человека не «столкнулись», договариваясь об одном соединении,
 * используем схему perfect negotiation из спецификации WebRTC: один из пары «вежливый» и уступает.
 *
 * Микрофон: mic → [RNNoise, если выбрано «усиленное» шумоподавление] → громкость → «ворота»
 * (AudioWorklet: порог голоса / нажми-и-говори / mute) → в звонок.
 * Ворота работают в аудиопотоке, поэтому не тормозят в свёрнутой вкладке (таймеры там замедляются).
 */

import type { VoiceMember } from './api'
import type { RnnoiseWorkletNode } from '@sapphi-red/web-noise-suppressor'
export type { VoiceMember }

interface VoiceState {
  /** Кто сидит в каких комнатах (то, что нам видно) */
  rooms: Record<string, VoiceMember[]>
  /** Комната, где сидим мы */
  roomId: string | null
  status: 'idle' | 'connecting' | 'connected'
  /** Кто сейчас говорит (только в нашей комнате, включая нас) */
  speaking: Record<string, boolean>
  /** Состояние соединения с каждым собеседником */
  peerStates: Record<string, RTCPeerConnectionState>
  /** Видео собеседников: id потока → поток */
  remoteStreams: Record<string, MediaStream>
  localCamera: MediaStream | null
  localScreen: MediaStream | null
  /** Лёгкая копия своей демонстрации (до 360p, 5 к/с) — для своей плитки, чтобы не рисовать полный захват */
  localPreview: MediaStream | null
  /** Входящие звонки */
  incoming: { roomId: string; from: string }[]
  /** Звоним и ждём ответа (в личке/группе, пока никто не пришёл) */
  calling: string | null
  noMic: boolean
  ping: number | null
  /** Как идёт связь с каждым: напрямую или через сервер, и что с демонстрацией экрана */
  links: Record<string, PeerLink>
  /** Громкость каждого человека для меня (0…200 %) и «заглушить для себя» */
  volumes: Record<string, number>
  localMutes: Record<string, boolean>
  /** Звук демонстрации экрана — отдельно от голоса того, кто показывает (0…200 % и «заглушить для себя») */
  screenVolumes: Record<string, number>
  screenMutes: Record<string, boolean>
  /** Камеру переключили на лету (та же MediaStream, новая дорожка) — своей плитке пора обновить видео */
  cameraRev: number
  /** «Смотреть демонстрацию» из списка канала: сцена этой комнаты покажет экран крупно, как только он будет */
  watch: { roomId: string; userId: string } | null
}

/** Сколько реально доходит видео: кадры в секунду, размер, килобиты */
export interface VideoStat {
  fps: number
  width: number
  height: number
  kbps: number
  /** Кодек (H264, VP8, VP9, AV1) — чем на самом деле договорились */
  codec?: string
  /** Аппаратный ли кодировщик/декодер (null — браузер не сказал) */
  hardware?: boolean | null
  /** Как браузер называет кодировщик/декодер (libvpx, OpenH264, ExternalEncoder…) — для отладки */
  impl?: string
}

/** Как зритель видит мою демонстрацию: крупно, маленькой плиткой (полоска) или никак (вкладка скрыта, ушёл в текстовый канал) */
export type WatchLevel = 'full' | 'small' | 'off'

export interface PeerLink {
  /** direct — напрямую; relay-* — через наш сервер (TURN): по UDP или по TCP (хуже всего для видео) */
  path: 'direct' | 'relay-udp' | 'relay-tcp' | null
  /** Чужой экран, который я смотрю */
  screenIn?: VideoStat
  /** Мой экран этому человеку; limit — во что упирается кодировщик */
  screenOut?: VideoStat & { limit: string }
}

const VOLUMES_KEY = 'nuntius.volumes'

type SavedVolumes = Pick<VoiceState, 'volumes' | 'localMutes' | 'screenVolumes' | 'screenMutes'>

function loadVolumes(): SavedVolumes {
  try {
    const raw = JSON.parse(localStorage.getItem(VOLUMES_KEY) ?? '{}')
    return { volumes: raw.volumes ?? {}, localMutes: raw.localMutes ?? {}, screenVolumes: raw.screenVolumes ?? {}, screenMutes: raw.screenMutes ?? {} }
  } catch {
    return { volumes: {}, localMutes: {}, screenVolumes: {}, screenMutes: {} }
  }
}

const IDLE: Omit<VoiceState, 'rooms' | 'incoming' | keyof SavedVolumes | 'cameraRev' | 'watch'> = {
  roomId: null,
  status: 'idle',
  speaking: {},
  peerStates: {},
  remoteStreams: {},
  localCamera: null,
  localScreen: null,
  localPreview: null,
  calling: null,
  noMic: false,
  ping: null,
  links: {},
}

export const useVoice = create<VoiceState>(() => ({ ...IDLE, rooms: {}, incoming: [], cameraRev: 0, watch: null, ...loadVolumes() }))

const set = useVoice.setState
const get = useVoice.getState

// ============ внутреннее состояние движка ============

interface Peer {
  userId: string
  joinedAt: number
  pc: RTCPeerConnection
  polite: boolean
  makingOffer: boolean
  ignoreOffer: boolean
  tracksAdded: boolean
  /** Сигналы обрабатываем строго по очереди */
  queue: Promise<void>
  voiceStreamId: string | null
  voice?: RemoteAudio
  screenAudio?: RemoteAudio
  cameraSenders: RTCRtpSender[]
  screenSenders: RTCRtpSender[]
}

interface RemoteAudio {
  el: HTMLAudioElement
  source: MediaStreamAudioSourceNode
  gain: GainNode
  analyser: AnalyserNode
}

let socket: Socket | null = null
let ctx: AudioContext | null = null
let master: GainNode | null = null
let inputGain: GainNode | null = null
let gate: AudioWorkletNode | null = null
/** RNNoise между микрофоном и громкостью — только в режиме «усиленное» (см. lib/noise.ts) */
let denoise: RnnoiseWorkletNode | null = null
let outgoing: MediaStreamAudioDestinationNode | null = null
let micStream: MediaStream | null = null
let micSource: MediaStreamAudioSourceNode | null = null
let selfLevel = { level: 0, open: false }
let iceServers: RTCIceServer[] = []

/**
 * «Связь через сервер»: только TURN-кандидаты — всё идёт через наш сервер, а не напрямую.
 * Нужно, когда прямой канал между людьми душат по дороге (видели 0,2 Мбит/с напрямую при свободном сервере).
 * Без TURN в настройках сервера так не соединиться вообще — тогда остаёмся на обычном режиме
 */
const hasTurn = () => iceServers.some((x) => [x.urls].flat().some((u) => /^turns?:/.test(u)))

function rtcConfig(): RTCConfiguration {
  return { iceServers, iceTransportPolicy: useSettings.getState().forceRelay && hasTurn() ? 'relay' : 'all' }
}

/** Сколько проверок подряд (раз в 2,5 с) моей демонстрации не хватает прямого канала */
let starved = 0
/** «Связь через сервер» сами включаем один раз за запуск: выключил руками — больше не трогаем */
let relayTried = false

/**
 * Демонстрации напрямую не хватает интернета (та самая подпись на плашке) и за ~12 секунд не выправилось —
 * делаем то, что советует настройка: включаем «Связь через сервер» (подписка на настройки перестроит соединения).
 * Прямой путь между домашними провайдерами бывает узким при свободном сервере.
 * shortcut: в режиме «Чётко» и в Firefox браузер причину «интернет» может не назвать — там тумблер по-прежнему руками
 */
function autoRelay(starving: boolean) {
  starved = starving ? starved + 1 : 0
  if (starved < 5 || relayTried || useSettings.getState().forceRelay || !hasTurn()) return
  relayTried = true
  chat.toast({ title: 'Связь через сервер', text: 'Демонстрации не хватало прямого канала — пустил звонок через сервер Nuntius. Вернуть можно в настройках голоса' })
  setSetting('forceRelay', true)
}
const peers = new Map<string, Peer>()
/** Как меня смотрит каждый зритель (он сам сообщает по voice:watch); нет записи — считаем, что крупно */
const watchers = new Map<string, WatchLevel>()
/** Что я уже сообщил каждому про его демонстрацию — одно и то же не шлём */
const watchSent = new Map<string, WatchLevel>()
/** Плитки чужих демонстраций, которые сейчас на сцене, и их размер */
const watchTiles = new Map<string, Exclude<WatchLevel, 'off'>>()
let pageHidden = typeof document !== 'undefined' && document.hidden
let hiddenTimer = 0
let watchTimer = 0
let watchDue = 0
let timers: number[] = []
let stopRingback: (() => void) | null = null
let stopRingtone: (() => void) | null = null
let pttDown = false

const meId = () => useChat.getState().me?.id ?? ''

/** Нас заглушил модератор (или в канале нет права говорить) — микрофон закрыт, пока не снимут */
export function selfServerMuted(s: Pick<VoiceState, 'roomId' | 'rooms'> = get()): boolean {
  if (!s.roomId) return false
  return Boolean(s.rooms[s.roomId]?.find((m) => m.userId === meId())?.serverMuted)
}

/** Можно ли включать камеру и экран в комнате (в личках — всегда, на сервере — с правом VIDEO) */
export function videoAllowed(roomId: string | null = get().roomId): boolean {
  if (!roomId) return true
  const guild = guildOfChannel(useChat.getState().guilds, roomId)
  return !guild || can(guild, 'VIDEO', roomId)
}

const NO_VIDEO = { title: 'Видео недоступно', text: 'Нет прав на видео в этом канале' }
type SinkContext = AudioContext & { setSinkId?: (id: string) => Promise<void> }

// ============ «ворота» для микрофона (AudioWorklet) ============

const GATE_WORKLET = `
class NuntiusGate extends AudioWorkletProcessor {
  constructor() {
    super()
    this.mode = 'voice'; this.threshold = 0.35; this.ptt = false; this.muted = false
    this.hold = 0; this.gain = 0; this.peak = 0; this.blocks = 0
    this.port.onmessage = (e) => Object.assign(this, e.data)
  }
  process(inputs, outputs) {
    const input = inputs[0] || []
    const output = outputs[0]
    const ch = input[0]
    let sum = 0
    if (ch) for (let i = 0; i < ch.length; i++) sum += ch[i] * ch[i]
    const rms = ch ? Math.sqrt(sum / ch.length) : 0
    const level = Math.min(1, Math.max(0, (20 * Math.log10(rms + 1e-8) + 60) / 60))
    this.peak = Math.max(level, this.peak * 0.92)
    let open
    if (this.muted) open = false
    else if (this.mode === 'ptt') open = this.ptt
    else {
      if (level >= this.threshold) this.hold = Math.round((sampleRate * 0.35) / 128)
      else if (this.hold > 0) this.hold--
      open = this.hold > 0
    }
    const target = open ? 1 : 0
    for (let c = 0; c < output.length; c++) {
      const src = input[c] || input[0]
      const dst = output[c]
      let g = this.gain
      for (let i = 0; i < dst.length; i++) {
        g += (target - g) * 0.03
        dst[i] = src ? src[i] * g : 0
      }
      if (c === output.length - 1) this.gain = g
    }
    // уровень и «открыто ли» — раз в 24 блока (~16 раз в секунду): индикатору хватает, а главный поток не дёргаем
    if (++this.blocks % 24 === 0) this.port.postMessage({ level: this.peak, open })
    return true
  }
}
registerProcessor('nuntius-gate', NuntiusGate)
`

async function ensureAudio() {
  if (!ctx) {
    // Собираем всё в локальных переменных: если что-то сломается на полпути, в следующий раз начнём с нуля
    const c = audioContext48k()
    try {
      if (!c.audioWorklet) throw new Error('AudioWorklet недоступен (нужен https или localhost)')
      const url = URL.createObjectURL(new Blob([GATE_WORKLET], { type: 'application/javascript' }))
      try {
        await c.audioWorklet.addModule(url)
      } finally {
        URL.revokeObjectURL(url)
      }
      const m = c.createGain()
      m.connect(c.destination)
      const input = c.createGain()
      const g = new AudioWorkletNode(c, 'nuntius-gate', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] })
      const out = c.createMediaStreamDestination()
      input.connect(g).connect(out)
      g.port.onmessage = (e) => {
        selfLevel = e.data
        const speaking = Boolean(e.data.open && e.data.level > 0.12)
        if (get().speaking[meId()] !== speaking && get().roomId) set((s) => ({ speaking: { ...s.speaking, [meId()]: speaking } }))
      }
      ;[ctx, master, inputGain, gate, outgoing] = [c, m, input, g, out]
    } catch (err) {
      void c.close().catch(() => {})
      throw err
    }
  }
  if (ctx.state === 'suspended') await ctx.resume().catch(() => {})
  await applySink()
  applyGate()
  applyVolumes()
}

/** Общий звук звонка — чтобы музыка (lib/music.ts) играла туда же; null — мы не в голосе и звук ещё не запускали */
export const voiceOutput = () => (ctx && master ? { ctx, master } : null)

async function applySink() {
  const c = ctx as SinkContext | null
  const id = useSettings.getState().outputDeviceId
  if (c?.setSinkId) await c.setSinkId(id).catch(() => {})
}

/**
 * Открыть микрофон из настроек. Выбранный просим строго (exact): «мягкую» просьбу (ideal) новый Chromium
 * пропускает и берёт системный по умолчанию — в приложении для Windows так открывался не тот микрофон.
 * Выбранный не открылся (выдернули, занят) — берём системный, а onFallback говорит об этом
 */
export async function openMic(onFallback?: (text: string) => void): Promise<MediaStream> {
  const s = useSettings.getState()
  const audio = { noiseSuppression: s.noiseSuppression !== 'off', echoCancellation: s.echoCancellation, autoGainControl: s.autoGain }
  if (s.inputDeviceId) {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: { ...audio, deviceId: { exact: s.inputDeviceId } }, video: false })
    } catch (err) {
      // запрет доступа на другом микрофоне будет тем же — сразу наверх
      if (err instanceof DOMException && (err.name === 'NotAllowedError' || err.name === 'SecurityError')) throw err
      onFallback?.(`Выбранный микрофон не открылся${err instanceof DOMException ? ` (${err.name})` : ''} — взяли системный по умолчанию. Выбрать другой: Настройки → Голос и звук`)
    }
  }
  return navigator.mediaDevices.getUserMedia({ audio, video: false })
}

/** Взять микрофон с текущими настройками (при смене устройства/обработки — заново, без переподключения) */
async function acquireMic(quiet = false) {
  if (!ctx || !inputGain) return
  // RNNoise грузится параллельно с микрофоном: к моменту, когда тот откроется, обычно уже готов
  const denoising = useSettings.getState().noiseSuppression === 'strong' ? loadDenoise(ctx, quiet) : Promise.resolve(null)
  try {
    const stream = await askMedia('mic', () =>
      openMic((text) => {
        if (!quiet) chat.toast({ title: 'Микрофон', text })
      }),
    )
    const dn = await denoising
    if (!get().roomId) {
      stream.getTracks().forEach((t) => t.stop())
      dn?.destroy()
      return
    }
    releaseMic()
    micStream = stream
    micSource = ctx.createMediaStreamSource(stream)
    denoise = dn
    ;(dn ? micSource.connect(dn) : micSource).connect(inputGain)
    // Выдернули гарнитуру — берём микрофон заново (браузер даст тот, что остался)
    stream.getAudioTracks()[0]?.addEventListener('ended', () => {
      if (micStream !== stream || !get().roomId) return
      chat.toast({ title: 'Микрофон отключился', text: 'Переключаемся на другой' })
      void acquireMic()
    })
    if (get().noMic) {
      set({ noMic: false })
      sendState({ muted: useSettings.getState().muted })
    }
  } catch (err) {
    void denoising.then((dn) => dn?.destroy())
    if (!get().noMic) {
      set({ noMic: true })
      sendState({ muted: true })
    }
    // Запретили доступ — вместо короткого тоста окно с инструкцией; разрешат — сразу берём микрофон
    if (!quiet && mediaDenied(err)) showMediaHelp('mic', { onGranted: () => get().roomId && get().noMic && void acquireMic() }, err)
    else if (!quiet) chat.toast({ title: 'Нет доступа к микрофону', text: micProblem(err) })
  }
  applyGate()
}

/** Почему не дали микрофон — по названию ошибки, чтобы было понятно, что чинить */
export function micProblem(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return isDesktopApp()
      ? 'Windows не пускает приложение к микрофону: Параметры → Конфиденциальность и защита → Микрофон → включи «Доступ к микрофону» и «Разрешить классическим приложениям доступ к микрофону»'
      : 'Браузер запретил микрофон: нажми на значок слева от адреса сайта и разреши микрофон'
  }
  if (name === 'NotReadableError' || name === 'AbortError') {
    return 'Микрофон занят другой программой или не отвечает. Закрой её или выбери другой микрофон в настройках → Голос и звук'
  }
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'Микрофон не найден. Подключи его или выбери другой в настройках → Голос и звук'
  }
  return `Ты в голосе, но тебя не слышно. Проверь микрофон в настройках${name ? ` (${name})` : ''}`
}

// Подключили микрофон, пока сидим без него, — пробуем взять
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  if (get().roomId && get().noMic) void acquireMic(true)
})

function releaseMic() {
  micSource?.disconnect()
  micSource = null
  denoise?.disconnect()
  denoise?.destroy() // освобождает состояние нейросети в аудиопотоке
  denoise = null
  micStream?.getTracks().forEach((t) => t.stop())
  micStream = null
}

/** Про неудачную загрузку RNNoise говорим один раз, а не при каждой смене микрофона */
let denoiseWarned = false

/** Узел RNNoise для «усиленного» режима; не загрузился (нет сети, старый браузер) — null, работает стандартное */
async function loadDenoise(c: AudioContext, quiet: boolean) {
  try {
    return await createDenoise(c)
  } catch (err) {
    console.warn('voice: rnnoise failed', err)
    if (!quiet && !denoiseWarned) {
      denoiseWarned = true
      chat.toast({ title: 'Шумоподавление', text: 'Усиленное шумоподавление не загрузилось — работает стандартное' })
    }
    return null
  }
}

/** Передать «воротам» режим, порог, mute и нажатие клавиши */
function applyGate() {
  const s = useSettings.getState()
  gate?.port.postMessage({
    mode: s.inputMode,
    threshold: s.sensitivity / 100,
    muted: s.muted || s.deafened || get().noMic || selfServerMuted(),
    ptt: pttDown,
  })
  if (inputGain) inputGain.gain.value = s.inputVolume / 100
}

/** Громкость: общая (и «выключить звук») + у каждого человека своя, и отдельно — у звука его демонстрации */
function applyVolumes() {
  const s = useSettings.getState()
  if (master) master.gain.value = s.deafened ? 0 : s.outputVolume / 100
  const { volumes, localMutes, screenVolumes, screenMutes } = get()
  for (const peer of peers.values()) {
    const id = peer.userId
    if (peer.voice) peer.voice.gain.gain.value = localMutes[id] ? 0 : (volumes[id] ?? 100) / 100
    if (peer.screenAudio) peer.screenAudio.gain.gain.value = screenMutes[id] ? 0 : (screenVolumes[id] ?? 100) / 100
  }
}

// ============ соединения с собеседниками ============

const signal = (to: string, data: unknown) => socket?.emit('voice:signal', { to, data })

function setPeerState(userId: string, state: RTCPeerConnectionState | null) {
  set((s) => {
    const peerStates = { ...s.peerStates }
    if (state) peerStates[userId] = state
    else delete peerStates[userId]
    return { peerStates }
  })
}

function createPeer(userId: string, joinedAt: number, initiator: boolean): Peer {
  closePeer(userId)
  const pc = new RTCPeerConnection(rtcConfig())
  const peer: Peer = {
    userId,
    joinedAt,
    pc,
    polite: meId() < userId,
    makingOffer: false,
    ignoreOffer: false,
    tracksAdded: false,
    queue: Promise.resolve(),
    voiceStreamId: null,
    cameraSenders: [],
    screenSenders: [],
  }
  peers.set(userId, peer)
  setPeerState(userId, pc.connectionState)

  pc.onnegotiationneeded = async () => {
    try {
      peer.makingOffer = true
      await pc.setLocalDescription()
      signal(userId, { description: pc.localDescription?.toJSON() })
    } catch (err) {
      console.warn('voice: offer failed', err)
    } finally {
      peer.makingOffer = false
    }
  }
  pc.onicecandidate = (e) => e.candidate && signal(userId, { candidate: e.candidate.toJSON() })
  pc.ontrack = (e) => onRemoteTrack(peer, e)
  pc.onconnectionstatechange = () => {
    setPeerState(userId, pc.connectionState)
    if (pc.connectionState === 'failed') pc.restartIce()
  }
  // договорились (в том числе после включения экрана посреди звонка) — потолки для экрана
  pc.onsignalingstatechange = () => pc.signalingState === 'stable' && tunePeerScreen(peer)
  if (initiator) addLocalTracks(peer)
  tuneScreenSenders() // зрителей стало больше — всем потолок пониже
  scheduleWatch() // новому (или перезашедшему) собеседнику — заново, как я смотрю его экран
  return peer
}

/** Потолок высоты картинки по настройке качества («исходное» — без потолка) */
const QUALITY_HEIGHT: Record<Settings['screenQuality'], number> = { '720': 720, '1080': 1080, source: Infinity }

/**
 * Ограничения захвата экрана из настроек: высота (и ширина 16:9 к ней) по качеству, кадры в секунду.
 * Больше 1080p30 по умолчанию не снимаем: 1440p и 4K в разы дороже кодировать, а смотрят всё равно в окошке
 */
function screenConstraints(): MediaTrackConstraints {
  const { screenQuality, screenFps } = useSettings.getState()
  const cap = QUALITY_HEIGHT[screenQuality] ?? 1080
  const video: MediaTrackConstraints = { frameRate: { ideal: screenFps, max: screenFps } }
  if (Number.isFinite(cap)) {
    video.height = { max: cap }
    video.width = { max: Math.round((cap * 16) / 9) }
  }
  return video
}

/**
 * Демонстрация экрана: потолок разрешения, кадров и битрейта для каждого зрителя.
 * Связь «каждый с каждым» — экран кодируется отдельно для каждого, а Chromium при нехватке сил
 * держит резкость и роняет кадры: без потолка у 3–5 зрителей выходило 1–2 кадра в секунду.
 * Потолок — из настройки качества; при 3+ зрителях не выше 720p. Битрейт — по разрешению и кадрам
 * (720p15 ≈ 1 Мбит/с, 1080p30 — 2,5, 1080p60 — 4), общий исходящий поток ~6 Мбит/с делим на зрителей
 */
function screenLimits() {
  const { screenQuality, screenFps } = useSettings.getState()
  // Кто спрятал вкладку или ушёл в текстовый канал, кадров не получает — на него полосу не делим
  let viewers = 0
  for (const peer of peers.values()) if (watchers.get(peer.userId) !== 'off') viewers++
  viewers = Math.max(1, viewers)
  const cap = QUALITY_HEIGHT[screenQuality] ?? 1080
  const maxHeight = viewers >= 3 ? Math.min(cap, 720) : cap
  const base = maxHeight <= 720 ? 1_500_000 : maxHeight <= 1080 ? 2_500_000 : 4_000_000
  const byFps = screenFps >= 60 ? 1.6 : screenFps <= 15 ? 0.7 : 1
  return {
    maxHeight,
    maxBitrate: Math.max(600_000, Math.min(Math.round(base * byFps), Math.floor(6_000_000 / viewers))),
    maxFramerate: screenFps,
  }
}

function tunePeerScreen(peer: Peer) {
  const limits = screenLimits()
  const level = watchers.get(peer.userId) ?? 'full'
  for (const sender of peer.screenSenders) void tuneScreenSender(sender, level, limits)
}

/** Маленькая плитка у зрителя (полоска под демонстрациями): больше 360p и 15 к/с ему не видно */
const SMALL_TILE = { maxHeight: 360, maxBitrate: 500_000 }

function tuneScreenSenders() {
  for (const peer of peers.values()) tunePeerScreen(peer)
}

async function tuneScreenSender(sender: RTCRtpSender, level: WatchLevel, limits: ReturnType<typeof screenLimits>) {
  const track = sender.track
  if (track?.kind !== 'video') return
  const small = level === 'small'
  const maxHeight = small ? Math.min(SMALL_TILE.maxHeight, limits.maxHeight) : limits.maxHeight
  const maxBitrate = small ? Math.min(SMALL_TILE.maxBitrate, limits.maxBitrate) : limits.maxBitrate
  const maxFramerate = small ? Math.min(15, limits.maxFramerate) : limits.maxFramerate
  // Зритель не видит картинку (вкладка скрыта, ушёл в текстовый канал) — для него не кодируем и не шлём вовсе
  const active = level !== 'off'
  const { width = 0, height = 0 } = track.getSettings()
  const scaleResolutionDownBy = Math.max(1, height / maxHeight, width / ((maxHeight * 16) / 9))
  // Чего держаться, когда сил не хватает: «плавно» — кадров, «чётко» — разрешения (а не как решит браузер)
  const degradationPreference: RTCDegradationPreference = useSettings.getState().screenMode === 'sharp' ? 'maintain-resolution' : 'maintain-framerate'
  try {
    const params = sender.getParameters()
    if (!params.encodings?.length) return // ещё не договорились — настроим, когда соединение встанет
    const [first] = params.encodings
    if (
      (first.active ?? true) === active &&
      first.scaleResolutionDownBy === scaleResolutionDownBy &&
      first.maxBitrate === maxBitrate &&
      first.maxFramerate === maxFramerate &&
      params.degradationPreference === degradationPreference
    )
      return
    params.encodings[0] = { ...first, active, scaleResolutionDownBy, maxBitrate, maxFramerate }
    params.degradationPreference = degradationPreference
    await sender.setParameters(params)
  } catch {
    // соединение закрылось или занято договорённостью — настроим при следующей
  }
}

/**
 * Убрать камеру/экран из соединения.
 * addTrack сажает нашу дорожку на свободное «встречное» место, если оно есть, — то самое, по которому к нам идёт
 * экран или камера собеседника. Остановить такое место целиком — оборвать и его картинку («Ждём картинку…»
 * у чужой демонстрации, как только выключил свою). Поэтому: по месту что-то приходит — только снимаем свою
 * дорожку и оставляем его на приём; было только наше — останавливаем, тогда оно переиспользуется и описание
 * соединения не растёт с каждым включением.
 * Снова на такое место не садимся: Chrome при следующей договорённости возвращает ему прежний id потока
 * (setStreams не держится), и собеседник не узнал бы новую демонстрацию. Следующее включение — новое место.
 */
function dropSenders(peer: Peer, senders: RTCRtpSender[]) {
  for (const sender of senders) {
    const transceiver = peer.pc.getTransceivers().find((t) => t.sender === sender)
    try {
      if (!transceiver?.stop) {
        peer.pc.removeTrack(sender)
      } else if (transceiver.currentDirection === 'sendrecv' || transceiver.currentDirection === 'recvonly') {
        void sender.replaceTrack(null).catch(() => {})
        transceiver.direction = 'recvonly'
      } else {
        transceiver.stop()
      }
    } catch {
      // соединение уже закрыто
    }
  }
}

/** Свои дорожки — в соединение: голос всегда, камера и экран — если включены */
function addLocalTracks(peer: Peer) {
  if (peer.tracksAdded || !outgoing) return
  peer.tracksAdded = true
  for (const track of outgoing.stream.getAudioTracks()) peer.pc.addTrack(track, outgoing.stream)
  const { localCamera, localScreen } = get()
  if (localCamera) for (const t of localCamera.getTracks()) peer.cameraSenders.push(peer.pc.addTrack(t, localCamera))
  if (localScreen) addScreenTracks(peer, localScreen)
}

/** Экран — в соединение: картинка (с предпочтительным кодеком) и звук системы */
function addScreenTracks(peer: Peer, stream: MediaStream) {
  for (const t of stream.getTracks()) {
    const sender = peer.pc.addTrack(t, stream)
    if (t.kind === 'video') preferScreenCodec(peer.pc, sender)
    peer.screenSenders.push(sender)
  }
}

/**
 * Порядок кодеков для своего экрана. H.264 на большинстве компьютеров с Windows кодирует видеокарта (Media Foundation),
 * а VP8 — всегда процессор, причём отдельно для каждого зрителя. В приложении для Windows (или по настройке) ставим
 * H.264 первым; в браузере по умолчанию ничего не трогаем. Собеседник кодек не умеет — браузеры договорятся о другом сами
 */
function preferScreenCodec(pc: RTCPeerConnection, sender: RTCRtpSender) {
  const want = useSettings.getState().screenCodec
  const codec = want === 'auto' ? (isDesktopApp() ? 'h264' : null) : want
  if (!codec) return
  try {
    const transceiver = pc.getTransceivers().find((t) => t.sender === sender)
    const mime = codec === 'h264' ? 'video/h264' : 'video/vp8'
    const canSend = (RTCRtpSender.getCapabilities?.('video')?.codecs ?? []).some((c) => c.mimeType.toLowerCase() === mime)
    const recv = RTCRtpReceiver.getCapabilities?.('video')?.codecs ?? []
    if (!transceiver?.setCodecPreferences || !canSend || !recv.length) return
    const wanted = (c: RTCRtpCodec) => c.mimeType.toLowerCase() === mime
    // H.264 с packetization-mode=1 — тот профиль, что умеют аппаратные кодировщики; остальные следом в прежнем порядке
    const rank = (c: RTCRtpCodec) => (!wanted(c) ? 2 : /packetization-mode=1/.test(c.sdpFmtpLine ?? '') ? 0 : 1)
    transceiver.setCodecPreferences([...recv].sort((a, b) => rank(a) - rank(b)))
  } catch {
    // старый браузер или кодеки не сошлись — остаётся порядок по умолчанию
  }
}

async function handleSignal(peer: Peer, data: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit }) {
  const { pc } = peer
  if (data.description) {
    const offerCollision = data.description.type === 'offer' && (peer.makingOffer || pc.signalingState !== 'stable')
    peer.ignoreOffer = !peer.polite && offerCollision
    if (peer.ignoreOffer) return
    await pc.setRemoteDescription(data.description)
    if (data.description.type === 'offer') {
      // Первое предложение от нового собеседника: свои дорожки встают в его m-строки — хватает одного круга
      addLocalTracks(peer)
      await pc.setLocalDescription()
      signal(peer.userId, { description: pc.localDescription?.toJSON() })
    }
  } else if (data.candidate) {
    try {
      await pc.addIceCandidate(data.candidate)
    } catch (err) {
      if (!peer.ignoreOffer) throw err
    }
  }
}

function onSignal({ from, data }: { from: string; data: { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit } }) {
  const { roomId, status, rooms } = get()
  if (!roomId || status === 'idle') return
  let peer = peers.get(from)
  if (!peer) {
    const member = rooms[roomId]?.find((m) => m.userId === from)
    peer = createPeer(from, member?.joinedAt ?? 0, false)
  }
  const p = peer
  p.queue = p.queue.then(() => handleSignal(p, data)).catch((err) => console.warn('voice: signal failed', err))
}

function makeRemoteAudio(stream: MediaStream): RemoteAudio {
  // Chrome: звук из WebRTC не идёт в WebAudio, пока поток не привязан к <audio> (беззвучному)
  const el = new Audio()
  el.muted = true
  el.srcObject = stream
  void el.play().catch(() => {})
  const source = ctx!.createMediaStreamSource(stream)
  const gain = ctx!.createGain()
  const analyser = ctx!.createAnalyser()
  analyser.fftSize = 512
  source.connect(analyser)
  source.connect(gain).connect(master!)
  return { el, source, gain, analyser }
}

function dropRemoteAudio(a?: RemoteAudio) {
  if (!a) return
  a.source.disconnect()
  a.gain.disconnect()
  a.el.srcObject = null
}

function onRemoteTrack(peer: Peer, e: RTCTrackEvent) {
  const stream = e.streams[0] ?? new MediaStream([e.track])
  if (e.track.kind === 'audio') {
    // Первый аудиопоток собеседника — его голос, остальные — звук демонстрации экрана
    if (!peer.voiceStreamId || peer.voiceStreamId === stream.id) {
      peer.voiceStreamId = stream.id
      dropRemoteAudio(peer.voice)
      peer.voice = makeRemoteAudio(stream)
    } else {
      dropRemoteAudio(peer.screenAudio)
      peer.screenAudio = makeRemoteAudio(stream)
    }
    applyVolumes()
    return
  }
  set((s) => ({ remoteStreams: { ...s.remoteStreams, [stream.id]: stream } }))
  const forget = () => {
    // Под этим id уже новый поток (собеседник перезашёл — id у его демонстрации тот же) или его забыли раньше — не трогаем
    if (get().remoteStreams[stream.id] !== stream) return
    if (stream.getVideoTracks().some((t) => t.readyState === 'live')) return
    forgetStream(stream.id)
  }
  e.track.addEventListener('ended', forget, { once: true })
  stream.addEventListener('removetrack', forget)
}

/** Убрать чужой поток из плиток (если он там есть) */
function forgetStream(id: string) {
  if (!get().remoteStreams[id]) return
  set((s) => {
    const remoteStreams = { ...s.remoteStreams }
    delete remoteStreams[id]
    return { remoteStreams }
  })
}

function closePeer(userId: string) {
  const peer = peers.get(userId)
  if (!peer) return
  peers.delete(userId)
  peer.pc.onnegotiationneeded = null
  peer.pc.onicecandidate = null
  peer.pc.ontrack = null
  peer.pc.onconnectionstatechange = null
  peer.pc.onsignalingstatechange = null
  peer.pc.close()
  tuneScreenSenders() // зрителей меньше — остальным можно почётче
  dropRemoteAudio(peer.voice)
  dropRemoteAudio(peer.screenAudio)
  for (const key of [...lastBytes.keys()]) if (key.startsWith(`${userId}:`)) lastBytes.delete(key)
  watchers.delete(userId)
  watchSent.delete(userId)
  setPeerState(userId, null)
  set((s) => {
    const speaking = { ...s.speaking }
    delete speaking[userId]
    return { speaking }
  })
}

// ============ «смотрят ли меня»: зритель сообщает, как видит мою демонстрацию ============

/**
 * Плитка чужой демонстрации на сцене: появилась или поменяла размер (level) либо пропала (null — другая
 * раскладка, ушли в текстовый канал). Пропажу сообщаем с задержкой: при смене раскладки плитка тут же
 * появится снова, да и человек, который только начал показывать, не должен получить «не смотрю» раньше,
 * чем плитка успеет нарисоваться
 */
export function setWatchTile(userId: string, level: Exclude<WatchLevel, 'off'> | null) {
  if (level) watchTiles.set(userId, level)
  else watchTiles.delete(userId)
  scheduleWatch(level ? 0 : 300)
}

function scheduleWatch(delay = 0) {
  const due = performance.now() + delay
  if (watchTimer && watchDue <= due) return
  window.clearTimeout(watchTimer)
  watchDue = due
  watchTimer = window.setTimeout(() => {
    watchTimer = 0
    syncWatch()
  }, delay)
}

/** Каждому, кто показывает экран, — как я его вижу; только если это изменилось */
function syncWatch() {
  const { roomId, rooms, status } = get()
  if (!roomId || status !== 'connected') return
  for (const peer of peers.values()) {
    if (!rooms[roomId]?.find((m) => m.userId === peer.userId)?.screen) continue
    const level: WatchLevel = pageHidden ? 'off' : (watchTiles.get(peer.userId) ?? 'off')
    if (watchSent.get(peer.userId) === level) continue
    watchSent.set(peer.userId, level)
    socket?.emit('voice:watch', { to: peer.userId, level })
  }
}

/** Зритель сообщил, как видит мой экран, — перенастраиваем кодировщики (его и остальных: делёжка полосы) */
function onWatch({ from, level }: { from: string; level: WatchLevel }) {
  if (level !== 'full' && level !== 'small' && level !== 'off') return
  if (watchers.get(from) === level) return
  watchers.set(from, level)
  tuneScreenSenders()
}

// Вкладку спрятали дольше чем на пару секунд — чужие демонстрации нам не нужны; вернулись — снова нужны
document.addEventListener('visibilitychange', () => {
  window.clearTimeout(hiddenTimer)
  if (document.hidden) {
    hiddenTimer = window.setTimeout(() => {
      pageHidden = true
      scheduleWatch()
    }, 2000)
  } else {
    pageHidden = false
    scheduleWatch()
  }
})

// ============ периодические проверки: кто говорит, пинг, гудки ============

function startLoops() {
  stopLoops()
  const buf = new Float32Array(512)
  timers.push(
    window.setInterval(() => {
      const speaking: Record<string, boolean> = { [meId()]: get().speaking[meId()] ?? false }
      for (const peer of peers.values()) {
        const a = peer.voice?.analyser
        if (!a) continue
        a.getFloatTimeDomainData(buf)
        let sum = 0
        for (const v of buf) sum += v * v
        speaking[peer.userId] = Math.sqrt(sum / buf.length) > 0.015
      }
      const prev = get().speaking
      if (Object.keys(speaking).some((k) => prev[k] !== speaking[k])) set({ speaking })
    }, 120),
    window.setInterval(() => void measurePing(), 2500),
  )
}

function stopLoops() {
  timers.forEach((t) => window.clearInterval(t))
  timers = []
  starved = 0
}

/** Прошлые счётчики байт — чтобы посчитать скорость за последние секунды */
const lastBytes = new Map<string, { bytes: number; ts: number }>()

function kbpsFor(key: string, bytes: number, ts: number) {
  const prev = lastBytes.get(key)
  lastBytes.set(key, { bytes, ts })
  return prev && ts > prev.ts ? Math.round(((bytes - prev.bytes) * 8) / (ts - prev.ts)) : 0
}

/**
 * Кодек и аппаратный ли кодировщик/декодер — из статистики WebRTC. powerEfficientEncoder/Decoder говорит прямо;
 * нет его — судим по названию реализации (libvpx, OpenH264 — процессор; ExternalEncoder, MediaFoundation — видеокарта)
 */
function codecInfo(stats: RTCStatsReport, r: Record<string, unknown>, side: 'encoder' | 'decoder'): Pick<VideoStat, 'codec' | 'hardware' | 'impl'> {
  const mime = typeof r.codecId === 'string' ? (stats.get(r.codecId) as { mimeType?: string } | undefined)?.mimeType : undefined
  const codec = mime?.replace(/^video\//i, '').toUpperCase()
  const power = r[side === 'encoder' ? 'powerEfficientEncoder' : 'powerEfficientDecoder']
  const impl = r[side === 'encoder' ? 'encoderImplementation' : 'decoderImplementation']
  const name = typeof impl === 'string' ? impl : undefined
  const hardware =
    typeof power === 'boolean'
      ? power
      : !name || name === 'unknown'
        ? null
        : /libvpx|openh264|libaom|dav1d|ffmpeg|software|fallback/i.test(name)
          ? false
          : /external|hardware|mediafoundation|videotoolbox|vaapi|v4l2|nvenc|qsv|d3d|dxva|amf/i.test(name)
            ? true
            : null
  return { codec, hardware, impl: name }
}

/** Пинг, путь (напрямую или через сервер) и сколько реально идёт видео экрана — раз в пару секунд */
async function measurePing() {
  const rtts: number[] = []
  const links: Record<string, PeerLink> = {}
  const { roomId, rooms, remoteStreams, localScreen } = get()
  const myScreenTrack = localScreen?.getVideoTracks()[0]?.id
  let starving = false
  for (const peer of peers.values()) {
    try {
      const stats = await peer.pc.getStats()
      const link: PeerLink = { path: null }
      /** Сколько, по оценке браузера, пролезает в канал до этого человека (бит/с); не сказал — считаем, что хватает */
      let available = Infinity
      const member = roomId ? rooms[roomId]?.find((m) => m.userId === peer.userId) : undefined
      const theirScreenTrack = member?.screenStream ? remoteStreams[member.screenStream]?.getVideoTracks()[0]?.id : undefined
      stats.forEach((r) => {
        if (r.type === 'transport' && r.selectedCandidatePairId) {
          const pair = stats.get(r.selectedCandidatePairId)
          if (typeof pair?.currentRoundTripTime === 'number') rtts.push(pair.currentRoundTripTime * 1000)
          if (typeof pair?.availableOutgoingBitrate === 'number') available = pair.availableOutgoingBitrate
          const local = pair && stats.get(pair.localCandidateId)
          const remote = pair && stats.get(pair.remoteCandidateId)
          if (local && remote) {
            const relayed = local.candidateType === 'relay' || remote.candidateType === 'relay'
            link.path = !relayed ? 'direct' : local.candidateType === 'relay' && local.relayProtocol && local.relayProtocol !== 'udp' ? 'relay-tcp' : 'relay-udp'
          }
        }
        if (r.type === 'inbound-rtp' && r.kind === 'video' && theirScreenTrack && r.trackIdentifier === theirScreenTrack) {
          link.screenIn = {
            fps: Math.round(r.framesPerSecond ?? 0),
            width: r.frameWidth ?? 0,
            height: r.frameHeight ?? 0,
            kbps: kbpsFor(`${peer.userId}:${r.id}`, r.bytesReceived ?? 0, r.timestamp),
            ...codecInfo(stats, r, 'decoder'),
          }
        }
        if (r.type === 'outbound-rtp' && r.kind === 'video' && myScreenTrack && r.mediaSourceId && stats.get(r.mediaSourceId)?.trackIdentifier === myScreenTrack) {
          link.screenOut = {
            fps: Math.round(r.framesPerSecond ?? 0),
            width: r.frameWidth ?? 0,
            height: r.frameHeight ?? 0,
            kbps: kbpsFor(`${peer.userId}:${r.id}`, r.bytesSent ?? 0, r.timestamp),
            limit: r.qualityLimitationReason ?? 'none',
            ...codecInfo(stats, r, 'encoder'),
          }
        }
      })
      links[peer.userId] = link
      // Упёрлись в канал, а не в наш же потолок битрейта: канал даёт заметно меньше, чем мы разрешили кодировщику
      const cap = peer.screenSenders.find((s) => s.track?.kind === 'video')?.getParameters().encodings?.[0]?.maxBitrate
      if (link.path === 'direct' && link.screenOut?.limit === 'bandwidth' && cap && available < cap * 0.7) starving = true
    } catch {
      // соединение закрылось — пропускаем
    }
  }
  set({ ping: rtts.length ? Math.round(rtts.reduce((a, b) => a + b, 0) / rtts.length) : null, links })
  autoRelay(starving) // после set: переключение перестраивает соединения и само сбрасывает ping и links
}

function updateCalling() {
  const { calling, roomId, rooms } = get()
  const alone = roomId ? (rooms[roomId]?.length ?? 0) <= 1 : false
  if (calling && (!alone || calling !== roomId)) set({ calling: null })
  const shouldRing = Boolean(get().calling) && !useSettings.getState().deafened
  if (shouldRing && !stopRingback) stopRingback = toneLoop('ringback', 3000)
  if (!shouldRing && stopRingback) {
    stopRingback()
    stopRingback = null
  }
}

function updateRingtone() {
  const { incoming, roomId } = get()
  const ringing = incoming.some((c) => c.roomId !== roomId)
  const quiet = useChat.getState().me?.status === 'dnd' || useSettings.getState().deafened
  if (ringing && !quiet && !stopRingtone) stopRingtone = toneLoop('ring', 2200)
  if ((!ringing || quiet) && stopRingtone) {
    stopRingtone()
    stopRingtone = null
  }
}

useVoice.subscribe((s, prev) => {
  updateCalling()
  updateRingtone()
  if (s.status !== prev.status) pauseGlow(s.status === 'connected')
})

// ============ публичные действия ============

/** Номер попытки входа: ответ сервера на устаревшую попытку игнорируем */
let joinSeq = 0

export async function joinVoice(roomId: string) {
  const st = get()
  if (!socket || (st.roomId === roomId && st.status !== 'idle')) return
  const guild = guildOfChannel(useChat.getState().guilds, roomId)
  if (guild && !can(guild, 'CONNECT', roomId)) {
    chat.toast({ title: 'Нет доступа', text: 'У тебя нет права подключаться к этому каналу' })
    return
  }
  if (st.roomId) leaveVoice(false)
  const seq = ++joinSeq
  set({ roomId, status: 'connecting', incoming: st.incoming.filter((c) => c.roomId !== roomId) })

  try {
    await ensureAudio()
  } catch (err) {
    console.warn('voice: audio failed', err)
    set({ ...IDLE })
    chat.toast({ title: 'Голос не запустился', text: 'Браузер не дал включить звук. Обнови страницу и попробуй ещё раз' })
    return
  }
  await acquireMic()
  if (get().roomId !== roomId || seq !== joinSeq) return
  // Нет связи с сервером — зайдём, когда она вернётся (это сделает обработчик переподключения)
  if (socket.connected) sendJoin(roomId, seq)
}

/** Связь вернулась: соединения с людьми строим заново, а камеру, экран и микрофон не трогаем */
function rejoin(roomId: string) {
  stopLoops()
  for (const userId of [...peers.keys()]) closePeer(userId)
  lastBytes.clear()
  set({ status: 'connecting', speaking: {}, ping: null, links: {} })
  sendJoin(roomId, ++joinSeq, true)
}

function sendJoin(roomId: string, seq: number, again = false) {
  const s = useSettings.getState()
  socket?.timeout(10_000).emit(
    'voice:join',
    { roomId, muted: s.muted || get().noMic, deafened: s.deafened },
    (err: Error | null, res: { ok?: boolean; error?: string; members?: VoiceMember[]; iceServers?: RTCIceServer[]; ringing?: boolean }) => {
      if (get().roomId !== roomId || seq !== joinSeq) return
      if (err || !res?.ok) {
        teardown()
        chat.toast({ title: 'Не получилось подключиться', text: res?.error ?? 'Сервер не ответил' })
        return
      }
      iceServers = res.iceServers ?? []
      set({ status: 'connected', calling: res.ringing ? roomId : null })
      for (const m of res.members ?? []) createPeer(m.userId, m.joinedAt, true)
      const { localCamera, localScreen } = get()
      if (localCamera) sendState({ video: true, cameraStream: localCamera.id })
      if (localScreen) sendState({ screen: true, screenStream: localScreen.id })
      if (!again) tone('join')
      startLoops()
      scheduleWatch()
    },
  )
}

/** Освободить всё: соединения, камеру, экран, микрофон (без сообщения серверу) */
function teardown() {
  joinSeq++
  stopLoops()
  for (const userId of [...peers.keys()]) closePeer(userId)
  get().localCamera?.getTracks().forEach((t) => t.stop())
  get().localScreen?.getTracks().forEach((t) => t.stop())
  get().localPreview?.getTracks().forEach((t) => t.stop())
  releaseMic()
  lastBytes.clear()
  watchers.clear()
  watchSent.clear()
  set({ ...IDLE })
}

export function leaveVoice(sound = true) {
  if (!get().roomId) return
  socket?.emit('voice:leave')
  teardown()
  if (sound) tone('leave')
}

function sendState(patch: Partial<VoiceMember>) {
  if (get().status === 'connected') socket?.emit('voice:update', patch)
}

export function toggleMute() {
  const s = useSettings.getState()
  // Сидим без микрофона — кнопка «включить микрофон» пробует взять его снова
  if (get().noMic && get().roomId) {
    useSettings.setState({ muted: false, deafened: false })
    void acquireMic()
    return
  }
  if (s.deafened) {
    // как в Discord: включить микрофон при выключенном звуке — значит включить и звук
    useSettings.setState({ deafened: false, muted: false })
  } else {
    useSettings.setState({ muted: !s.muted })
  }
}

export function toggleDeafen() {
  const s = useSettings.getState()
  useSettings.setState({ deafened: !s.deafened })
}

/** Камера/экран уже включаются (ждём окно разрешения) — второй клик не должен открыть второй поток */
let cameraBusy = false
let screenBusy = false

export async function toggleCamera() {
  const { localCamera } = get()
  if (localCamera) {
    localCamera.getTracks().forEach((t) => t.stop())
    for (const peer of peers.values()) {
      dropSenders(peer, peer.cameraSenders)
      peer.cameraSenders = []
    }
    set({ localCamera: null })
    sendState({ video: false, cameraStream: null })
    return
  }
  if (cameraBusy) return
  if (!videoAllowed()) return chat.toast(NO_VIDEO)
  cameraBusy = true
  try {
    const stream = await askMedia('camera', () => openCamera((text) => chat.toast({ title: 'Камера', text })))
    if (!get().roomId || get().localCamera) return stream.getTracks().forEach((t) => t.stop())
    set({ localCamera: stream })
    sendState({ video: true, cameraStream: stream.id })
    for (const peer of peers.values()) for (const t of stream.getTracks()) peer.cameraSenders.push(peer.pc.addTrack(t, stream))
    watchCameraEnd(stream)
  } catch (err) {
    // Запретили — окно с инструкцией; разрешат, пока сидим в голосе, — камера включится сама
    if (mediaDenied(err)) showMediaHelp('camera', { onGranted: () => get().roomId && !get().localCamera && void toggleCamera() }, err)
    else chat.toast({ title: 'Камера не включилась', text: cameraProblem(err) })
  } finally {
    cameraBusy = false
  }
}

/** Камеру выдернули или её забрала система — выключаем у всех (кроме дорожки, которую сменили сами) */
function watchCameraEnd(stream: MediaStream) {
  const track = stream.getVideoTracks()[0]
  track?.addEventListener('ended', () => get().localCamera === stream && stream.getVideoTracks()[0] === track && void toggleCamera())
}

const CAMERA_QUALITY: MediaTrackConstraints = { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }

/**
 * Открыть камеру из настроек — как и микрофон, выбранную просим строго (exact).
 * Не открылась (выдернули, занята) — берём системную, а onFallback говорит об этом
 */
export async function openCamera(onFallback?: (text: string) => void): Promise<MediaStream> {
  const id = useSettings.getState().cameraDeviceId
  if (id) {
    try {
      return await navigator.mediaDevices.getUserMedia({ video: { ...CAMERA_QUALITY, deviceId: { exact: id } }, audio: false })
    } catch (err) {
      if (mediaDenied(err)) throw err
      onFallback?.(`Выбранная камера не открылась${err instanceof DOMException ? ` (${err.name})` : ''} — взяли системную по умолчанию. Выбрать другую: Настройки → Голос и звук`)
    }
  }
  return navigator.mediaDevices.getUserMedia({ video: CAMERA_QUALITY, audio: false })
}

/** Почему камера не включилась — по названию ошибки */
export function cameraProblem(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ''
  if (name === 'NotAllowedError' || name === 'SecurityError') {
    return isDesktopApp()
      ? 'Windows не пускает приложение к камере: Параметры → Конфиденциальность и защита → Камера → включи доступ для классических приложений'
      : 'Браузер запретил камеру: нажми на значок слева от адреса сайта и разреши камеру'
  }
  if (name === 'NotReadableError' || name === 'AbortError') return 'Камера занята другой программой (Zoom, OBS, другая вкладка) или не отвечает. Закрой её и попробуй снова'
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return 'Камера не найдена. Подключи её или выбери другую в настройках → Голос и звук'
  return `Проверь, что камера подключена${name ? ` (${name})` : ''}`
}

/**
 * Сменили камеру в настройках, пока она включена, — переключаем на лету: новая дорожка встаёт на место старой
 * у всех собеседников (replaceTrack, без новой договорённости) и в тот же поток — его id знают все, видео не мигает
 */
async function switchCamera() {
  const stream = get().localCamera
  if (!stream || cameraBusy) return
  cameraBusy = true
  const old = stream.getVideoTracks()
  try {
    let next: MediaStream
    try {
      next = await openCamera((text) => chat.toast({ title: 'Камера', text }))
    } catch (err) {
      // Некоторые камеры не открываются, пока занята другая, — отпускаем старую и пробуем ещё раз
      if (mediaDenied(err)) throw err
      old.forEach((t) => t.stop())
      next = await openCamera((text) => chat.toast({ title: 'Камера', text }))
    }
    const track = next.getVideoTracks()[0]
    if (get().localCamera !== stream || !track) return next.getTracks().forEach((t) => t.stop())
    await Promise.all([...peers.values()].flatMap((peer) => peer.cameraSenders.filter((s) => s.track?.kind !== 'audio').map((s) => s.replaceTrack(track).catch(() => {}))))
    for (const t of old) {
      stream.removeTrack(t)
      t.stop()
    }
    stream.addTrack(track)
    watchCameraEnd(stream)
    set((s) => ({ cameraRev: s.cameraRev + 1 }))
  } catch (err) {
    // Новую не открыть, а старую, может, уже отпустили — выключаем камеру совсем, чтобы у всех не висел чёрный квадрат
    chat.toast({ title: 'Камера не переключилась', text: cameraProblem(err) })
    if (get().localCamera === stream && stream.getVideoTracks().every((t) => t.readyState === 'ended')) {
      cameraBusy = false
      void toggleCamera()
    }
  } finally {
    cameraBusy = false
  }
}

export async function toggleScreen() {
  const { localScreen, localPreview } = get()
  if (localScreen) {
    localScreen.getTracks().forEach((t) => t.stop())
    localPreview?.getTracks().forEach((t) => t.stop())
    for (const peer of peers.values()) {
      dropSenders(peer, peer.screenSenders)
      peer.screenSenders = []
    }
    set({ localScreen: null, localPreview: null })
    sendState({ screen: false, screenStream: null })
    return
  }
  if (!navigator.mediaDevices?.getDisplayMedia) {
    chat.toast({ title: 'Демонстрация экрана недоступна', text: 'Этот браузер так не умеет — попробуй Chrome или Edge на компьютере' })
    return
  }
  if (screenBusy) return
  if (!videoAllowed()) return chat.toast(NO_VIDEO)
  screenBusy = true
  const asked = performance.now()
  try {
    // Звук системы — без звука самого Nuntius: иначе собеседники услышали бы себя с задержкой
    const options = {
      video: screenConstraints(),
      audio: { restrictOwnAudio: true, suppressLocalAudioPlayback: false },
      systemAudio: 'include',
    } as DisplayMediaStreamOptions
    const stream = await askMedia('screen', () => navigator.mediaDevices.getDisplayMedia(options))
    if (!get().roomId || get().localScreen) return stream.getTracks().forEach((t) => t.stop())
    applyScreenMode(stream)
    set({ localScreen: stream, localPreview: makePreview(stream) })
    sendState({ screen: true, screenStream: stream.id })
    for (const peer of peers.values()) addScreenTracks(peer, stream)
    tuneScreenSenders()
    // «Прекратить доступ» в панели браузера
    stream.getVideoTracks()[0]?.addEventListener('ended', () => get().localScreen === stream && void toggleScreen())
  } catch (err) {
    // Передумал в окне выбора экрана — это не ошибка. А вот отказ «системой» (macOS не дала записывать экран)
    // или мгновенный, без окна выбора, — значит, не пускают: объясняем, где разрешить
    const bySystem = err instanceof DOMException && /system/i.test(err.message)
    if (mediaDenied(err) && !isDesktopApp() && (bySystem || performance.now() - asked < 400)) {
      showMediaHelp('screen', {
        retry: async () => {
          await toggleScreen()
          return Boolean(get().localScreen)
        },
      })
    }
  } finally {
    screenBusy = false
  }
}

/**
 * Своя плитка показывает не сам захват (рисовать 1080p 30 к/с ради окошка — лишняя работа процессору и видеокарте),
 * а его лёгкую копию: та же картинка, но не больше 360p и 5 к/с. Копия живёт, пока идёт демонстрация.
 * Не получилось (старый браузер) — плитка покажет сам захват, как раньше
 */
function makePreview(stream: MediaStream): MediaStream | null {
  const track = stream.getVideoTracks()[0]
  if (!track) return null
  try {
    const clone = track.clone()
    void clone.applyConstraints({ height: { max: 360 }, frameRate: { max: 5 } }).catch(() => {})
    return new MediaStream([clone])
  } catch {
    return null
  }
}

/**
 * «Плавно» (motion): когда интернета или процессора не хватает, браузер снижает разрешение и держит кадры —
 * для игр и видео, и через узкий канал (в том числе через наш сервер) не превращается в слайд-шоу.
 * «Чётко» (detail): держит резкость и роняет кадры — для текста и кода
 */
function applyScreenMode(stream: MediaStream | null) {
  const track = stream?.getVideoTracks()[0]
  if (track) track.contentHint = useSettings.getState().screenMode === 'sharp' ? 'detail' : 'motion'
}

/**
 * Сменили качество или кадры посреди демонстрации — захват перестраивается на лету, потолки у зрителей тоже.
 * Вниз (меньше, реже) браузер умеет сразу; вверх источник не вырастет — выше, чем открыли, станет при следующем запуске
 */
async function applyScreenQuality() {
  const track = get().localScreen?.getVideoTracks()[0]
  if (track) await track.applyConstraints(screenConstraints()).catch(() => {})
  tuneScreenSenders()
}

/** Модерация голоса на сервере: заглушить / снять заглушение / отключить человека (нужны права в канале) */
export function moderateVoice(userId: string, action: 'mute' | 'unmute' | 'disconnect'): Promise<boolean> {
  return new Promise((resolve) => {
    if (!socket?.connected) {
      chat.toast({ title: 'Не получилось', text: 'Нет связи с сервером' })
      return resolve(false)
    }
    socket.timeout(5000).emit('voice:moderate', { userId, action }, (err: Error | null, res: { ok?: boolean; error?: string }) => {
      if (err || !res?.ok) {
        chat.toast({ title: 'Не получилось', text: res?.error ?? 'Сервер не ответил' })
        return resolve(false)
      }
      resolve(true)
    })
  })
}

export function setUserVolume(userId: string, volume: number) {
  set((s) => ({ volumes: { ...s.volumes, [userId]: volume } }))
  saveVolumes()
  applyVolumes()
}

export function toggleLocalMute(userId: string) {
  set((s) => ({ localMutes: { ...s.localMutes, [userId]: !s.localMutes[userId] } }))
  saveVolumes()
  applyVolumes()
}

/** Громкость звука демонстрации экрана человека — отдельно от его микрофона */
export function setScreenVolume(userId: string, volume: number) {
  set((s) => ({ screenVolumes: { ...s.screenVolumes, [userId]: volume } }))
  saveVolumes()
  applyVolumes()
}

export function toggleScreenMute(userId: string) {
  set((s) => ({ screenMutes: { ...s.screenMutes, [userId]: !s.screenMutes[userId] } }))
  saveVolumes()
  applyVolumes()
}

function saveVolumes() {
  try {
    const { volumes, localMutes, screenVolumes, screenMutes } = get()
    localStorage.setItem(VOLUMES_KEY, JSON.stringify({ volumes, localMutes, screenVolumes, screenMutes }))
  } catch {
    // нет доступа к хранилищу — не страшно
  }
}

/** Открыть демонстрацию человека крупно (метка «в эфире» в списке канала) — сцена комнаты сделает это сама */
export function watchScreen(roomId: string, userId: string) {
  set({ watch: { roomId, userId } })
}

export const clearWatch = () => get().watch && set({ watch: null })

/** Системные уведомления о входящих звонках — закрываем, когда звонок уже не актуален */
const ringNotes = new Map<string, Notification>()

function closeRingNote(roomId: string) {
  ringNotes.get(roomId)?.close()
  ringNotes.delete(roomId)
}

export function acceptCall(roomId: string) {
  closeRingNote(roomId)
  ui.closeOverlays()
  chat.setView({ kind: 'dm', dmId: roomId })
  void joinVoice(roomId)
}

export function declineCall(roomId: string) {
  closeRingNote(roomId)
  socket?.emit('call:decline', { roomId })
  set((s) => ({ incoming: s.incoming.filter((c) => c.roomId !== roomId) }))
}

export const selfVoiceLevel = () => selfLevel

// ============ связь с сокетом ============

export function initVoice(rooms: Record<string, VoiceMember[]>, rings: { roomId: string; from: string }[]) {
  set({ rooms, incoming: rings })
}

export function resetVoice() {
  if (get().roomId) teardown()
  set({ ...IDLE, rooms: {}, incoming: [], watch: null })
}

export function attachVoice(s: Socket) {
  socket = s
  let connectedBefore = false

  s.on('connect', () => {
    // Связь восстановилась (или впервые появилась, пока мы входили) — заходим в голос заново
    const roomId = get().roomId
    if (roomId && (connectedBefore || get().status === 'connecting')) rejoin(roomId)
    connectedBefore = true
  })

  s.on('voice:room', ({ roomId, members }: { roomId: string; members: VoiceMember[] }) => {
    const wasMuted = selfServerMuted()
    const before = get().rooms[roomId]
    set((st) => {
      const rooms = { ...st.rooms }
      if (members.length) rooms[roomId] = members
      else delete rooms[roomId]
      return { rooms }
    })
    if (roomId !== get().roomId) return
    // Модератор заглушил или снял заглушение — «ворота» микрофона закрываются сразу, без нашего участия
    const nowMuted = selfServerMuted()
    if (nowMuted !== wasMuted && members.some((m) => m.userId === meId())) {
      applyGate()
      tone(nowMuted ? 'mute' : 'unmute')
      const guild = guildOfChannel(useChat.getState().guilds, roomId)
      if (nowMuted && guild && !can(guild, 'SPEAK', roomId)) chat.toast({ title: 'Только слушать', text: 'В этом канале у тебя нет права говорить' })
      else if (nowMuted) chat.toast({ title: 'Тебя заглушили', text: 'Модератор выключил тебе микрофон на сервере' })
      else chat.toast({ title: 'Можно говорить', text: 'Заглушение на сервере снято' })
    }
    // Кто выключил экран или камеру — забываем его поток сразу: дорожка после replaceTrack(null) у него не «кончается»,
    // и без этого мёртвый поток (и звук его демонстрации) жили бы в памяти до конца звонка
    for (const was of before ?? []) {
      const now = members.find((m) => m.userId === was.userId)
      if (was.screenStream && now?.screenStream !== was.screenStream) {
        forgetStream(was.screenStream)
        const peer = peers.get(was.userId)
        if (peer) {
          dropRemoteAudio(peer.screenAudio)
          peer.screenAudio = undefined
        }
      }
      if (was.cameraStream && now?.cameraStream !== was.cameraStream) forgetStream(was.cameraStream)
    }
    // Кто ушёл или перезашёл — закрываем старое соединение (новое предложит сам)
    for (const peer of [...peers.values()]) {
      const m = members.find((x) => x.userId === peer.userId)
      if (!m || (peer.joinedAt && m.joinedAt !== peer.joinedAt)) {
        if (!m) tone('leave-other')
        closePeer(peer.userId)
      } else if (!peer.joinedAt) {
        peer.joinedAt = m.joinedAt
      }
    }
    const known = new Set([meId(), ...peers.keys()])
    if (get().status === 'connected' && members.some((m) => !known.has(m.userId))) tone('join-other')
    // кто-то включил экран, а сцены с его плиткой у нас нет (текстовый канал) — скажем ему не кодировать для нас
    scheduleWatch(300)
  })

  s.on('voice:signal', onSignal)
  s.on('voice:watch', onWatch)

  s.on('voice:kicked', ({ reason }: { reason: string }) => {
    const wasIn = get().roomId
    teardown()
    // Ушёл сам (вышел с сервера, удалил канал) — говорить «тебя отключили» незачем
    if (reason === 'left' || !wasIn) return
    if (reason === 'disconnected') return chat.toast({ title: 'Голос отключён', text: 'Модератор отключил тебя от голоса' })
    const text =
      reason === 'moved'
        ? 'Ты подключился к голосу в другой вкладке'
        : reason === 'deleted'
          ? 'Канал или группу удалили'
          : 'Тебя убрали с сервера или из группы — или закрыли доступ к каналу'
    chat.toast({ title: 'Голос отключён', text })
  })

  s.on('call:ring', ({ roomId, from }: { roomId: string; from: string }) => {
    if (get().roomId === roomId) return
    set((st) => ({ incoming: [...st.incoming.filter((c) => c.roomId !== roomId), { roomId, from }] }))
    const caller = useChat.getState().users[from]
    if (useChat.getState().me?.status !== 'dnd') {
      closeRingNote(roomId)
      const note = desktopNotify(caller?.displayName ?? 'Звонок', 'звонит тебе в Nuntius', () => {
        // Пока уведомление висело, звонок мог закончиться — тогда просто открываем переписку
        if (get().incoming.some((c) => c.roomId === roomId)) acceptCall(roomId)
        else {
          ui.closeOverlays()
          chat.setView({ kind: 'dm', dmId: roomId })
        }
      })
      if (note) ringNotes.set(roomId, note)
    }
  })

  s.on('call:stop', ({ roomId }: { roomId: string }) => {
    closeRingNote(roomId)
    set((st) => ({ incoming: st.incoming.filter((c) => c.roomId !== roomId) }))
  })

  s.on('call:declined', ({ roomId, userId }: { roomId: string; userId: string }) => {
    if (get().roomId !== roomId) return
    const who = useChat.getState().users[userId]?.displayName ?? 'Собеседник'
    chat.toast({ title: 'Звонок отклонён', text: `${who} сейчас не может ответить` })
    const dm = useChat.getState().dms.find((d) => d.id === roomId)
    // в личке после отказа звонить больше некому — кладём трубку
    if (dm?.kind === 'dm' && (get().rooms[roomId]?.length ?? 0) <= 1) window.setTimeout(() => get().roomId === roomId && leaveVoice(), 1200)
  })

  s.on('call:unanswered', ({ roomId, declined }: { roomId: string; declined?: boolean }) => {
    if (get().roomId !== roomId) return
    set({ calling: null })
    // declined — все отказались: об этом уже сказали тосты «Звонок отклонён»
    if (!declined) chat.toast({ title: 'Никто не ответил', text: 'Можно оставить звонок открытым или положить трубку' })
  })
}

// Сервер, группа или канал пропали из списка — забываем, кто там сидел (иначе при возвращении покажем старое)
useChat.subscribe((s, prev) => {
  if (s.guilds === prev.guilds && s.dms === prev.dms) return
  // Права на видео забрали прямо во время звонка — гасим камеру и экран
  const { roomId: here, localCamera, localScreen } = get()
  if (here && (localCamera || localScreen) && !videoAllowed(here)) {
    if (localCamera) void toggleCamera()
    if (localScreen) void toggleScreen()
    chat.toast(NO_VIDEO)
  }
  const known = new Set([...s.guilds.flatMap((g) => g.channels.map((c) => c.id)), ...s.dms.map((d) => d.id)])
  const { rooms, roomId } = get()
  const stale = Object.keys(rooms).filter((id) => !known.has(id) && id !== roomId)
  if (!stale.length) return
  const next = { ...rooms }
  for (const id of stale) delete next[id]
  set({ rooms: next })
})

// Настройки меняются — движок подстраивается на лету (подписка одна на всё время работы вкладки)
useSettings.subscribe((s, prev) => {
  if (s.muted !== prev.muted || s.deafened !== prev.deafened) {
    sendState({ muted: s.muted || get().noMic, deafened: s.deafened })
    if (get().roomId) tone(s.muted || s.deafened ? 'mute' : 'unmute')
  }
  if (
    s.inputDeviceId !== prev.inputDeviceId ||
    s.noiseSuppression !== prev.noiseSuppression ||
    s.echoCancellation !== prev.echoCancellation ||
    s.autoGain !== prev.autoGain
  ) {
    if (s.noiseSuppression !== prev.noiseSuppression) denoiseWarned = false
    if (get().roomId) void acquireMic()
  }
  if (s.outputDeviceId !== prev.outputDeviceId) void applySink()
  if (s.screenMode !== prev.screenMode) {
    applyScreenMode(get().localScreen)
    tuneScreenSenders()
  }
  if (s.screenQuality !== prev.screenQuality || s.screenFps !== prev.screenFps) void applyScreenQuality()
  if (s.cameraDeviceId !== prev.cameraDeviceId && get().localCamera) void switchCamera()
  // Переключили «через сервер» посреди звонка — соединения со всеми строим заново (как после обрыва):
  // перезапуск ICE на старом соединении оставлял прямой путь. Экран, камера и микрофон остаются
  if (s.forceRelay !== prev.forceRelay) {
    const roomId = get().roomId
    if (roomId && get().status === 'connected') rejoin(roomId)
  }
  applyGate()
  applyVolumes()
  updateCalling()
  updateRingtone()
})

/** Человек печатает — буква «м» (V) должна попасть в текст, а не включить микрофон */
const typingInto = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || target.tagName === 'TEXTAREA' || (target.tagName === 'INPUT' && (target as HTMLInputElement).type !== 'range' && (target as HTMLInputElement).type !== 'checkbox'))

// «Нажми и говори»: клавиша из настроек (работает, пока окно Nuntius активно и курсор не в поле ввода)
window.addEventListener('keydown', (e) => {
  if (e.code !== useSettings.getState().pttKey || e.repeat || useSettings.getState().inputMode !== 'ptt' || !get().roomId || typingInto(e.target)) return
  pttDown = true
  applyGate()
})
window.addEventListener('keyup', (e) => {
  if (e.code !== useSettings.getState().pttKey || !pttDown) return
  pttDown = false
  applyGate()
})
window.addEventListener('blur', () => {
  if (!pttDown) return
  pttDown = false
  applyGate()
})
