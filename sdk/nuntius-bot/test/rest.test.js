import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { Bot, NuntiusApiError } from '../src/index.js'
import { startMock, TOKEN } from './mock-server.js'

/** Логгер, который всё запоминает — чтобы проверить, что токена в логе нет */
function memoryLogger() {
  const lines = []
  const push = (level) => (s) => lines.push(`${level}: ${s}`)
  return { lines, debug: push('debug'), info: push('info'), warn: push('warn'), error: push('error') }
}

let mock
/** сценарии по пути: что ответить */
const scripted = new Map()

before(async () => {
  mock = await startMock({
    gateway: false,
    handle: (req) => {
      const fn = scripted.get(`${req.method} ${req.path}`)
      return fn ? fn(req) : undefined
    },
  })
})
after(() => mock.close())

const newBot = (extra = {}) => new Bot({ token: TOKEN, url: mock.url, logger: false, ...extra })

test('заголовок Authorization, JSON и путь /api/bot/v1', async () => {
  const bot = newBot()
  const msg = await bot.send('c1', 'привет', { replyTo: 'm0' })
  const req = mock.requests.at(-1)
  assert.equal(req.method, 'POST')
  assert.equal(req.path, '/channels/c1/messages')
  assert.equal(req.headers.authorization, `Bot ${TOKEN}`)
  assert.match(req.headers['content-type'], /application\/json/)
  assert.match(req.headers['user-agent'], /^nuntius-bot\//)
  assert.deepEqual(req.body, { content: 'привет', replyTo: 'm0' })
  assert.equal(msg.content, 'привет')
  assert.equal(typeof msg.reply, 'function', 'у сообщения есть .reply()')
  assert.equal(typeof msg.react, 'function', 'и .react()')
})

test('эмодзи в пути — через encodeURIComponent', async () => {
  const bot = newBot()
  await bot.react('c1', 'm1', '👍')
  assert.equal(mock.requests.at(-1).path, `/channels/c1/messages/m1/reactions/${encodeURIComponent('👍')}`)
  await bot.unreact('c1', 'm1', '🎉')
  assert.equal(mock.requests.at(-1).method, 'DELETE')
})

test('методы ходят по нужным путям', async () => {
  const bot = newBot()
  const before = mock.requests.length
  await bot.edit('c1', 'm1', 'новый текст')
  await bot.delete('c1', 'm1')
  await bot.typing('c1')
  await bot.addRole('g1', 'u1', 'r1')
  await bot.removeRole('g1', 'u1', 'r1')
  await bot.kick('g1', 'u1')
  await bot.guild('g1')
  const history = await bot.history('c1', { limit: 500, before: 'm9' })
  await bot.me()
  const got = mock.requests.slice(before).map((r) => `${r.method} ${r.path}${r.query.toString() ? `?${r.query}` : ''}`)
  assert.deepEqual(got, [
    'PATCH /channels/c1/messages/m1',
    'DELETE /channels/c1/messages/m1',
    'POST /channels/c1/typing',
    'PUT /guilds/g1/members/u1/roles/r1',
    'DELETE /guilds/g1/members/u1/roles/r1',
    'DELETE /guilds/g1/members/u1',
    'GET /guilds/g1',
    'GET /channels/c1/messages?limit=100&before=m9',
    'GET /me',
  ])
  assert.equal(history[0].content, 'старое')
  assert.equal(typeof history[0].delete, 'function')
})

test('проверка текста до запроса', async () => {
  const bot = newBot()
  await assert.rejects(bot.send('c1', ''), /пустой/)
  await assert.rejects(bot.send('c1', 'x'.repeat(4001)), /длиннее 4000/)
  await assert.rejects(bot.send('', 'x'), /id канала/)
  await assert.rejects(bot.send('a/b', 'x'), /id канала/)
  await assert.rejects(bot.react('c1', 'm1', ' '), /эмодзи/)
})

test('ошибка сервера → NuntiusApiError с кодом и текстом', async () => {
  scripted.set('DELETE /channels/c1/messages/foreign', () => ({ status: 403, body: { error: 'Нет права удалять чужие сообщения' } }))
  const bot = newBot()
  const err = await bot.delete('c1', 'foreign').catch((e) => e)
  assert.ok(err instanceof NuntiusApiError)
  assert.equal(err.status, 403)
  assert.equal(err.message, 'Нет права удалять чужие сообщения')
  assert.equal(err.method, 'DELETE')
  assert.equal(err.path, '/channels/c1/messages/foreign')
  assert.ok(!JSON.stringify(err).includes(TOKEN.split('.')[1]), 'в ошибке нет токена')

  scripted.set('GET /guilds/nope', () => ({ status: 404 }))
  const e404 = await bot.guild('nope').catch((e) => e)
  assert.equal(e404.status, 404)
  assert.equal(e404.message, 'Не найдено', 'нет текста от сервера — свой понятный')
})

test('429: ждём Retry-After и повторяем', async () => {
  let n = 0
  scripted.set('POST /channels/rl/messages', (req) => {
    n++
    if (n <= 2) return { status: 429, headers: { 'Retry-After': '0.2' }, body: { error: 'Слишком часто' } }
    return { body: { message: { id: 'ok', channelId: 'rl', authorId: 'bot-1', content: req.body.content } } }
  })
  const log = memoryLogger()
  const bot = newBot({ logger: log })
  const started = Date.now()
  const msg = await bot.send('rl', 'дошло')
  const took = Date.now() - started
  assert.equal(msg.id, 'ok')
  assert.equal(n, 3)
  assert.ok(took >= 400, `ждали оба раза по 0.2 с (${took} мс)`)
  assert.equal(log.lines.filter((l) => l.startsWith('warn') && l.includes('лимит')).length, 2)
})

test('429: число повторов ограничено, потом ошибка 429 с retryAfter', async () => {
  let n = 0
  scripted.set('PUT /channels/c1/messages/m1/reactions/%E2%AD%90', () => {
    n++
    return { status: 429, headers: { 'Retry-After': '0.05' }, body: { error: 'Реакции — не так часто' } }
  })
  const bot = newBot({ rest: { maxRetries: 2 } })
  const err = await bot.react('c1', 'm1', '⭐').catch((e) => e)
  assert.ok(err instanceof NuntiusApiError)
  assert.equal(err.status, 429)
  assert.equal(err.retryAfter, 0.05)
  assert.equal(err.message, 'Реакции — не так часто')
  assert.equal(n, 3, 'первый запрос + 2 повтора')
})

test('429 с огромным Retry-After — не висим, а сразу ошибка', async () => {
  scripted.set('POST /channels/slow/typing', () => ({ status: 429, headers: { 'Retry-After': '3600' } }))
  const bot = newBot()
  const started = Date.now()
  const err = await bot.typing('slow').catch((e) => e)
  assert.equal(err.status, 429)
  assert.equal(err.retryAfter, 3600)
  assert.ok(Date.now() - started < 1000)
})

test('очередь по маршруту: запросы в один канал идут по одному, разные каналы — параллельно', async () => {
  scripted.set('POST /channels/q1/typing', () => ({ status: 204, delay: 80 }))
  scripted.set('POST /channels/q2/typing', () => ({ status: 204, delay: 80 }))
  const bot = newBot()
  mock.resetMaxActive()
  await Promise.all([bot.typing('q1'), bot.typing('q1'), bot.typing('q1')])
  assert.equal(mock.maxActive, 1, 'в одну очередь — строго по одному')
  mock.resetMaxActive()
  await Promise.all([bot.typing('q1'), bot.typing('q2')])
  assert.equal(mock.maxActive, 2, 'разные маршруты — одновременно')
})

test('пока маршрут ждёт после 429, следующие запросы по нему тоже ждут (не долбим сервер)', async () => {
  let first = true
  const times = []
  scripted.set('POST /channels/hold/typing', () => {
    times.push(Date.now())
    if (first) {
      first = false
      return { status: 429, headers: { 'Retry-After': '0.3' } }
    }
    return { status: 204 }
  })
  const bot = newBot()
  await Promise.all([bot.typing('hold'), bot.typing('hold')])
  assert.equal(times.length, 3)
  assert.ok(times[1] - times[0] >= 300, 'повтор — после Retry-After')
  assert.ok(times[2] >= times[1], 'второй запрос не обогнал повтор первого')
})

test('нет связи → NuntiusApiError со status 0; GET повторяется, POST — нет', async () => {
  const log = memoryLogger()
  const bot = new Bot({ token: TOKEN, url: 'http://127.0.0.1:9', logger: log })
  const e1 = await bot.me().catch((e) => e)
  assert.ok(e1 instanceof NuntiusApiError)
  assert.equal(e1.status, 0)
  assert.match(e1.message, /нет связи/)
  assert.equal(log.lines.filter((l) => l.includes('повтор')).length, 2, 'GET — два повтора')
  log.lines.length = 0
  const e2 = await bot.send('c1', 'x').catch((e) => e)
  assert.equal(e2.status, 0)
  assert.equal(log.lines.filter((l) => l.includes('повтор')).length, 0, 'POST не повторяем — мог дойти')
})

test('в подробном логе нет токена', async () => {
  const log = memoryLogger()
  const bot = newBot({ logger: log, debug: true })
  await bot.me()
  await bot.send('c1', `мой токен ${TOKEN}`).catch(() => {})
  assert.ok(log.lines.length > 0)
  for (const line of log.lines) assert.ok(!line.includes(TOKEN), line)
})
