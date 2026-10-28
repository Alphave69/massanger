import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { Bot, NuntiusApiError } from '../src/index.js'
import { startMock, TOKEN } from './mock-server.js'
import { sleep } from '../src/util.js'

let mock
let bot

const quiet = { debug() {}, info() {}, warn() {}, error() {} }

beforeEach(async () => {
  mock = await startMock()
})
afterEach(async () => {
  await bot?.stop()
  bot = undefined
  await mock.close()
})

/** Ждать событие бота */
const next = (emitter, event, ms = 3000) =>
  new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`не дождался «${event}»`)), ms)
    emitter.once(event, (...args) => {
      clearTimeout(t)
      resolve(args)
    })
  })

const fast = { reconnectionDelay: 50, reconnectionDelayMax: 100, transports: ['websocket'] }

test('start(): GET /me → PUT /commands → gateway, выполняется на ready', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet }) // транспорт по умолчанию: polling → websocket
  bot.command({ name: 'roll', description: 'Бросить кубик', options: [{ name: 'sides', type: 'integer', description: 'Граней' }] }, () => {})
  bot.command({ name: 'flip', description: 'Монетка' }, () => {})
  const readyEvents = []
  bot.on('ready', (r) => readyEvents.push(r))
  const result = await bot.start()
  assert.equal(result, bot)
  assert.equal(bot.connected, true)
  assert.equal(bot.user.displayName, 'Тестбот')
  assert.deepEqual(bot.guilds, [{ id: 'g1', name: 'Тест' }])
  assert.deepEqual(
    mock.requests.map((r) => `${r.method} ${r.path}`),
    ['GET /me', 'PUT /commands'],
  )
  assert.deepEqual(mock.requests[1].body, [
    { name: 'roll', description: 'Бросить кубик', options: [{ name: 'sides', description: 'Граней', type: 'integer', required: false }] },
    { name: 'flip', description: 'Монетка', options: [] },
  ])
  assert.equal(readyEvents.length, 1)
  assert.equal(readyEvents[0].reconnected, false)
  assert.equal(bot.start(), bot.start(), 'повторный start() — тот же промис')
})

test('команда: опции приведены к типам, ctx.reply уходит в /interactions/:id/reply', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  let seen
  bot.command({ name: 'roll', description: 'Кубик', options: [{ name: 'sides', type: 'integer' }] }, async (ctx) => {
    seen = ctx
    const msg = await ctx.reply(`🎲 ${ctx.options.sides}`)
    await ctx.followUp({ content: 'по секрету', ephemeral: true })
    return msg
  })
  await bot.start()
  mock.socket.emit('interaction:create', { id: 'i1', command: 'roll', options: { sides: '20' }, text: '20', guildId: 'g1', channelId: 'c1', user: { id: 'u1', username: 'vasya' }, member: { roles: ['r1'] } })
  const first = await mock.waitFor((r) => r.path === '/interactions/i1/reply')
  assert.deepEqual(first.body, { content: '🎲 20' })
  const second = await mock.waitFor((r) => r.path === '/interactions/i1/reply' && r.body.ephemeral)
  assert.deepEqual(second.body, { content: 'по секрету', ephemeral: true })
  assert.equal(seen.options.sides, 20)
  assert.equal(seen.text, '20')
  assert.equal(seen.user.username, 'vasya')
  assert.equal(seen.channelId, 'c1')
  assert.equal(seen.guildId, 'g1')
  assert.deepEqual(seen.member.roles, ['r1'])
  await sleep(20)
  assert.equal(seen.replied, true)
  assert.equal(seen.replyCount, 2)
})

test('команда упала до ответа → скрытый «Команда упала: …», в лог и в error', async () => {
  const errors = []
  const logged = []
  bot = new Bot({ token: TOKEN, url: mock.url, logger: { ...quiet, error: (s) => logged.push(s) }, socketOptions: fast })
  bot.command({ name: 'boom', description: 'Падает' }, () => {
    throw new Error('всё сломалось\nподробности стека')
  })
  bot.on('error', (err, info) => errors.push([err.message, info.where]))
  await bot.start()
  mock.socket.emit('interaction:create', { id: 'i2', command: 'boom', options: {}, text: '', guildId: 'g1', channelId: 'c1', user: { id: 'u1' }, member: { roles: [] } })
  const req = await mock.waitFor((r) => r.path === '/interactions/i2/reply')
  assert.deepEqual(req.body, { content: 'Команда упала: всё сломалось', ephemeral: true })
  assert.deepEqual(errors, [['всё сломалось\nподробности стека', 'команда /boom']])
  assert.ok(logged.some((l) => l.includes('команда /boom') && l.includes('всё сломалось')))
})

test('команда упала после ответа → второго ответа нет', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  bot.command({ name: 'half', description: 'Ответила и упала' }, async (ctx) => {
    await ctx.reply('сначала ответ')
    throw new Error('а потом сбой')
  })
  await bot.start()
  mock.socket.emit('interaction:create', { id: 'i3', command: 'half', options: {}, text: '', guildId: 'g1', channelId: 'c1', user: { id: 'u1' }, member: { roles: [] } })
  await mock.waitFor((r) => r.path === '/interactions/i3/reply')
  await sleep(150)
  assert.equal(mock.requests.filter((r) => r.path === '/interactions/i3/reply').length, 1)
})

test('асинхронная команда отклонила промис — тоже ловим', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  bot.command({ name: 'rej', description: 'Промис отклонён' }, async () => {
    await sleep(10)
    throw new NuntiusApiError({ status: 403, message: 'Нет прав писать в этом канале' })
  })
  await bot.start()
  mock.socket.emit('interaction:create', { id: 'i4', command: 'rej', options: {}, text: '', guildId: 'g1', channelId: 'c1', user: { id: 'u1' }, member: { roles: [] } })
  const req = await mock.waitFor((r) => r.path === '/interactions/i4/reply')
  assert.equal(req.body.content, 'Команда упала: Нет прав писать в этом канале')
})

test('неизвестная команда без обработчика interaction → скрытое «больше не работает»', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  await bot.start()
  mock.socket.emit('interaction:create', { id: 'i5', command: 'old', options: {}, text: '', guildId: 'g1', channelId: 'c1', user: { id: 'u1' }, member: { roles: [] } })
  const req = await mock.waitFor((r) => r.path === '/interactions/i5/reply')
  assert.equal(req.body.ephemeral, true)
})

test('события: message (с .reply/.react), messageUpdate, messageDelete, memberAdd/Remove, guildJoin/Leave', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  await bot.start()

  const gotMessage = next(bot, 'message')
  mock.socket.emit('message:create', { id: 'm1', channelId: 'c1', guildId: 'g1', authorId: 'u1', content: `<@bot-1> ping`, createdAt: 1, mentions: { users: ['bot-1'], roles: [], everyone: false } })
  const [msg] = await gotMessage
  assert.equal(msg.content, '<@bot-1> ping')
  assert.equal(msg.guildId, 'g1')
  assert.equal(msg.mentionsMe, true)
  assert.equal(msg.cleanContent, 'ping')
  await msg.reply('pong')
  const sent = await mock.waitFor((r) => r.method === 'POST' && r.path === '/channels/c1/messages')
  assert.deepEqual(sent.body, { content: 'pong', replyTo: 'm1' })
  await msg.react('👍')
  await mock.waitFor((r) => r.method === 'PUT' && r.path.endsWith(`/reactions/${encodeURIComponent('👍')}`))

  const own = []
  bot.on('message', (m) => own.push(m))
  mock.socket.emit('message:create', { id: 'm2', channelId: 'c1', authorId: 'bot-1', content: 'своё' })

  const upd = next(bot, 'messageUpdate')
  mock.socket.emit('message:update', { id: 'm3', channelId: 'c1', guildId: 'g1', authorId: 'bot-1', content: 'опрос', reactions: { '👍': ['u1'] } })
  const [updated] = await upd
  assert.equal(updated.isMine, true, 'обновления своих сообщений приходят (реакции на опрос)')
  assert.deepEqual(updated.reactions, { '👍': ['u1'] })

  const del = next(bot, 'messageDelete')
  mock.socket.emit('message:delete', { id: 'm3', channelId: 'c1', guildId: 'g1' })
  assert.deepEqual((await del)[0], { id: 'm3', channelId: 'c1', guildId: 'g1' })

  const add = next(bot, 'memberAdd')
  mock.socket.emit('member:add', { guildId: 'g1', user: { id: 'u9', username: 'new' } })
  assert.equal((await add)[0].user.id, 'u9')

  const rem = next(bot, 'memberRemove')
  mock.socket.emit('member:remove', { guildId: 'g1', userId: 'u9' })
  assert.equal((await rem)[0].userId, 'u9')

  const join = next(bot, 'guildJoin')
  mock.socket.emit('guild:join', { guild: { id: 'g2', name: 'Второй' } })
  await join
  assert.deepEqual(bot.guilds.map((g) => g.id), ['g1', 'g2'])

  const leave = next(bot, 'guildLeave')
  mock.socket.emit('guild:leave', { guildId: 'g1' })
  await leave
  assert.deepEqual(bot.guilds.map((g) => g.id), ['g2'])
  assert.equal(own.length, 0, 'свои новые сообщения в message не попадают')
})

test('обработчик события бросил/отклонил промис — бот живёт, ошибка в error', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  const errors = []
  bot.on('error', (e, { where }) => errors.push(`${where}: ${e.message}`))
  bot.on('memberAdd', () => {
    throw new Error('синхронно')
  })
  bot.on('memberAdd', async () => {
    throw new Error('асинхронно')
  })
  await bot.start()
  mock.socket.emit('member:add', { guildId: 'g1', user: { id: 'u1' } })
  await sleep(100)
  assert.deepEqual(errors.sort(), ['обработчик «memberAdd»: асинхронно', 'обработчик «memberAdd»: синхронно'])
})

test('ошибка без подписчиков на error не роняет процесс', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  bot.on('message', () => {
    throw new Error('упс')
  })
  await bot.start()
  mock.socket.emit('message:create', { id: 'x', channelId: 'c1', authorId: 'u1', content: 'hi' })
  await sleep(50)
  assert.equal(bot.connected, true)
})

test('обрыв связи: disconnect { reconnecting: true }, переподключение и ready { reconnected: true }', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  await bot.start()
  const disc = next(bot, 'disconnect')
  const again = next(bot, 'ready')
  mock.socket.conn.close() // как будто пропала сеть
  const [d] = await disc
  assert.equal(d.reconnecting, true)
  const [r] = await again
  assert.equal(r.reconnected, true)
  assert.equal(bot.connected, true)
})

test('сервер выгнал (вторая копия бота / сброс токена) → disconnect { reconnecting: false }', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  await bot.start()
  const disc = next(bot, 'disconnect')
  mock.socket.disconnect(true)
  const [d] = await disc
  assert.deepEqual(d, { reason: 'io server disconnect', reconnecting: false })
  await sleep(300)
  assert.equal(mock.sockets.length, 1, 'сам не переподключается')
})

test('gateway не принял токен → start() отклоняется NuntiusApiError 401', async () => {
  await mock.close()
  mock = await startMock({ acceptGateway: () => false })
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  const err = await bot.start().catch((e) => e)
  assert.ok(err instanceof NuntiusApiError, String(err))
  assert.equal(err.status, 401)
  assert.equal(bot.connected, false)
})

test('Bot API отверг токен → start() отклоняется сразу, gateway не трогаем', async () => {
  bot = new Bot({ token: 'nbt_bot-1.d3JvbmctdG9rZW4tdmFsdWU', url: mock.url, logger: quiet, socketOptions: fast })
  const err = await bot.start().catch((e) => e)
  assert.ok(err instanceof NuntiusApiError)
  assert.equal(err.status, 401)
  assert.equal(err.message, 'Неверный токен бота')
  assert.equal(mock.sockets.length, 0)
})

test('команда, объявленная после start(), уходит на сервер сама', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  await bot.start()
  bot.command({ name: 'late', description: 'Поздняя' }, () => {})
  const put = await mock.waitFor((r) => r.method === 'PUT' && r.path === '/commands' && r.body.length === 1)
  assert.equal(put.body[0].name, 'late')
})

test('syncCommands: false — список команд не трогаем', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast, syncCommands: false })
  bot.command('x', () => {})
  await bot.start()
  assert.ok(!mock.requests.some((r) => r.path === '/commands'))
})

test('ответ на команду возвращает сообщение — на него можно ставить реакции (опрос)', async () => {
  bot = new Bot({ token: TOKEN, url: mock.url, logger: quiet, socketOptions: fast })
  bot.command({ name: 'poll', description: 'Опрос' }, async (ctx) => {
    const msg = await ctx.reply('📊 Вопрос?')
    await msg.react('👍')
    await msg.react('👎')
  })
  await bot.start()
  mock.socket.emit('interaction:create', { id: 'i9', command: 'poll', options: {}, text: '', guildId: 'g1', channelId: 'c1', user: { id: 'u1' }, member: { roles: [] } })
  await mock.waitFor((r) => r.method === 'PUT' && r.path === `/channels/c1/messages/r-i9/reactions/${encodeURIComponent('👎')}`)
})

test('gateway ответил rate_limited → ждём и подключаемся сами', async () => {
  await mock.close()
  let refused = 0
  mock = await startMock({ acceptGateway: (t) => {
    if (refused < 2) { refused++; return 'rate_limited' }
    return t === TOKEN
  } })
  const saved = Bot.RATE_LIMITED_DELAYS
  Bot.RATE_LIMITED_DELAYS = [50, 100]
  try {
    const warns = []
    bot = new Bot({ token: TOKEN, url: mock.url, logger: { ...quiet, warn: (s) => warns.push(s) }, socketOptions: fast })
    const attempts = []
    bot.on('reconnecting', (e) => attempts.push(e.attempt))
    await bot.start()
    assert.equal(bot.connected, true)
    assert.deepEqual(attempts, [1, 2])
    assert.equal(warns.filter((w) => w.includes('не подключаться так часто')).length, 2)
  } finally {
    Bot.RATE_LIMITED_DELAYS = saved
  }
})
