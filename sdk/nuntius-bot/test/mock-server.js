// Маленький поддельный сервер Nuntius для тестов: HTTP /api/bot/v1 + Socket.IO /bot.
import { createServer } from 'node:http'
import { Server } from 'socket.io'

export const TOKEN = 'nbt_bot-1.c2VjcmV0LXNlY3JldC1zZWNyZXQ'
export const BOT_USER = { id: 'bot-1', username: 'testbot', displayName: 'Тестбот', bot: true }

/**
 * @param {object} [opts]
 * @param {(req: { method: string, path: string, query: URLSearchParams, body: any, headers: import('node:http').IncomingHttpHeaders }) => any} [opts.handle]
 *   свой ответ: { status, body, headers, delay } или undefined — ответ по умолчанию
 * @param {boolean} [opts.gateway] поднимать ли /bot (по умолчанию да)
 * @param {(token: string) => boolean} [opts.acceptGateway]
 */
export async function startMock(opts = {}) {
  /** @type {Array<{ method: string, path: string, query: URLSearchParams, body: any, headers: any, at: number }>} */
  const requests = []
  let active = 0
  let maxActive = 0
  const http = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://x')
    if (!url.pathname.startsWith('/api/bot/v1')) return // socket.io обрабатывает сам
    const chunks = []
    for await (const c of req) chunks.push(c)
    const text = Buffer.concat(chunks).toString('utf8')
    const entry = {
      method: req.method ?? 'GET',
      path: url.pathname.slice('/api/bot/v1'.length),
      query: url.searchParams,
      body: text ? JSON.parse(text) : undefined,
      headers: req.headers,
      at: Date.now(),
    }
    requests.push(entry)
    active++
    maxActive = Math.max(maxActive, active)
    try {
      let out = opts.handle?.(entry)
      if (out instanceof Promise) out = await out
      if (out === undefined) out = defaultHandle(entry)
      if (out.delay) await new Promise((r) => setTimeout(r, out.delay))
      const status = out.status ?? 200
      res.writeHead(status, { 'Content-Type': 'application/json', ...(out.headers ?? {}) })
      res.end(out.body === undefined ? '' : JSON.stringify(out.body))
    } finally {
      active--
    }
  })
  const io = new Server(http)
  const bots = io.of('/bot')
  bots.use((socket, next) => {
    const token = socket.handshake.auth?.token
    const ok = opts.acceptGateway ? opts.acceptGateway(token) : token === TOKEN
    if (typeof ok === 'string') return next(new Error(ok))
    if (!ok) return next(new Error('unauthorized'))
    next()
  })
  /** @type {import('socket.io').Socket[]} */
  const sockets = []
  bots.on('connection', (socket) => {
    sockets.push(socket)
    socket.emit('ready', { user: BOT_USER, guilds: [{ id: 'g1', name: 'Тест' }] })
  })
  await new Promise((r) => http.listen(0, '127.0.0.1', r))
  const port = /** @type {import('node:net').AddressInfo} */ (http.address()).port
  return {
    url: `http://127.0.0.1:${port}`,
    port,
    requests,
    get maxActive() {
      return maxActive
    },
    resetMaxActive() {
      maxActive = 0
    },
    io,
    bots,
    sockets,
    /** последний подключённый бот */
    get socket() {
      return sockets[sockets.length - 1]
    },
    /** ждать запрос, подходящий под условие */
    async waitFor(pred, ms = 3000) {
      const until = Date.now() + ms
      for (;;) {
        const found = requests.find(pred)
        if (found) return found
        if (Date.now() > until) throw new Error('не дождался запроса')
        await new Promise((r) => setTimeout(r, 10))
      }
    },
    close: () =>
      new Promise((r) => {
        io.close()
        http.closeAllConnections?.()
        http.close(() => r(undefined))
      }),
  }
}

function defaultHandle(req) {
  if (req.headers.authorization !== `Bot ${TOKEN}`) return { status: 401, body: { error: 'Неверный токен бота' } }
  if (req.method === 'GET' && req.path === '/me') return { body: { user: BOT_USER, guilds: [{ id: 'g1', name: 'Тест' }] } }
  if (req.method === 'PUT' && req.path === '/commands') return { body: { commands: req.body } }
  let m = /^\/channels\/([^/]+)\/messages$/.exec(req.path)
  if (m && req.method === 'POST') {
    return { body: { message: { id: `m${Math.random().toString(36).slice(2, 8)}`, channelId: m[1], authorId: BOT_USER.id, content: req.body.content, createdAt: Date.now(), ...(req.body.replyTo ? { replyTo: { id: req.body.replyTo, authorId: 'u1', content: '…' } } : {}) } } }
  }
  if (m && req.method === 'GET') return { body: { messages: [{ id: 'h1', channelId: m[1], authorId: 'u1', content: 'старое', createdAt: 1 }] } }
  m = /^\/interactions\/([^/]+)\/reply$/.exec(req.path)
  if (m) {
    if (req.body.ephemeral) return { body: { ok: true } }
    return { body: { message: { id: `r-${m[1]}`, channelId: 'c1', authorId: BOT_USER.id, content: req.body.content, createdAt: Date.now() } } }
  }
  return { status: 204 }
}
