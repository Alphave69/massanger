import type { Express, Request, Response } from 'express'

/**
 * Приложение для Windows — с нашего сайта: /download/Nuntius-Setup.exe, /download/Nuntius-Portable.exe,
 * а установленные приложения берут отсюда же latest.yml («паспорт» новой версии) и обновление.
 *
 * Файлы собирает .github/workflows/desktop.yml и кладёт в релиз GitHub (RELEASES_TAG). Репозиторий может быть
 * закрытым — тогда серверу нужен токен только на чтение: RELEASES_TOKEN в server/.env. Сами файлы сервер не
 * раздаёт: отвечает перенаправлением на временную ссылку GitHub, так что ни трафик, ни диск VPS не тратятся.
 */

const REPO = process.env.RELEASES_REPO || 'Alphave69/massanger'
const TAG = process.env.RELEASES_TAG || 'desktop-latest'
const TOKEN = process.env.RELEASES_TOKEN || ''

/** Что можно скачать — остальное в релизе (если появится) наружу не отдаём */
const FILES = new Set(['Nuntius-Setup.exe', 'Nuntius-Portable.exe', 'Nuntius-Setup.exe.blockmap', 'latest.yml'])

interface Asset {
  name: string
  url: string // API-адрес файла: с токеном отвечает перенаправлением на временную ссылку
  browser_download_url: string // прямая ссылка — работает только у открытого репозитория
}

// список файлов релиза помним минуту: и GitHub не дёргаем на каждое скачивание, и новая сборка видна быстро
const LIST_MS = 60_000
let list: { at: number; assets: Asset[] } | null = null
let loading: Promise<Asset[]> | null = null
let lastError = 0

const headers = (accept: string): Record<string, string> => ({
  Accept: accept,
  'User-Agent': 'nuntius-server',
  'X-GitHub-Api-Version': '2022-11-28',
  ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
})

async function assets(): Promise<Asset[]> {
  if (list && Date.now() - list.at < LIST_MS) return list.assets
  // несколько скачиваний сразу — один запрос к GitHub
  loading ??= (async () => {
    try {
      const res = await fetch(`https://api.github.com/repos/${REPO}/releases/tags/${encodeURIComponent(TAG)}`, {
        headers: headers('application/vnd.github+json'),
        signal: AbortSignal.timeout(8000),
      })
      if (!res.ok) throw new Error(`GitHub: релиз ${REPO}@${TAG} — ${res.status}${res.status === 404 && !TOKEN ? ' (закрытый репозиторий? нужен RELEASES_TOKEN)' : ''}`)
      const data = (await res.json()) as { assets?: Asset[] }
      list = { at: Date.now(), assets: data.assets ?? [] }
      return list.assets
    } finally {
      loading = null
    }
  })()
  return loading
}

/** Куда отправить скачивающего: временная ссылка GitHub (закрытый репозиторий) или прямая (открытый) */
async function linkFor(asset: Asset): Promise<string> {
  if (!TOKEN) return asset.browser_download_url
  const res = await fetch(asset.url, { headers: headers('application/octet-stream'), redirect: 'manual', signal: AbortSignal.timeout(8000) })
  const location = res.headers.get('location')
  if (res.status >= 300 && res.status < 400 && location) return location
  throw new Error(`GitHub: файл ${asset.name} — ${res.status}`)
}

function unavailable(res: Response, err: unknown) {
  // в лог — не чаще раза в минуту, чтобы проверка обновлений у всех не засыпала журнал
  if (Date.now() - lastError > 60_000) {
    lastError = Date.now()
    console.error('download:', err instanceof Error ? err.message : err)
  }
  res.status(503).type('text/plain; charset=utf-8').send('Скачивание сейчас недоступно — попробуй чуть позже')
}

async function download(req: Request, res: Response) {
  const name = String(req.params.name)
  const asset = (await assets()).find((a) => a.name === name)
  if (!asset) return void res.status(404).type('text/plain; charset=utf-8').send('Такого файла нет')
  const link = await linkFor(asset)
  res.setHeader('Cache-Control', 'no-store')
  if (name !== 'latest.yml') return res.redirect(302, link)
  // «паспорт» версии маленький — отдаём сами, без перенаправления: приложению так проще, а браузер его не кэширует
  const yml = await fetch(link, { headers: { 'User-Agent': 'nuntius-server' }, signal: AbortSignal.timeout(8000) })
  if (!yml.ok) throw new Error(`GitHub: latest.yml — ${yml.status}`)
  res.type('text/yaml; charset=utf-8').send(await yml.text())
}

/** /download/<файл> — до отдачи клиента: иначе адрес перехватил бы index.html (страница «Скачать» — это /download) */
export function registerDownloadRoutes(app: Express) {
  app.get('/download/:name', (req, res, next) => {
    if (!FILES.has(String(req.params.name))) return next()
    download(req, res).catch((err) => unavailable(res, err))
  })
}
