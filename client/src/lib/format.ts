import { useSettings } from './settings'

// Формат времени — из «Внешнего вида»: 24 или 12 часов, с секундами или без
let timeFmtKey = ''
let timeFmtCache: Intl.DateTimeFormat | null = null
function timeFmt() {
  const { clock24, clockSeconds } = useSettings.getState()
  const key = `${clock24}${clockSeconds}`
  if (!timeFmtCache || key !== timeFmtKey) {
    timeFmtKey = key
    timeFmtCache = clock24
      ? new Intl.DateTimeFormat('ru-RU', { hour: '2-digit', minute: '2-digit', second: clockSeconds ? '2-digit' : undefined })
      : new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', second: clockSeconds ? '2-digit' : undefined, hour12: true })
  }
  return timeFmtCache
}
const dateFmt = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' })
const shortDateFmt = new Intl.DateTimeFormat('ru-RU', { day: '2-digit', month: '2-digit', year: 'numeric' })

const startOfDay = (ts: number) => {
  const d = new Date(ts)
  d.setHours(0, 0, 0, 0)
  return d.getTime()
}

export const sameDay = (a: number, b: number) => startOfDay(a) === startOfDay(b)

export const formatTime = (ts: number) => timeFmt().format(ts)

export function formatStamp(ts: number) {
  const days = Math.round((startOfDay(Date.now()) - startOfDay(ts)) / 86_400_000)
  if (days === 0) return `Сегодня в ${formatTime(ts)}`
  if (days === 1) return `Вчера в ${formatTime(ts)}`
  return `${shortDateFmt.format(ts)} ${formatTime(ts)}`
}

export const formatDay = (ts: number) => dateFmt.format(ts)

export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

// Детерминированный оттенок серого для аватарки — контрастные пары.
// Чуть холодные и без чистого белого/чёрного: на графите не слепят и не проваливаются
const SHADES = [
  { bg: '#e9edf2', fg: '#13171d', dark: false },
  { bg: '#c7ced8', fg: '#13171d', dark: false },
  { bg: '#8f99a8', fg: '#0f1318', dark: false },
  { bg: '#353c48', fg: '#f1f4f8', dark: true },
  { bg: '#171b22', fg: '#eef2f6', dark: true },
]

export function shadeFor(id: string) {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return SHADES[Math.abs(h) % SHADES.length]
}

export const formatSince = (ts: number) => dateFmt.format(ts)

const pluralRules = new Intl.PluralRules('ru')

/** «1 участник», «3 участника», «5 участников» — forms: [один, несколько, много] */
export function plural(n: number, [one, few, many]: [string, string, string]) {
  const form = pluralRules.select(n)
  return `${n} ${form === 'one' ? one : form === 'few' ? few : many}`
}

export const MEMBERS: [string, string, string] = ['участник', 'участника', 'участников']
