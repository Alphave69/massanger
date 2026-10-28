#!/usr/bin/env node
// Claude HUD — локальный сервер без зависимостей.
//   POST /hook   — сюда шлют события хуки Claude Code (сразу отвечаем 200 {})
//   GET  /stream — Server-Sent Events: сначала последние события, потом живые
//   GET  /       — страница public/index.html
// Запуск: node server.js               — в этом окне (порт 4317, другой: PORT=4318 или --port=4318)
//         node server.js --background  — в фоне без окна (если ещё не запущен), лог в hud.log
//         node server.js --stop        — остановить фоновый

'use strict'

const http = require('node:http')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const { spawn } = require('node:child_process')

const portArg = process.argv.find((a) => a.startsWith('--port='))
const PORT = Number(portArg && portArg.slice(7)) || Number(process.env.PORT) || 4317
// только этот компьютер: хуки и браузер — локальные (см. listen внизу)
const HOST = process.env.HOST || ''
const PAGE = path.join(__dirname, 'public', 'index.html')

const KEEP = 300 // сколько последних событий помним и отдаём новому клиенту
const MAX_BODY = 8 * 1024 * 1024 // больше — не разбираем (Read большого файла и т. п.)
const MAX_STRING = 2000 // длинные строки в событии обрезаем: странице хватит начала
const MAX_ITEMS = 20

// после перезапуска сервера номера событий начинаются заново — по этому id страница это поймёт
const BOOT = crypto.randomBytes(4).toString('hex')
let seq = 0
const backlog = []
const clients = new Set()

// ---------- разбор события ----------

const lines = (s) => (typeof s === 'string' && s.length ? s.split(/\r?\n/) : [])

/** Сколько строк ушло и пришло: без общих строк в начале и в конце */
function lineDiff(oldStr, newStr) {
  const a = lines(oldStr)
  const b = lines(newStr)
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--
    endB--
  }
  return { plus: endB - start, minus: endA - start }
}

/** +N/−M для правок файлов — считаем по полным строкам, до обрезки */
function diffOf(ev) {
  const input = ev.tool_input
  if (!input || typeof input !== 'object') return null
  switch (ev.tool_name) {
    case 'Edit':
      return lineDiff(input.old_string, input.new_string)
    case 'MultiEdit': {
      const sum = { plus: 0, minus: 0 }
      for (const e of Array.isArray(input.edits) ? input.edits : []) {
        const d = lineDiff(e && e.old_string, e && e.new_string)
        sum.plus += d.plus
        sum.minus += d.minus
      }
      return sum
    }
    case 'Write':
      return { plus: lines(input.content).length, minus: 0 }
    case 'NotebookEdit':
      return { plus: lines(input.new_source).length, minus: 0 }
    default:
      return null
  }
}

/** Копия без огромных кусков: строки обрезаны, массивы и вложенность ограничены */
function slim(value, depth = 0) {
  if (typeof value === 'string') {
    return value.length > MAX_STRING ? value.slice(0, MAX_STRING) + `… [+${value.length - MAX_STRING}]` : value
  }
  if (value === null || typeof value !== 'object') return value
  if (depth >= 4) return Array.isArray(value) ? `[${value.length}]` : '{…}'
  if (Array.isArray(value)) {
    const out = value.slice(0, MAX_ITEMS).map((v) => slim(v, depth + 1))
    if (value.length > MAX_ITEMS) out.push(`… +${value.length - MAX_ITEMS}`)
    return out
  }
  const out = {}
  for (const [k, v] of Object.entries(value)) out[k] = slim(v, depth + 1)
  return out
}

function accept(raw) {
  let ev
  try {
    ev = JSON.parse(raw)
  } catch {
    return
  }
  if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return
  // ответ инструмента (содержимое прочитанного файла и т. п.) странице не нужен целиком
  const diff = diffOf(ev)
  const event = slim(ev)
  event._id = ++seq
  event._ts = Date.now()
  if (diff) event._diff = diff

  backlog.push(event)
  if (backlog.length > KEEP) backlog.shift()
  const frame = sse(event)
  for (const res of clients) res.write(frame)
}

const sse = (event) => `id: ${event._id}\ndata: ${JSON.stringify(event)}\n\n`

// ---------- маршруты ----------

function onHook(req, res) {
  // отвечаем сразу, не дожидаясь разбора: хук не должен тормозить Claude Code
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end('{}')
  const chunks = []
  let size = 0
  req.on('data', (chunk) => {
    size += chunk.length
    if (size <= MAX_BODY) chunks.push(chunk)
  })
  req.on('end', () => {
    if (size > MAX_BODY) return console.warn(`hud: событие на ${size} байт пропущено — больше ${MAX_BODY}`)
    setImmediate(accept, Buffer.concat(chunks).toString('utf8'))
  })
  req.on('error', () => {})
}

function onStream(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  })
  // переподключение того же сервера — только то, чего клиент ещё не видел
  const sameBoot = new URL(req.url, 'http://x').searchParams.get('boot') === BOOT
  const lastId = sameBoot ? Number(req.headers['last-event-id']) || 0 : 0
  res.write(`retry: 2000\nevent: hello\ndata: ${JSON.stringify({ boot: BOOT, keep: KEEP })}\n\n`)
  for (const event of backlog) if (event._id > lastId) res.write(sse(event))
  clients.add(res)
  req.on('close', () => clients.delete(res))
}

function onPage(res) {
  fs.readFile(PAGE, (err, html) => {
    if (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' })
      return res.end('Нет public/index.html')
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-cache' })
    res.end(html)
  })
}

// ---------- остановка ----------
// Остановить сервер может только тот, кто прочитал токен из файла (то есть node server.js --stop на этом
// компьютере). Чужой сайт в браузере тоже может слать запросы на localhost, но токена он не знает
const TOKEN_FILE = path.join(os.tmpdir(), `claude-hud-${PORT}.token`)
const TOKEN = crypto.randomBytes(16).toString('hex')

function onShutdown(req, res) {
  const got = Buffer.from(String(req.headers['x-hud-token'] || ''))
  const want = Buffer.from(TOKEN)
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
    return res.end('forbidden')
  }
  res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end('bye', () => process.exit(0))
}

function forgetToken() {
  try {
    if (fs.readFileSync(TOKEN_FILE, 'utf8').trim() === TOKEN) fs.unlinkSync(TOKEN_FILE)
  } catch {
    // файла уже нет
  }
}

function route(req, res) {
  const { pathname } = new URL(req.url, 'http://x')
  if (req.method === 'POST' && pathname === '/hook') return onHook(req, res)
  if (req.method === 'GET' && pathname === '/stream') return onStream(req, res)
  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) return onPage(res)
  if (req.method === 'POST' && pathname === '/shutdown') return onShutdown(req, res)
  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' })
  res.end('not found')
}

// комментарий раз в 15 с — чтобы соединение не считали мёртвым
setInterval(() => {
  for (const res of clients) res.write(': ping\n\n')
}, 15_000).unref()

/**
 * «localhost» на Windows часто сначала означает IPv6 (::1), поэтому без HOST слушаем оба адреса этого
 * компьютера — и в сеть наружу не торчим
 */
function listen(host, required) {
  const server = http.createServer(route)
  // SSE-соединения живут долго: не даём Node обрывать их по таймауту
  server.requestTimeout = 0
  server.headersTimeout = 10_000
  server.on('error', (err) => {
    if (!required) return // IPv6 выключен — хватит и 127.0.0.1
    if (err.code === 'EADDRINUSE') {
      console.error(`hud: порт ${PORT} занят — уже запущен? Другой порт: PORT=4318 node server.js`)
      process.exit(1)
    }
    throw err
  })
  server.listen(PORT, host, () => {
    if (!required) return
    fs.writeFileSync(TOKEN_FILE, TOKEN, { mode: 0o600 })
    process.on('exit', forgetToken)
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => process.exit(0))
    console.log(`Claude HUD → http://localhost:${PORT}   (демо: http://localhost:${PORT}/?demo=1)   ${new Date().toLocaleString('ru-RU')}`)
  })
}

function serve() {
  if (HOST) listen(HOST, true)
  else {
    listen('127.0.0.1', true)
    listen('::1', false)
  }
}

// ---------- фон и остановка из командной строки ----------

const base = `http://127.0.0.1:${PORT}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

/** На порту отвечает именно Claude HUD (а не какая-то другая программа) */
async function running() {
  try {
    const res = await fetch(base + '/', { signal: AbortSignal.timeout(1000) })
    return res.ok && (await res.text()).includes('<title>Claude HUD</title>')
  } catch {
    return false
  }
}

async function background() {
  if (await running()) return console.log(`Claude HUD уже работает → http://localhost:${PORT}`)
  const logFile = path.join(__dirname, 'hud.log')
  try {
    // лог не копим бесконечно
    if (fs.statSync(logFile).size > 1024 * 1024) fs.truncateSync(logFile, 0)
  } catch {
    // лога ещё нет
  }
  const log = fs.openSync(logFile, 'a')
  // windowsHide — без консольного окна; detached — живёт и после того, как это окно закроется
  const child = spawn(process.execPath, [__filename, `--port=${PORT}`], {
    cwd: __dirname,
    detached: true,
    windowsHide: true,
    stdio: ['ignore', log, log],
  })
  child.unref()
  for (let i = 0; i < 30; i++) {
    await sleep(200)
    if (await running()) return console.log(`Claude HUD запущен в фоне → http://localhost:${PORT}`)
  }
  console.error(`Claude HUD не запустился — подробности в ${logFile}`)
  process.exitCode = 1
}

async function stop() {
  let token = ''
  try {
    token = fs.readFileSync(TOKEN_FILE, 'utf8').trim()
  } catch {
    // файла нет — значит, не запущен
  }
  if (token) {
    try {
      const res = await fetch(base + '/shutdown', { method: 'POST', headers: { 'x-hud-token': token }, signal: AbortSignal.timeout(2000) })
      if (res.ok) {
        for (let i = 0; i < 10 && (await running()); i++) await sleep(100)
        return console.log('Claude HUD остановлен')
      }
    } catch {
      // сервер уже не отвечает
    }
  }
  console.log(
    (await running())
      ? 'Claude HUD работает, но остановить его отсюда не вышло — закрой его окно или завершь «Node.js» в Диспетчере задач'
      : 'Claude HUD не запущен',
  )
}

if (process.argv.includes('--background')) background()
else if (process.argv.includes('--stop')) stop()
else serve()
