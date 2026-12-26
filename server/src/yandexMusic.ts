import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pipeline } from 'node:stream/promises'

/**
 * Яндекс Музыка через аккаунт владельца сервера (YANDEX_MUSIC_TOKEN в .env): ссылки на песни и поиск по названию.
 * Доступ неофициальный — тот же, каким ходят приложения Яндекса. Без подписки Плюс Яндекс отдаёт только отрывки.
 */

const TOKEN = process.env.YANDEX_MUSIC_TOKEN?.trim()
const API = 'https://api.music.yandex.net'
/** Ограничиваем и заявленный размер, и фактически полученные байты. */
const MAX_BYTES = 100 * 1024 * 1024

export const yandexReady = Boolean(TOKEN)

export interface YandexTrack {
  id: string
  title: string
  duration: number | null
  url: string
}

export const isYandexLink = (link: string) => /^https?:\/\/music\.yandex\.[a-z]{2,3}\//i.test(link)

/** id песни из ссылки «Поделиться»; null — ссылка не на одну песню (альбом, плейлист, исполнитель) */
export const yandexTrackId = (link: string) => /^https?:\/\/music\.yandex\.[a-z]{2,3}\/(?:album\/\d+\/)?track\/(\d+)/i.exec(link)?.[1] ?? null

/** Запрос к Яндексу с ключом аккаунта. Ключ уходит только на адреса самого Яндекса — что бы ни вернул прошлый ответ */
async function ask(url: string, timeout = 15_000, signal?: AbortSignal): Promise<Response> {
  const { protocol, hostname } = new URL(url)
  if (protocol !== 'https:' || !/\.yandex\.(net|ru)$/.test(hostname)) throw new Error(`не адрес Яндекса: ${hostname}`)
  const res = await fetch(url, {
    headers: { Authorization: `OAuth ${TOKEN}`, 'X-Yandex-Music-Client': 'YandexMusicAndroid/24023621', 'Accept-Language': 'ru' },
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
  })
  if (!res.ok) throw new Error(`Яндекс ответил ${res.status} (${hostname}${res.status === 401 || res.status === 403 ? ' — ключ YANDEX_MUSIC_TOKEN не подходит или устарел' : ''})`)
  return res
}

interface RawTrack {
  id: string | number
  title?: string
  version?: string
  durationMs?: number
  available?: boolean
  artists?: { name?: string }[]
  albums?: { id?: number }[]
}

/** «Исполнитель — Название (версия)» и ссылка на страницу песни */
export function describeTrack(t: RawTrack): YandexTrack {
  const artists = (t.artists ?? []).map((a) => a.name).filter(Boolean).join(', ')
  const name = `${t.title || 'Без названия'}${t.version ? ` (${t.version})` : ''}`
  const album = t.albums?.[0]?.id
  return {
    id: String(t.id),
    title: (artists ? `${artists} — ${name}` : name).slice(0, 200),
    duration: t.durationMs ? Math.round(t.durationMs / 1000) : null,
    url: `https://music.yandex.ru/${album ? `album/${album}/` : ''}track/${t.id}`,
  }
}

export async function yandexTrack(id: string): Promise<YandexTrack | null> {
  const body = (await (await ask(`${API}/tracks/${id}`)).json()) as { result?: RawTrack[] }
  const t = body.result?.[0]
  return t && t.available !== false ? describeTrack(t) : null
}

/** Ссылка на альбом или плейлист → адрес в API Яндекса; null — это не они */
export function yandexListPath(link: string): string | null {
  const m = /^https?:\/\/music\.yandex\.[a-z]{2,3}\/(?:album\/(\d+)|users\/([\w-][\w.-]{0,127})\/playlists\/(\d+)|playlists\/([\w-][\w.-]{0,127}))\/?(?:[?#]|$)/i.exec(link)
  if (!m) return null
  if (m[1]) return `/albums/${m[1]}/with-tracks`
  return m[2] ? `/users/${m[2]}/playlists/${m[3]}?rich-tracks=true` : `/playlist/${m[4]}?rich-tracks=true`
}

/** Песни альбома или плейлиста по порядку (недоступные пропускаем) */
export async function yandexList(path: string, allowPrivate = false): Promise<YandexTrack[]> {
  const body = (await (await ask(API + path)).json()) as { result?: { visibility?: string; volumes?: RawTrack[][]; tracks?: (RawTrack & { track?: RawTrack })[] } }
  if (!allowPrivate && !path.startsWith('/albums/') && body.result?.visibility !== 'public') return []
  const raw = body.result?.volumes ? body.result.volumes.flat() : (body.result?.tracks ?? []).map((t) => t.track ?? t)
  return raw.filter((t) => t && t.id !== undefined && t.title && t.available !== false).map(describeTrack)
}

/** Первая подходящая песня по названию */
export async function yandexSearch(text: string): Promise<YandexTrack | null> {
  const body = (await (await ask(`${API}/search?type=track&page=0&nocorrect=false&text=${encodeURIComponent(text)}`)).json()) as {
    result?: { tracks?: { results?: RawTrack[] } }
  }
  const t = body.result?.tracks?.results?.find((x) => x.available !== false)
  return t ? describeTrack(t) : null
}

interface Variant {
  codec?: string
  bitrateInKbps?: number
  preview?: boolean
  downloadInfoUrl?: string
}

/** Что качать: MP3 не ниже 192 кбит/с (всё равно перекодируем в 160), иначе лучшее из того, что есть. Отрывки не берём */
export function pickVariant(list: Variant[]): Variant | undefined {
  const full = list.filter((v) => v.codec === 'mp3' && !v.preview && v.downloadInfoUrl).sort((a, b) => (a.bitrateInKbps ?? 0) - (b.bitrateInKbps ?? 0))
  return full.find((v) => (v.bitrateInKbps ?? 0) >= 192) ?? full.at(-1)
}

/** Ответ «где лежит файл» (JSON или XML — Яндекс отдаёт и так, и так) → прямая ссылка с подписью, как в приложениях Яндекса */
export function directLink(info: string): string {
  const field = (name: string) => {
    const m = new RegExp(`"${name}"\\s*:\\s*"([^"]+)"|<${name}>([^<]+)</${name}>`).exec(info)
    if (!m) throw new Error(`в ответе Яндекса нет поля ${name}`)
    return m[1] ?? m[2]
  }
  const [host, path, ts, s] = [field('host'), field('path'), field('ts'), field('s')]
  const sign = createHash('md5').update(`XGRlBW9FXlekgbPrRHuSiA${path.slice(1)}${s}`).digest('hex')
  return `https://${host}/get-mp3/${sign}/${ts}${path}`
}

/**
 * Скачать песню целиком. Прямая ссылка живёт около минуты, поэтому берём её прямо перед игрой
 * и не читаем «в темпе песни» — иначе обрыв связи посреди дорожки было бы нечем продолжить
 */
export async function yandexAudio(id: string, signal?: AbortSignal): Promise<AudioFile> {
  const list = ((await (await ask(`${API}/tracks/${id}/download-info`, 15_000, signal)).json()) as { result?: Variant[] }).result ?? []
  const variant = pickVariant(list)
  if (!variant) throw new Error(list.some((v) => v.preview) ? 'Яндекс отдаёт только отрывок — на аккаунте нет Плюса или ключ устарел' : 'у песни нет MP3')
  const info = await (await ask(`${variant.downloadInfoUrl}&format=json`, 15_000, signal)).text()
  return saveAudio(await ask(directLink(info), 120_000, signal), signal)
}

export interface AudioFile {
  path: string
  size: number
  dispose: () => Promise<void>
}

/** Частный временный файл на время воспроизведения и паузы. Не попадает в базу и бэкапы. */
export async function saveAudio(res: Response, signal?: AbortSignal, limit = MAX_BYTES): Promise<AudioFile> {
  if (!res.body) throw new Error('пустая запись')
  if (Number(res.headers.get('content-length')) > limit) {
    await res.body.cancel()
    throw new Error('запись слишком длинная')
  }
  const dir = await mkdtemp(join(tmpdir(), 'nuntius-audio-'))
  const path = join(dir, 'audio.mp3')
  const dispose = () => rm(dir, { recursive: true, force: true, maxRetries: 3 })
  let size = 0
  try {
    await pipeline(async function* () {
      for await (const chunk of res.body!) {
        size += chunk.byteLength
        if (size > limit) throw new Error('запись слишком длинная')
        yield chunk
      }
    }, createWriteStream(path, { mode: 0o600, flags: 'wx' }), { signal })
    if (!size) throw new Error('пустая запись')
    return { path, size, dispose }
  } catch (err) {
    await dispose()
    throw err
  }
}
