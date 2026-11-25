import { useEffect, useRef, useState, type CSSProperties, type MouseEvent } from 'react'
import { Fullscreen, HeadphoneOff, Lock, Maximize2, MicOff, Minimize2, MonitorUp, MoreHorizontal, Phone, Video, VolumeX } from 'lucide-react'
import type { VoiceMember } from '../../lib/api'
import type { VideoStat } from '../../lib/voice'
import { plural } from '../../lib/format'
import { can, guildOfChannel } from '../../lib/perms'
import { useIsMobile, useLongPress } from '../../lib/mobile'
import { useChat } from '../../lib/store'
import { clearWatch, joinVoice, setWatchTile, toggleCamera, useVoice } from '../../lib/voice'
import { useVoiceMenu, voiceMenu } from '../../lib/voiceMenu'
import { Avatar } from '../Avatar'
import { VoiceControls } from './VoiceControls'
import { MusicTile } from './MusicModal'
import { useMusic } from '../../lib/music'

const EMPTY: VoiceMember[] = []

/** Чем человек сейчас «светится» в плитке: экраном, камерой или аватаркой */
const showsScreen = (m: VoiceMember) => m.screen
const showsVideo = (m: VoiceMember) => m.screen || m.video

const GAP = 10

/** Самая крупная плитка 16:9, когда n плиток идут по cols в ряд в коробке W×H */
function tileFor(n: number, cols: number, width: number, height: number) {
  const rows = Math.ceil(n / cols)
  const w = Math.max(0, Math.min((width - GAP * (cols - 1)) / cols, ((height - GAP * (rows - 1)) / rows) * (16 / 9)))
  return { cols, w: Math.floor(w), h: Math.floor((w * 9) / 16) }
}

/**
 * Раскладка демонстраций. На обычной, «лежачей» сцене — рядом: две бок о бок, три-четыре по двое, дальше по трое.
 * На «стоячей» (телефон) рядом они вышли бы крошечными — там выбираем, при скольких колонках плитки крупнее всего
 */
function fitTiles(n: number, width: number, height: number) {
  if (height <= width) return tileFor(n, n === 1 ? 1 : n <= 4 ? 2 : n <= 9 ? 3 : 4, width, height)
  let best = tileFor(n, 1, width, height)
  for (let cols = 2; cols <= n; cols++) {
    const next = tileFor(n, cols, width, height)
    if (next.w > best.w) best = next
  }
  return best
}

/** Размер блока на странице (следим за ним: окно тянут, панели открывают) */
function useBoxSize() {
  // ref-колбэк: блок появляется и пропадает вместе с раскладкой — следим за тем, который сейчас на странице
  const [el, ref] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ width: 0, height: 0 })
  useEffect(() => {
    if (!el) return
    const ro = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect
      setSize((s) => (Math.abs(s.width - width) < 1 && Math.abs(s.height - height) < 1 ? s : { width, height }))
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [el])
  return { ref, ...size }
}

/**
 * «Сцена» звонка: по плитке на человека — аватар, камера или его демонстрация экрана прямо в его плитке
 * (камера тогда — окошком в углу). Демонстрации встают рядом и крупно, остальные — полоской под ними;
 * щелчок по плитке — она одна крупно, ещё щелчок — обратно, двойной — во весь экран.
 * variant=channel — на весь экран голосового канала, call — над перепиской в личке/группе.
 */
export function VoiceStage({ roomId, variant }: { roomId: string; variant: 'channel' | 'call' }) {
  const members = useVoice((s) => s.rooms[roomId] ?? EMPTY)
  const myRoom = useVoice((s) => s.roomId)
  const status = useVoice((s) => s.status)
  const calling = useVoice((s) => s.calling === roomId)
  const meId = useChat((s) => s.me!.id)
  // Голосовой канал сервера (в личках и группах — undefined): от него зависят права
  const guild = useChat((s) => guildOfChannel(s.guilds, roomId))
  /** Кого смотрим крупно (id человека) */
  const [focus, setFocus] = useState<string | null>(null)
  /** Плитка, которую развернуть во весь экран, как только она станет крупной (двойной клик) */
  const [fullKey, setFullKey] = useState<string | null>(null)
  // «Смотреть» по метке «в эфире» в списке канала — чью демонстрацию открыть крупно
  const watch = useVoice((s) => (s.watch?.roomId === roomId ? s.watch.userId : null))
  const inRoom = myRoom === roomId
  const mobile = useIsMobile()
  const screensBox = useBoxSize()

  // Пока сервер не подтвердил вход — показываем себя заранее
  const list = inRoom && !members.some((m) => m.userId === meId) ? [...members, placeholder(meId)] : members
  const focused = list.find((m) => m.userId === focus)
  const sharing = list.filter(showsScreen)
  const rest = list.filter((m) => !showsScreen(m))
  // Звонок в личке — сцена низкая и широкая: до трёх плиток в ряд, дальше — в два ряда
  // На телефоне экран узкий — не больше двух в ряд
  // музыка — ещё одна плитка, как участник (только у тех, кто сам сидит в комнате: остальным её не слышно)
  const music = useMusic((s) => Boolean(s.now)) && inRoom
  const gridCount = list.length + (music ? 1 : 0)
  const cols = variant === 'call' ? (mobile ? Math.min(Math.max(gridCount, 1), 2) : gridCount <= 3 ? Math.max(gridCount, 1) : Math.ceil(gridCount / 2)) : undefined
  const fit = sharing.length ? fitTiles(sharing.length, screensBox.width, screensBox.height) : null

  // Крупно смотрели того, кто выключил демонстрацию (и камеры нет) — смотреть больше нечего, возвращаем всех
  const focusAlive = focused ? showsVideo(focused) : true
  useEffect(() => {
    if (focus && !focusAlive) setFocus(null)
  }, [focus, focusAlive])
  // ушёл из комнаты — тоже
  const memberKeys = list.map((m) => m.userId).join('|')
  useEffect(() => {
    if (focus && !memberKeys.split('|').includes(focus)) setFocus(null)
  }, [focus, memberKeys])

  // Пришли по метке «в эфире» — его экран крупно (когда мы в комнате и он показывает)
  const watchSharing = Boolean(watch && list.find((m) => m.userId === watch)?.screen)
  useEffect(() => {
    if (!watch || !inRoom) return
    if (watchSharing) setFocus(watch)
    clearWatch()
  }, [watch, inRoom, watchSharing])

  // Щелчок по крупной плитке сворачивает её не сразу: вдруг это начало двойного щелчка (во весь экран)
  const unfocusTimer = useRef(0)
  useEffect(() => () => window.clearTimeout(unfocusTimer.current), [])
  const toggleFocus = (key: string) => {
    window.clearTimeout(unfocusTimer.current)
    if (focus !== key) return setFocus(key)
    unfocusTimer.current = window.setTimeout(() => setFocus((f) => (f === key ? null : f)), 250)
  }
  const fullscreen = (key: string) => {
    window.clearTimeout(unfocusTimer.current)
    if (document.fullscreenElement) return void document.exitFullscreen().catch(() => {})
    if (!document.fullscreenEnabled) return setFocus(key)
    setFocus(key)
    setFullKey(key)
  }

  if (!inRoom && variant === 'channel') {
    const canConnect = !guild || can(guild, 'CONNECT', roomId)
    const canVideo = !guild || can(guild, 'VIDEO', roomId)
    return (
      <div className="stage stage--lobby">
        <div className="stage__lobby">
          <div className="stage__avatars">
            {members.slice(0, 6).map((m) => (
              <LobbyAvatar key={m.userId} userId={m.userId} />
            ))}
          </div>
          <h3>{members.length ? `Здесь уже ${plural(members.length, ['человек', 'человека', 'человек'])}` : 'В канале пока пусто'}</h3>
          <p>{members.length ? 'Заходи — тебя услышат сразу.' : 'Зайди первым — друзья увидят, что ты тут.'}</p>
          <div className="stage__lobby-actions">
            <button className="btn btn--primary" onClick={() => void joinVoice(roomId)} disabled={!canConnect}>
              <Phone size={16} /> Присоединиться
            </button>
            {/* у .btn обрезается всё, что торчит, — подсказку вешаем на обёртку */}
            <span className="stage__lobby-tip" {...(canConnect && !canVideo ? { 'data-tip': 'Нет прав на видео в этом канале' } : null)}>
              <button
                className="btn btn--outline"
                disabled={!canConnect || !canVideo}
                onClick={async () => {
                  await joinVoice(roomId)
                  if (useVoice.getState().roomId === roomId) void toggleCamera()
                }}
              >
                <Video size={16} /> С камерой
              </button>
            </span>
          </div>
          {!canConnect && (
            <p className="stage__denied">
              <Lock size={14} /> У тебя нет права подключаться к этому каналу — можно только смотреть, кто здесь.
            </p>
          )}
        </div>
      </div>
    )
  }

  const tile = (m: VoiceMember, extra?: Partial<TileProps>) => (
    <Tile key={m.userId} member={m} roomId={roomId} onToggleFocus={() => toggleFocus(m.userId)} onFullscreen={() => fullscreen(m.userId)} {...extra} />
  )
  // крупно: один; остальные — полоской (сначала те, кто показывает экран)
  const stripList = focused ? [...sharing, ...rest].filter((m) => m.userId !== focused.userId) : rest
  const layout = focused ? 'focus' : sharing.length ? 'screens' : 'grid'

  return (
    <div className={`stage stage--${variant}${layout === 'focus' ? ' has-focus' : ''}${layout === 'screens' ? ' has-screens' : ''}`}>
      {status === 'connecting' && inRoom && <div className="stage__status">Подключаемся…</div>}
      {calling && <div className="stage__status stage__status--calling">Звоним…</div>}
      <div className="stage__tiles">
        {layout === 'focus' &&
          focused &&
          tile(focused, {
            focused: true,
            onUnfocus: () => setFocus(null),
            wantFullscreen: fullKey === focused.userId,
            onFullscreenDone: () => setFullKey(null),
          })}
        {layout === 'screens' && (
          <div ref={screensBox.ref} className="stage__screens">
            {/* ряды по cols плиток; неполный последний ряд — по центру */}
            <div
              className="stage__screens-rows"
              style={fit && fit.w > 0 ? ({ '--tw': `${fit.w}px`, '--th': `${fit.h}px`, maxWidth: fit.cols * fit.w + (fit.cols - 1) * GAP } as CSSProperties) : undefined}
            >
              {sharing.map((m) => tile(m))}
            </div>
          </div>
        )}
        {layout === 'grid' ? (
          <div className={`stage__grid stage__grid--${Math.min(gridCount, 9)}`} style={cols ? ({ '--cols': cols } as CSSProperties) : undefined}>
            {list.map((m) => tile(m))}
            {music && <MusicTile />}
          </div>
        ) : (
          (stripList.length > 0 || music) && (
            <div className="stage__strip">
              {stripList.map((m) => tile(m))}
              {music && <MusicTile />}
            </div>
          )
        )}
      </div>
      {inRoom && <VoiceControls compact={variant === 'call'} />}
    </div>
  )
}

const placeholder = (userId: string): VoiceMember => ({
  userId,
  muted: false,
  deafened: false,
  serverMuted: false,
  video: false,
  screen: false,
  cameraStream: null,
  screenStream: null,
  joinedAt: 0,
})

function LobbyAvatar({ userId }: { userId: string }) {
  const user = useChat((s) => s.users[userId])
  return user ? <Avatar user={user} size={56} /> : null
}

interface TileProps {
  member: VoiceMember
  roomId: string
  focused?: boolean
  /** Щелчок по плитке: крупно ↔ обратно */
  onToggleFocus: () => void
  /** «Свернуть» кнопкой — сразу */
  onUnfocus?: () => void
  /** Двойной щелчок и кнопка: во весь экран (и обратно) */
  onFullscreen: () => void
  /** Крупная плитка должна развернуться во весь экран (попросили двойным щелчком) */
  wantFullscreen?: boolean
  onFullscreenDone?: () => void
}

/** По кнопкам, ползункам и ссылкам на плитке щелчок не значит «крупно» */
const isControl = (t: EventTarget | null) => t instanceof Element && Boolean(t.closest('button, input, a'))

const PATH_LABEL: Record<string, string> = { direct: 'напрямую', 'relay-udp': 'через сервер', 'relay-tcp': 'через сервер (TCP)' }
const LIMIT_LABEL: Record<string, string> = { bandwidth: 'не хватает интернета', cpu: 'не хватает процессора' }
const CODEC_LABEL: Record<string, string> = { H264: 'H.264', VP8: 'VP8', VP9: 'VP9', AV1: 'AV1' }

/** «H.264 · аппаратно» — чем кодируется/декодируется и где: на видеокарте или процессором */
const codecLabel = (v: VideoStat) =>
  v.codec ? ` · ${CODEC_LABEL[v.codec] ?? v.codec}${v.hardware === true ? ' · аппаратно' : v.hardware === false ? ' · программно' : ''}` : ''

/**
 * Сколько реально идёт демонстрация: кадры, размер, скорость и путь (напрямую или через наш сервер).
 * Свой экран — по самому медленному зрителю и во что упирается кодировщик
 */
function ScreenStats({ userId, isMe }: { userId: string; isMe: boolean }) {
  const text = useVoice((s) => {
    if (isMe) {
      const outs = Object.values(s.links).filter((l) => l.screenOut)
      if (!outs.length) return null
      const worst = outs.reduce((a, b) => (b.screenOut!.fps < a.screenOut!.fps ? b : a))
      const o = worst.screenOut!
      const relayed = outs.some((l) => l.path?.startsWith('relay'))
      const limit = LIMIT_LABEL[o.limit]
      return `отдаю ${o.fps} к/с · ${o.height}p · ${(o.kbps / 1000).toFixed(1)} Мбит/с${codecLabel(o)}${relayed ? ' · через сервер' : ''}${limit ? ` · ${limit}` : ''}`
    }
    const link = s.links[userId]
    const i = link?.screenIn
    if (!i) return null
    return `${i.fps} к/с · ${i.height}p · ${(i.kbps / 1000).toFixed(1)} Мбит/с${codecLabel(i)}${link.path ? ` · ${PATH_LABEL[link.path]}` : ''}`
  })
  if (!text) return null
  return <span className="tile__stats">{text}</span>
}

function Tile({ member, roomId, focused, onToggleFocus, onUnfocus, onFullscreen, wantFullscreen, onFullscreenDone }: TileProps) {
  const meId = useChat((s) => s.me!.id)
  const isMe = member.userId === meId
  const user = useChat((s) => s.users[member.userId])
  const speaking = useVoice((s) => Boolean(s.speaking[member.userId]))
  const sharing = member.screen
  // своя демонстрация — лёгкой копией (до 360p, 5 к/с): полный захват в своей плитке — лишняя работа процессору
  const screen = useVoice((s) => (!sharing ? null : isMe ? (s.localPreview ?? s.localScreen) : (s.remoteStreams[member.screenStream ?? ''] ?? null)))
  const camera = useVoice((s) => (!member.video ? null : isMe ? s.localCamera : (s.remoteStreams[member.cameraStream ?? ''] ?? null)))
  // своя камера, переключённая на лету (та же MediaStream с новой дорожкой), — видео надо перезапустить
  const rev = useVoice((s) => (isMe ? s.cameraRev : 0))
  const peerState = useVoice((s) => (isMe ? 'connected' : s.peerStates[member.userId]))
  const voiceMuted = useVoice((s) => Boolean(s.localMutes[member.userId]))
  const screenMuted = useVoice((s) => sharing && Boolean(s.screenMutes[member.userId]))
  const menuOpen = useVoiceMenu((s) => s.menu?.userId === member.userId && s.menu.roomId === roomId)
  const name = user?.displayName ?? '…'
  const tileRef = useRef<HTMLDivElement>(null)
  /** Главное в плитке: экран, если показывает, иначе камера */
  const main = sharing ? screen : camera

  // Двойной щелчок по плитке из сетки: она стала крупной — теперь во весь экран (жест пользователя ещё действует)
  useEffect(() => {
    if (!wantFullscreen) return
    onFullscreenDone?.()
    void tileRef.current?.requestFullscreen?.().catch(() => {})
  }, [wantFullscreen, onFullscreenDone])

  // Чужая демонстрация: сообщаем человеку, какого размера его плитка у нас (в полоске хватит 360p, крупно — всё),
  // а когда плитка пропадает (другая раскладка, ушли в текстовый канал) — что картинка нам сейчас не нужна
  const userId = member.userId
  useEffect(() => {
    const el = tileRef.current
    if (isMe || !sharing || !el) return
    let level: 'full' | 'small' | null = null
    const report = () => {
      // В пикселях экрана (на ретине плитка 150px показывает 300 строк). Полоска (110px) и мелкая сетка — «мелко»,
      // одиночная плитка даже в окне 1280×800 (~320px) — «крупно». С запасом в обе стороны, чтобы не дёргаться на границе
      const px = el.clientHeight * (window.devicePixelRatio || 1)
      const next = px < (level === 'small' ? 330 : 290) ? 'small' : 'full'
      if (next !== level) setWatchTile(userId, (level = next))
    }
    report()
    const ro = new ResizeObserver(report)
    ro.observe(el)
    return () => {
      ro.disconnect()
      setWatchTile(userId, null)
    }
  }, [isMe, sharing, userId])

  // Правый клик и долгое нажатие пальцем — меню человека (громкость голоса и экрана, профиль, модерация)
  const openMenu = (x: number, y: number) => voiceMenu.open(member.userId, roomId, { kind: 'point', x, y })
  const press = useLongPress(openMenu)
  /** Во весь экран меню не видно (оно живёт поверх страницы) — сначала выходим, потом открываем */
  const afterFullscreen = (open: () => void) => {
    if (!document.fullscreenElement) return open()
    document.addEventListener('fullscreenchange', () => window.setTimeout(open, 150), { once: true })
    void document.exitFullscreen().catch(() => {})
  }
  const onContextMenu = (e: MouseEvent) => {
    press.cancel()
    e.preventDefault()
    if (press.justFired()) return
    if (!document.fullscreenElement) return openMenu(e.clientX, e.clientY)
    // из полноэкранного — у середины плитки, когда она вернётся на место
    afterFullscreen(() => {
      const r = tileRef.current?.getBoundingClientRect()
      if (r) openMenu(r.left + r.width / 2, r.top + r.height / 2)
    })
  }

  const canFullscreen = document.fullscreenEnabled && (focused || Boolean(main))
  // крупно смотреть есть что, только если есть картинка (или вот-вот будет — демонстрация уже идёт)
  const canFocus = focused || sharing || Boolean(main)
  const toggleFullscreen = () => (document.fullscreenElement ? void document.exitFullscreen().catch(() => {}) : onFullscreen())

  return (
    <div
      ref={tileRef}
      className={`tile${speaking ? ' is-speaking' : ''}${sharing ? ' tile--screen' : ''}${focused ? ' tile--focused' : ''}${menuOpen ? ' is-menu' : ''}`}
      data-tile={member.userId}
      {...press.handlers}
      onClick={(e) => {
        // второй щелчок двойного — не «крупно/обратно», а во весь экран (это сделает onDoubleClick)
        if (e.detail > 1 || isControl(e.target) || document.fullscreenElement || !canFocus) return
        onToggleFocus()
      }}
      onDoubleClick={(e) => !isControl(e.target) && toggleFullscreen()}
      onContextMenu={onContextMenu}
    >
      {main ? (
        <VideoView stream={main} rev={sharing ? 0 : rev} mirrored={isMe && !sharing} contain={sharing || Boolean(focused)} />
      ) : (
        <div className="tile__face">
          {user && <Avatar user={user} size={focused ? 112 : 72} />}
          {sharing && <span className="tile__wait">Ждём картинку…</span>}
        </div>
      )}
      {/* показывает экран и включил камеру — камера окошком в углу (у себя её не рисуем: экономим процессор, кнопка камеры и так горит) */}
      {sharing && camera && !isMe && (
        <div className="tile__pip">
          <VideoView stream={camera} rev={rev} mirrored={isMe} contain={false} />
        </div>
      )}
      {sharing && screen && <ScreenStats userId={member.userId} isMe={isMe} />}
      <div className="tile__label">
        {sharing && (
          <span className="tile__live" data-tip={isMe ? 'Ты показываешь экран' : 'Показывает экран'}>
            <MonitorUp size={13} /> экран
          </span>
        )}
        <span className="truncate">{isMe ? `${name} (ты)` : name}</span>
        {member.serverMuted && (
          <span className="tile__srv" data-tip="Заглушён на сервере">
            <MicOff size={14} />
          </span>
        )}
        {member.muted && !member.serverMuted && <MicOff size={14} />}
        {member.deafened && <HeadphoneOff size={14} />}
        {voiceMuted && (
          <span className="tile__tag">
            <VolumeX size={12} /> заглушён
          </span>
        )}
        {screenMuted && (
          <span className="tile__tag">
            <VolumeX size={12} /> экран без звука
          </span>
        )}
      </div>
      {!isMe && peerState && peerState !== 'connected' && <span className="tile__state">{peerState === 'failed' ? 'нет связи' : 'подключаемся…'}</span>}
      <div className="tile__tools">
        {/* то же меню, что по правому клику, — чтобы его было видно */}
        <button
          className={`tile__tool${menuOpen ? ' is-active' : ''}`}
          data-vmenu-trigger
          onClick={(e) => {
            const btn = e.currentTarget
            if (menuOpen) voiceMenu.close()
            else afterFullscreen(() => voiceMenu.openAt(member.userId, roomId, btn))
          }}
          data-tip={isMe ? 'Ещё' : 'Громкость и ещё'}
          aria-label="Действия с участником"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
        >
          <MoreHorizontal size={16} />
        </button>
        {canFullscreen && (
          <button className="tile__tool" onClick={toggleFullscreen} data-tip="Во весь экран" aria-label="Во весь экран">
            <Fullscreen size={15} />
          </button>
        )}
        {canFocus && (
          <button
            className="tile__tool"
            onClick={focused ? onUnfocus : onToggleFocus}
            data-tip={focused ? 'Свернуть' : 'Крупно'}
            aria-label={focused ? 'Свернуть' : 'Крупно'}
          >
            {focused ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
          </button>
        )}
      </div>
    </div>
  )
}

function VideoView({ stream, rev = 0, mirrored, contain }: { stream: MediaStream; rev?: number; mirrored: boolean; contain: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    // rev сменился — дорожку в потоке заменили: переподключаем, чтобы видео точно взяло новую
    el.srcObject = stream
    void el.play().catch(() => {})
    // Плитка ушла (другая раскладка, вышли из звонка) — отвязываем поток сразу, а не ждём сборщика мусора
    return () => {
      el.pause()
      el.srcObject = null
    }
  }, [stream, rev])
  // Звук идёт через WebAudio, у видео он всегда выключен
  return <video ref={ref} className={`tile__video${mirrored ? ' is-mirrored' : ''}${contain ? ' is-contain' : ''}`} autoPlay playsInline muted />
}
