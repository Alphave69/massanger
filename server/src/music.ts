import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { resolve as resolvePath } from 'node:path'
import type { Express, Response } from 'express'
import type { Server, Socket } from 'socket.io'
import { isPublicUrl } from './publicUrl.js'
import { RateLimiter, waitText } from './ratelimit.js'
import { on, reply } from './safe.js'
import * as store from './store.js'
import { UPLOAD_DIR } from './uploads.js'
import { isYandexLink, yandexAudio, yandexList, yandexListPath, yandexReady, yandexSearch, yandexTrack, yandexTrackId, type AudioFile, type YandexTrack } from './yandexMusic.js'

/**
 * Музыка в голосе: «радио» комнаты.
 *
 * Музыка идёт не через WebRTC, а обычным HTTP-потоком: на комнату один ffmpeg перекодирует дорожку в MP3
 * в темпе воспроизведения, сервер раздаёт одни и те же байты всем слушателям, а приложение играет их
 * в общий звук звонка. Так серверу не нужен WebRTC, а кодирование одно на всех.
 *
 * Что можно включить: ссылку (YouTube и всё, что понимает yt-dlp, или прямую ссылку на файл),
 * название (ищем на YouTube) и аудио/видео, загруженное в Nuntius (ссылка /files/…).
 * Если в .env есть ключ Яндекс Музыки — ещё и её: ссылки на песни, и поиск по названию идёт сначала там (yandexMusic.ts).
 * Нужны ffmpeg и yt-dlp на сервере (их ставит deploy/update.sh); без yt-dlp работают только прямые ссылки и файлы.
 */

export interface MusicTrack {
  id: string
  title: string
  /** Страница, откуда дорожка (для ссылки в интерфейсе); у загруженных файлов — null */
  url: string | null
  /** Кто добавил */
  by: string
  /** Длительность в секундах; null — неизвестна (прямой эфир, прямая ссылка) */
  duration: number | null
}

interface Track extends MusicTrack {
  /** Откуда читает ffmpeg: адрес потока или путь к загруженному файлу */
  src: string
  local: boolean
  headers?: Record<string, string>
  /** Песня с Яндекс Музыки: её скачиваем целиком прямо перед игрой и отдаём ffmpeg на вход (src пустой) */
  yandexId?: string
}

interface Playing {
  track: Track
  /** Случайный ключ потока: его знают только те, кто сидит в комнате (приходит в music:state) */
  key: string
  proc: ChildProcess
  startedAt: number
  listeners: Set<Response>
  /** С какой секунды песни начали (после паузы — не с нуля) */
  offset: number
  /** Скачанный файл (Яндекс) — чтобы после паузы продолжить без повторного скачивания */
  audio?: AudioFile
}

/** Песня на паузе: ffmpeg остановлен, помним место */
interface Paused {
  track: Track
  position: number
  audio?: AudioFile
}

interface Room {
  queue: Track[]
  now: Playing | null
  /** Следующая песня скачивается с Яндекса — вот-вот заиграет */
  loading: { track: Track; controller: AbortController } | null
  paused: Paused | null
  failures: number
  idle?: NodeJS.Timeout
  resumeOnJoin?: boolean
}

const MAX_QUEUE = 100
const YANDEX_DENIED = 'Яндекс Музыку могут включать владелец Nuntius, его друзья и администраторы приложения'
/** Сколько комнат играет одновременно: на сервере одно ядро, а каждая комната — свой ffmpeg */
const MAX_ROOMS = 3
/** Слушатель не успевает забирать поток (очень медленная сеть) — отключаем, он подключится заново уже «вживую» */
const MAX_BACKLOG = 512 * 1024
const RESOLVE_TIMEOUT = 45_000
/** Поиск ссылки — это запуск yt-dlp (до сотни мегабайт памяти), поэтому по одному и не слишком часто */
const MAX_PENDING = 4
const playLimit = new RateLimiter(10, 60_000)
/**
 * HTTP-прокси для музыки (MUSIC_PROXY=http://адрес:порт в .env) — если с сервера YouTube не открывается.
 * Через него идут и yt-dlp, и ffmpeg: ссылка на звук привязана к адресу, с которого её получили
 */
const PROXY = process.env.MUSIC_PROXY?.trim()

// ============ что за ссылка ============

interface YtInfo {
  title?: unknown
  duration?: unknown
  url?: unknown
  webpage_url?: unknown
  http_headers?: unknown
}

/** yt-dlp запускаем строго по одному: каждый — отдельный Python на сотню мегабайт */
let ytChain: Promise<unknown> = Promise.resolve()
let ytPending = 0

function ytdlp(target: string): Promise<YtInfo> {
  const run = () =>
    new Promise<YtInfo>((done, failed) => {
      execFile(
        'yt-dlp',
        [
          '--dump-json',
          '--no-playlist',
          '--playlist-items',
          '1',
          '--no-warnings',
          '--no-cache-dir',
          '--socket-timeout',
          '15',
          '--format',
          'bestaudio/best',
          // YouTube без движка JavaScript почти ничего не отдаёт — даём yt-dlp тот же Node, на котором работаем сами
          '--js-runtimes',
          `node:${process.execPath}`,
          ...(PROXY ? ['--proxy', PROXY] : []),
          '--',
          target,
        ],
        { windowsHide: true, timeout: RESOLVE_TIMEOUT, killSignal: 'SIGKILL', maxBuffer: 32 * 1024 * 1024 },
        (err, stdout) => {
          if (err) return failed(err)
          try {
            done(JSON.parse(stdout.split('\n')[0]) as YtInfo)
          } catch (e) {
            failed(e)
          }
        },
      )
    })
  ytPending++
  const job = ytChain.then(run).finally(() => ytPending--)
  ytChain = job.catch(() => {})
  return job
}

/** Ошибку чужой программы — в одну строку: в журнале сервера её ищут по слову music (grep) */
const oneLine = (text: string) => text.trim().replace(/\s*\n\s*/g, ' | ')

const MEDIA_KINDS = new Set<store.UploadKind>(['audio', 'video'])

/** Найти, что играть: одну песню или сразу несколько (альбом, плейлист). Строка — текст ошибки для человека */
async function resolveTracks(query: string, by: string): Promise<Track[] | string> {
  if (isYandexLink(query) && yandexReady) {
    if (!store.canUseYandex(by)) return YANDEX_DENIED
    const path = yandexListPath(query)
    if (path) {
      try {
        const owner = store.findUser(by)
        const list = await yandexList(path, Boolean(owner && store.isAppOwner(owner)))
        if (!list.length) return 'В этом альбоме или плейлисте нет доступных песен (или плейлист закрытый)'
        return list.map((t) => ({ id: randomUUID(), by, title: t.title, url: t.url, duration: t.duration, src: '', local: false, yandexId: t.id }))
      } catch (err) {
        console.error('music: яндекс:', oneLine(String((err as Error).message)))
        return 'Яндекс Музыка не открыла этот альбом или плейлист'
      }
    }
  }
  const one = await resolveTrack(query, by)
  return typeof one === 'string' ? one : [one]
}

async function resolveTrack(query: string, by: string): Promise<Track | string> {
  const base = { id: randomUUID(), by }

  // Файл, загруженный в Nuntius: читаем прямо с диска. Тип проверен по содержимому ещё при загрузке
  const own = /\/files\/([0-9a-f]{32})\.[a-z0-9]{1,8}(?:[?#]|$)/.exec(query)
  if (own) {
    const upload = store.findUpload(own[1])
    if (!upload || !store.canAccessUpload(upload, by)) return 'Файл недоступен — проверь, что у тебя есть доступ к чату'
    if (!MEDIA_KINDS.has(upload.kind)) return 'Это не аудио и не видео'
    return { ...base, title: upload.name, url: null, duration: null, src: resolvePath(UPLOAD_DIR, `${upload.id}.${upload.ext}`), local: true }
  }

  const fromYandex = (t: YandexTrack): Track => ({ ...base, title: t.title, url: t.url, duration: t.duration, src: '', local: false, yandexId: t.id })
  if (isYandexLink(query)) {
    const id = yandexTrackId(query)
    if (!id) return 'С Яндекс Музыки включаются ссылки на песню, альбом или плейлист: «Поделиться» → «Скопировать ссылку»'
    if (!yandexReady) return 'Яндекс Музыка на этом сервере не подключена'
    try {
      const found = await yandexTrack(id)
      return found ? fromYandex(found) : 'Такой песни на Яндекс Музыке нет или она недоступна'
    } catch (err) {
      console.error('music: яндекс:', oneLine(String((err as Error).message)))
      return 'Яндекс Музыка не ответила — попробуй ещё раз'
    }
  }

  const isLink = /^https?:\/\//i.test(query)
  if (isLink && !(await isPublicUrl(query))) return 'Такую ссылку включить нельзя'
  // Название — сначала на Яндекс Музыке (если подключена); не нашлось или не ответила — ищем на YouTube
  if (!isLink && yandexReady && store.canUseYandex(by)) {
    try {
      const found = await yandexSearch(query)
      if (found) return fromYandex(found)
    } catch (err) {
      console.error('music: яндекс:', oneLine(String((err as Error).message)))
    }
  }
  if (ytPending >= MAX_PENDING) return 'Сервер ещё ищет прошлые песни — попробуй через несколько секунд'

  let info: YtInfo
  try {
    info = await ytdlp(isLink ? query : `ytsearch1:${query}`)
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
    // err.message от execFile содержит всю команду, включая адрес и пароль прокси.
    if (!missing) console.error('music: yt-dlp, код завершения:', (err as NodeJS.ErrnoException).code ?? 'ошибка')
    // yt-dlp не установлен — прямую ссылку на файл ffmpeg прочитает и сам
    if (missing && isLink) {
      const name = decodeURIComponent(new URL(query).pathname.split('/').pop() ?? '').slice(0, 200)
      return { ...base, title: name || new URL(query).hostname, url: query, duration: null, src: query, local: false }
    }
    if (missing) return 'Поиск по названию на этом сервере не настроен — вставь прямую ссылку на файл'
    return isLink ? 'Не получилось открыть эту ссылку' : 'Ничего не нашлось'
  }

  const src = typeof info.url === 'string' ? info.url : ''
  if (!(await isPublicUrl(src))) return isLink ? 'Не получилось открыть эту ссылку' : 'Ничего не нашлось'
  const headers: Record<string, string> = {}
  if (info.http_headers && typeof info.http_headers === 'object') {
    for (const [k, v] of Object.entries(info.http_headers)) {
      if (typeof v === 'string' && /^[\w-]+$/.test(k)) headers[k] = v.replace(/[\r\n]/g, '')
    }
  }
  const page = typeof info.webpage_url === 'string' && /^https?:\/\//i.test(info.webpage_url) ? info.webpage_url : isLink ? query : null
  return {
    ...base,
    title: (typeof info.title === 'string' && info.title.trim().slice(0, 200)) || 'Без названия',
    url: page,
    duration: typeof info.duration === 'number' && info.duration > 0 ? Math.round(info.duration) : null,
    src,
    local: false,
    headers,
  }
}

function ffmpegArgs(track: Track, seek: number, audio?: AudioFile): string[] {
  // после паузы начинаем не с нуля
  const from = seek > 0 ? ['-ss', seek.toFixed(2)] : []
  const input = audio
    ? ['-f', 'mp3', ...from, '-re', '-i', audio.path]
    : track.local
      ? [...from, '-re', '-i', track.src]
      : [
        // только сеть: плейлист (HLS) с чужого сайта не сможет сослаться на файлы сервера
        '-protocol_whitelist',
        'http,https,tcp,tls,crypto,httpproxy',
        ...(PROXY ? ['-http_proxy', PROXY] : []),
        '-reconnect',
        '1',
        '-reconnect_streamed',
        '1',
        '-reconnect_delay_max',
        '5',
        ...(track.headers && Object.keys(track.headers).length
          ? ['-headers', Object.entries(track.headers).map(([k, v]) => `${k}: ${v}\r\n`).join('')]
          : []),
        ...from,
        '-re',
        '-i',
        track.src,
      ]
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-nostdin',
    ...input,
    '-vn',
    '-sn',
    '-dn',
    '-map',
    '0:a:0',
    '-ac',
    '2',
    '-ar',
    '48000',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '160k',
    // без заголовков в начале: слушатель подключается посреди потока, и MP3 это переживает
    '-write_xing',
    '0',
    '-id3v2_version',
    '0',
    '-f',
    'mp3',
    'pipe:1',
  ]
}

interface VoiceInfo {
  roomOf: (userId: string) => string | undefined
  canSpeak: (userId: string) => boolean
}

export function createMusic(io: Server, voice: VoiceInfo, idleMs = 60_000) {
  const rooms = new Map<string, Room>()
  const streams = new Map<string, Playing>()

  const publicTrack = ({ id, title, url, by, duration }: Track): MusicTrack => ({ id, title, url, by, duration })

  function view(roomId: string) {
    const room = rooms.get(roomId)
    const p = room?.now
    const held = room?.paused
    return {
      roomId,
      // position — сколько секунд песни уже сыграло (часы у клиента могут идти иначе, чем у сервера); на паузе потока нет (key: null)
      now: p
        ? { ...publicTrack(p.track), key: p.key, position: p.offset + (Date.now() - p.startedAt) / 1000, paused: false }
        : held
          ? { ...publicTrack(held.track), key: null, position: held.position, paused: true }
          : null,
      queue: room?.queue.map(publicTrack) ?? [],
    }
  }

  const emit = (roomId: string) => io.to(`voice:${roomId}`).emit('music:state', view(roomId))
  const problem = (roomId: string, text: string) => io.to(`voice:${roomId}`).emit('music:error', { text })

  const cleanup = new Set<Promise<void>>()
  function dispose(file?: AudioFile) {
    if (!file) return
    const job = file.dispose().catch(() => { console.error('music: не удалось убрать временный файл') })
    cleanup.add(job)
    void job.finally(() => cleanup.delete(job))
  }

  function cancelLoad(room: Room) {
    room.loading?.controller.abort()
    room.loading = null
  }

  // Закрываем старый поток до запуска следующего. Его запоздалый close не продвинет очередь повторно.
  function detach(room: Room, hold = false) {
    const p = room.now
    if (!p) return
    room.now = null
    streams.delete(p.key)
    for (const res of p.listeners) res.end()
    p.listeners.clear()
    p.proc.kill('SIGKILL')
    if (!hold) dispose(p.audio)
  }

  function stop(roomId: string) {
    const room = rooms.get(roomId)
    if (!room) return
    rooms.delete(roomId)
    clearTimeout(room.idle)
    cancelLoad(room)
    dispose(room.paused?.audio)
    detach(room)
    emit(roomId)
  }

  function togglePause(roomId: string): boolean {
    const room = rooms.get(roomId)
    if (!room) return false
    if (room.paused) {
      const { track, audio, position } = room.paused
      room.paused = null
      if (track.yandexId && !store.canUseYandex(track.by)) {
        dispose(audio)
        next(roomId)
      } else start(roomId, room, track, audio, position)
      return true
    }
    const p = room.now
    if (!p) return false
    room.paused = { track: p.track, audio: p.audio, position: p.offset + (Date.now() - p.startedAt) / 1000 }
    detach(room, true)
    emit(roomId)
    return true
  }

  // При обрыве связи не проигрываем очередь в пустую комнату. Ручная пауза остаётся паузой.
  function empty(roomId: string, disconnected: boolean) {
    const room = rooms.get(roomId)
    if (!room || !disconnected) return stop(roomId)
    if (room.idle) return
    room.idle = setTimeout(() => {
      if (rooms.get(roomId) === room) stop(roomId)
    }, idleMs)
    room.idle.unref()
    if (room.loading) {
      room.queue.unshift(room.loading.track)
      cancelLoad(room)
    }
    if (room.now) room.resumeOnJoin = togglePause(roomId)
  }

  function failed(roomId: string, room: Room, track: Track) {
    room.failures++
    if (room.failures >= 3 || !room.queue.length) {
      problem(roomId, room.failures === 1 ? 'Не получилось включить «' + track.title + '»' :
        'Не удалось включить несколько песен подряд. Очередь остановлена, проверь источник музыки.')
      return stop(roomId)
    }
    next(roomId)
  }

  function next(roomId: string) {
    const room = rooms.get(roomId)
    if (!room || room.idle) return
    // Права могли отозвать, пока песня ждала в очереди.
    let track = room.queue.shift()
    while (track?.yandexId && !store.canUseYandex(track.by)) track = room.queue.shift()
    if (!track) return stop(roomId)
    if (!track.yandexId) return start(roomId, room, track)
    const loading = room.loading = { track, controller: new AbortController() }
    emit(roomId)
    yandexAudio(track.yandexId, loading.controller.signal).then(
      (audio) => {
        if (room.loading !== loading) return dispose(audio)
        room.loading = null
        if (!store.canUseYandex(loading.track.by)) {
          dispose(audio)
          return next(roomId)
        }
        start(roomId, room, loading.track, audio)
      },
      (err) => {
        if (room.loading !== loading) return
        room.loading = null
        console.error('music: Яндекс не ответил:', oneLine(String((err as Error).message)))
        failed(roomId, room, loading.track)
      },
    )
  }

  function start(roomId: string, room: Room, track: Track, audio?: AudioFile, offset = 0) {
    const proc = spawn('ffmpeg', ffmpegArgs(track, offset, audio), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const playing: Playing = { track, key: randomBytes(16).toString('hex'), proc, startedAt: Date.now(), listeners: new Set(), offset, audio }
    room.now = playing
    streams.set(playing.key, playing)

    let started = false
    proc.stdout!.on('data', (chunk: Buffer) => {
      if (room.now !== playing) return
      if (!started) {
        started = true
        room.failures = 0
        playing.startedAt = Date.now()
      }
      for (const res of playing.listeners) {
        if (res.writableLength > MAX_BACKLOG) res.destroy()
        else res.write(chunk)
      }
    })
    // stderr может содержать URL с паролем прокси. В журнал отправляем только код завершения.
    proc.stderr!.resume()

    let finished = false
    const finish = (missing: boolean) => {
      if (finished) return
      finished = true
      streams.delete(playing.key)
      for (const res of playing.listeners) res.end()
      // комнату уже остановили (stop) — дальше не играем
      if (room.now !== playing) return
      room.now = null
      dispose(playing.audio)
      if (missing) {
        console.error('music: ffmpeg не установлен — музыка не работает (sudo apt-get install -y ffmpeg)')
        problem(roomId, 'Музыка на этом сервере не настроена')
        return stop(roomId)
      }
      if (!started) {
        console.error('music: ffmpeg не запустил поток, код завершения:', proc.exitCode)
        return failed(roomId, room, track)
      }
      next(roomId)
    }
    proc.on('error', (err: NodeJS.ErrnoException) => finish(err.code === 'ENOENT'))
    proc.on('close', () => finish(false))
    emit(roomId)
  }

  async function play(userId: string, roomId: string, query: string): Promise<{ ok: true; title: string; queued: boolean } | { error: string }> {
    const wait = playLimit.retryAfter(userId)
    if (wait) return { error: `Слишком часто — попробуй ${waitText(wait)}` }
    playLimit.hit(userId)
    if ((rooms.get(roomId)?.queue.length ?? 0) >= MAX_QUEUE) return { error: `В очереди уже ${MAX_QUEUE} песен — дождись, пока часть сыграет` }

    const found = await resolveTracks(query, userId)
    if (typeof found === 'string') return { error: found }
    if (found.some((track) => track.yandexId) && !store.canUseYandex(userId)) return { error: YANDEX_DENIED }
    // пока искали, человек мог выйти из голоса или его заглушили
    if (voice.roomOf(userId) !== roomId || !voice.canSpeak(userId)) return { error: 'Ты уже не в этом голосовом канале' }

    let room = rooms.get(roomId)
    if (!room) {
      if (rooms.size >= MAX_ROOMS) return { error: 'Музыка сейчас играет в других каналах, сервер больше не потянет — попробуй позже' }
      rooms.set(roomId, (room = { queue: [], now: null, loading: null, paused: null, failures: 0 }))
    }
    // альбом или плейлист — сколько влезет в очередь
    const tracks = found.slice(0, MAX_QUEUE - room.queue.length)
    if (!tracks.length) return { error: `В очереди уже ${MAX_QUEUE} песен — дождись, пока часть сыграет` }
    room.queue.push(...tracks)
    const queued = room.now !== null || room.loading !== null || room.paused !== null
    if (queued) emit(roomId)
    else next(roomId)
    return { ok: true, title: tracks.length > 1 ? `${tracks[0].title} и ещё ${tracks.length - 1}` : tracks[0].title, queued }
  }

  /** В какой комнате человек может управлять музыкой; строка — почему нельзя */
  function roomFor(userId: string, manage = false): { roomId: string } | { error: string } {
    const roomId = voice.roomOf(userId)
    if (!roomId) return { error: 'Сначала зайди в голосовой канал' }
    if (!voice.canSpeak(userId)) return { error: 'В этом канале тебе нельзя говорить — и музыку включать тоже' }
    const room = rooms.get(roomId)
    if (manage && room && !store.canUseYandex(userId) &&
      (room.now?.track.yandexId || room.paused?.track.yandexId || room.loading || room.queue.some((t) => t.yandexId))) {
      return { error: YANDEX_DENIED }
    }
    return { roomId }
  }

  function attach(socket: Socket, userId: string) {
    on(socket, 'music:play', (payload: { query?: unknown }, ack?: unknown) => {
      const answer = reply(ack)
      const where = roomFor(userId)
      if ('error' in where) return answer(where)
      const query = typeof payload?.query === 'string' ? payload.query.trim().slice(0, 500) : ''
      if (!query) return answer({ error: 'Вставь ссылку или напиши название песни' })
      play(userId, where.roomId, query).then(answer, (err) => {
        console.error('music: play:', err)
        answer({ error: 'Не получилось включить' })
      })
    })

    on(socket, 'music:skip', (_payload: unknown, ack?: unknown) => {
      const answer = reply(ack)
      const where = roomFor(userId, true)
      if ('error' in where) return answer(where)
      const room = rooms.get(where.roomId)
      if (!room || (!room.now && !room.paused && !room.loading)) return answer({ error: 'Сейчас ничего не играет' })
      if (room.paused) {
        dispose(room.paused.audio)
        room.paused = null
      }
      cancelLoad(room)
      detach(room)
      next(where.roomId)
      answer({ ok: true })
    })

    on(socket, 'music:pause', (_payload: unknown, ack?: unknown) => {
      const answer = reply(ack)
      const where = roomFor(userId, true)
      if ('error' in where) return answer(where)
      answer(togglePause(where.roomId) ? { ok: true } : { error: 'Сейчас ничего не играет' })
    })

    on(socket, 'music:stop', (_payload: unknown, ack?: unknown) => {
      const answer = reply(ack)
      const where = roomFor(userId, true)
      if ('error' in where) return answer(where)
      stop(where.roomId)
      answer({ ok: true })
    })
  }

  function registerRoutes(app: Express) {
    // Поток дорожки. Ключ случайный и живёт одну песню — отдельный вход не нужен (тег <audio> его и не пришлёт)
    app.get('/api/music/stream/:key', (req, res) => {
      const playing = streams.get(String(req.params.key))
      if (!playing) return void res.status(404).end()
      res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store' })
      res.flushHeaders()
      playing.listeners.add(res)
      res.on('close', () => playing.listeners.delete(res))
    })
  }

  return {
    attach,
    registerRoutes,
    /** Человек зашёл в комнату — рассказать его вкладке, что тут играет (и что ничего: после обрыва связи у него могла остаться прежняя песня) */
    sendState(socket: Socket, roomId: string) {
      const room = rooms.get(roomId)
      if (room?.idle) {
        clearTimeout(room.idle)
        room.idle = undefined
        const resume = room.resumeOnJoin
        room.resumeOnJoin = false
        if (resume && room.paused) togglePause(roomId)
        else if (!room.paused && !room.now && !room.loading) next(roomId)
      }
      socket.emit('music:state', view(roomId))
    },
    empty,
    /** Сервер останавливается */
    async stopAll() {
      for (const roomId of [...rooms.keys()]) stop(roomId)
      await Promise.all(cleanup)
    },
  }
}
