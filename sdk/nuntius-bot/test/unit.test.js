import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseToken, normalizeUrl, redact, SlidingWindow, KeyedQueue, shortText, sleep } from '../src/util.js'
import { normalizeCommand, checkCommandList, coerceOption, normalizeOptions, parseText } from '../src/commands.js'
import { routeKey, parseRetryAfter } from '../src/rest.js'
import { permissionsOf, hasPermission } from '../src/permissions.js'
import { Bot } from '../src/index.js'

const TOKEN = 'nbt_0f9e6c1a-2b3c-4d5e-8f90-123456789abc.c2VjcmV0LXNlY3JldC1zZWNyZXQ'

test('parseToken: правильный токен и id бота', () => {
  assert.deepEqual(parseToken(TOKEN), { token: TOKEN, botId: '0f9e6c1a-2b3c-4d5e-8f90-123456789abc' })
  assert.equal(parseToken(`  ${TOKEN}\n`).token, TOKEN)
  assert.equal(parseToken(`Bot ${TOKEN}`).token, TOKEN, 'скопировали вместе с «Bot »')
})

test('parseToken: ошибки понятные и без самого токена', () => {
  for (const bad of [undefined, '', '   ', 42, 'hello', 'nbt_abc', 'nbt_abc.', 'nbt_.secretsecret', 'nbt_abc.sec ret secret', `${TOKEN}\nextra`]) {
    assert.throws(
      () => parseToken(bad),
      (err) => {
        assert.ok(err instanceof TypeError)
        if (typeof bad === 'string' && bad.length > 8) assert.ok(!err.message.includes(bad.trim()), 'токен не должен попадать в текст ошибки')
        return true
      },
    )
  }
  assert.throws(() => new Bot({ url: 'https://x.y' }), /Не задан токен/)
  assert.throws(() => new Bot({ token: TOKEN }), /Не задан адрес/)
})

test('redact прячет токен', () => {
  assert.equal(redact(`ошибка: Bot ${TOKEN} не подошёл`, TOKEN), 'ошибка: Bot nbt_*** не подошёл')
})

test('токен не виден в console.log(bot)', async () => {
  const { inspect } = await import('node:util')
  const bot = new Bot({ token: TOKEN, url: 'http://localhost:1', logger: false })
  const shown = inspect(bot, { depth: 5, showHidden: true })
  assert.ok(!shown.includes('c2VjcmV0'), 'секрет токена не должен быть виден')
  assert.equal(bot.id, '0f9e6c1a-2b3c-4d5e-8f90-123456789abc')
})

test('normalizeUrl', () => {
  assert.equal(normalizeUrl('https://nuntius.site'), 'https://nuntius.site')
  assert.equal(normalizeUrl('https://nuntius.site/'), 'https://nuntius.site')
  assert.equal(normalizeUrl('https://nuntius.site/api/bot/v1/'), 'https://nuntius.site')
  assert.equal(normalizeUrl('http://localhost:4603'), 'http://localhost:4603')
  assert.equal(normalizeUrl('https://example.com/chat/'), 'https://example.com/chat')
  assert.throws(() => normalizeUrl('nuntius.site'), /не ссылка/)
  assert.throws(() => normalizeUrl('ftp://nuntius.site'), /https/)
  assert.throws(() => normalizeUrl(undefined), /Не задан адрес/)
})

test('normalizeCommand: чистая копия только с полями договора', () => {
  const c = normalizeCommand({ name: 'roll', description: ' Бросить кубик ', extra: 1, options: [{ name: 'sides', type: 'integer', description: 'Граней', junk: true }] })
  assert.deepEqual(c, { name: 'roll', description: 'Бросить кубик', options: [{ name: 'sides', description: 'Граней', type: 'integer', required: false }] })
  assert.deepEqual(normalizeCommand('flip'), { name: 'flip', description: '', options: [] })
  assert.equal(normalizeCommand({ name: 'x', options: [{ name: 'q' }] }).options[0].type, 'string', 'тип по умолчанию — string')
})

test('normalizeCommand: ошибки', () => {
  assert.throws(() => normalizeCommand({ name: 'Roll' }), /Имя команды/)
  assert.throws(() => normalizeCommand({ name: '/roll' }), /Имя команды/)
  assert.throws(() => normalizeCommand({ name: 'a'.repeat(33) }), /Имя команды/)
  assert.throws(() => normalizeCommand({ name: 'ролл' }), /Имя команды/)
  assert.throws(() => normalizeCommand({ name: 'x', description: 'д'.repeat(101) }), /длиннее 100/)
  assert.throws(() => normalizeCommand({ name: 'x', options: [{ name: 'a', type: 'int' }] }), /тип «int» неизвестен/)
  assert.throws(() => normalizeCommand({ name: 'x', options: [{ name: 'a' }, { name: 'a' }] }), /повторяется/)
  assert.throws(() => normalizeCommand({ name: 'x', options: Array.from({ length: 11 }, (_, i) => ({ name: `o${i}` })) }), /не больше 10/)
  const many = Array.from({ length: 26 }, (_, i) => normalizeCommand(`c${i}`))
  assert.throws(() => checkCommandList(many), /Не больше 25/)
  assert.throws(() => checkCommandList([normalizeCommand('a'), normalizeCommand('a')]), /дважды/)
})

test('bot.command проверяет описание и обработчик', () => {
  const bot = new Bot({ token: TOKEN, url: 'http://localhost:1', logger: false })
  assert.throws(() => bot.command({ name: 'x' }), /функция-обработчик/)
  assert.throws(() => bot.command({ name: 'BAD' }, () => {}), /Имя команды/)
  bot.command({ name: 'roll', description: 'Кубик' }, () => {})
  bot.command({ name: 'roll', description: 'Кубик v2' }, () => {})
  assert.deepEqual(bot.commands.map((c) => c.description), ['Кубик v2'], 'повторное объявление заменяет команду')
})

test('coerceOption по типам', () => {
  assert.equal(coerceOption('integer', 20), 20)
  assert.equal(coerceOption('integer', '20'), 20)
  assert.equal(coerceOption('integer', ' -3 '), -3)
  assert.equal(coerceOption('integer', '2.5'), undefined)
  assert.equal(coerceOption('integer', 'abc'), undefined)
  assert.equal(coerceOption('number', '2,5'), 2.5)
  assert.equal(coerceOption('number', 1.5), 1.5)
  assert.equal(coerceOption('number', ''), undefined)
  assert.equal(coerceOption('boolean', 'да'), true)
  assert.equal(coerceOption('boolean', 'false'), false)
  assert.equal(coerceOption('boolean', 'может'), undefined)
  assert.equal(coerceOption('user', '<@u-1>'), 'u-1')
  assert.equal(coerceOption('user', '<@!u-1>'), 'u-1')
  assert.equal(coerceOption('user', 'u-1'), 'u-1')
  assert.equal(coerceOption('user', { id: 'u-2', username: 'vasya' }), 'u-2')
  assert.equal(coerceOption('role', '<@&r1>'), 'r1')
  assert.equal(coerceOption('channel', '<#c1>'), 'c1')
  assert.equal(coerceOption('string', 12), '12')
  assert.equal(coerceOption('string', null), undefined)
})

test('normalizeOptions: опции с сервера приводятся к типам, лишние остаются, пустые убираются', () => {
  const defs = [
    { name: 'sides', type: 'integer' },
    { name: 'who', type: 'user' },
  ]
  assert.deepEqual(normalizeOptions(defs, { sides: '12', who: '<@u1>', extra: 'x' }, ''), { sides: 12, who: 'u1', extra: 'x' })
  assert.deepEqual(normalizeOptions(defs, { sides: 'много' }, ''), {})
  assert.deepEqual(normalizeOptions(defs, {}, '6'), {}, 'если сервер прислал объект, текст не разбираем')
})

test('normalizeOptions/parseText: разбор текста, если сервер опций не прислал', () => {
  const defs = [
    { name: 'count', type: 'integer' },
    { name: 'reason', type: 'string' },
  ]
  assert.deepEqual(normalizeOptions(defs, undefined, '10 спам и флуд'), { count: 10, reason: 'спам и флуд' })
  assert.deepEqual(parseText(defs, '  5  '), { count: '5' })
  assert.deepEqual(parseText([{ name: 'a', type: 'string' }, { name: 'b', type: 'integer' }], 'слово 3 хвост'), { a: 'слово', b: '3' })
  assert.deepEqual(parseText([], 'что угодно'), {})
})

test('routeKey: id сообщений/участников/эмодзи схлопываются, канал и команда остаются', () => {
  assert.equal(routeKey('POST', '/channels/c1/messages'), 'POST /channels/c1/messages')
  assert.equal(routeKey('PATCH', '/channels/c1/messages/m1'), 'PATCH /channels/c1/messages/:id')
  assert.equal(routeKey('DELETE', '/channels/c1/messages/m2'), 'DELETE /channels/c1/messages/:id')
  assert.equal(routeKey('PUT', '/channels/c1/messages/m1/reactions/%F0%9F%91%8D'), routeKey('DELETE', '/channels/c1/messages/m9/reactions/x'))
  assert.equal(routeKey('PUT', '/guilds/g1/members/u1/roles/r1'), 'PUT /guilds/g1/members/:id/roles/:id')
  assert.equal(routeKey('GET', '/channels/c1/messages?limit=5'), 'GET /channels/c1/messages')
  assert.equal(routeKey('POST', '/interactions/i1/reply'), 'POST /interactions/i1/reply')
})

test('parseRetryAfter', () => {
  assert.equal(parseRetryAfter('3', null), 3)
  assert.equal(parseRetryAfter('0.5', null), 0.5)
  assert.equal(parseRetryAfter(null, { retryAfter: 2 }), 2)
  assert.equal(parseRetryAfter(null, null), 1)
  assert.equal(parseRetryAfter('мусор', null), 1)
  const inTwo = new Date(Date.now() + 2000).toUTCString()
  const v = parseRetryAfter(inTwo, null)
  assert.ok(v > 0 && v <= 2, `HTTP-дата → секунды (${v})`)
})

test('SlidingWindow: не больше max за окно', async () => {
  const w = new SlidingWindow(3, 200)
  const started = Date.now()
  const times = []
  for (let i = 0; i < 6; i++) {
    await w.take()
    times.push(Date.now() - started)
  }
  assert.ok(times[2] < 100, 'первые три — сразу')
  assert.ok(times[3] >= 200, `четвёртый ждёт окно (${times[3]} мс)`)
  for (let i = 3; i < 6; i++) assert.ok(times[i] - times[i - 3] >= 200, 'в любом окне — не больше трёх')
})

test('KeyedQueue: по одному на ключ, разные ключи параллельно, ошибки не ломают очередь', async () => {
  const q = new KeyedQueue()
  const log = []
  let active = 0
  let maxActive = 0
  const job = (name, ms, fail = false) => async () => {
    active++
    maxActive = Math.max(maxActive, active)
    log.push(`start ${name}`)
    await sleep(ms)
    log.push(`end ${name}`)
    active--
    if (fail) throw new Error(name)
    return name
  }
  const a = [q.run('a', job('a1', 30, true)), q.run('a', job('a2', 10)), q.run('a', job('a3', 10))]
  const results = await Promise.allSettled(a)
  assert.equal(results[0].status, 'rejected')
  assert.deepEqual(results.slice(1).map((r) => r.value), ['a2', 'a3'])
  assert.deepEqual(log, ['start a1', 'end a1', 'start a2', 'end a2', 'start a3', 'end a3'])
  assert.equal(maxActive, 1)
  maxActive = 0
  await Promise.all([q.run('x', job('x', 30)), q.run('y', job('y', 30))])
  assert.equal(maxActive, 2)
  assert.equal(q.queues.size, 0, 'пустые очереди удаляются')
})

test('shortText', () => {
  assert.equal(shortText(new Error('нет прав\nстек')), 'нет прав')
  assert.equal(shortText(new Error('x'.repeat(500)), 20).length, 20)
  assert.equal(shortText('строка'), 'строка')
})

test('permissionsOf: роли, владелец, админ, исключения канала', () => {
  const guild = {
    id: 'g',
    ownerId: 'owner',
    members: [{ id: 'owner' }, { id: 'mod' }, { id: 'pleb' }, { id: 'admin' }, { id: 'muted' }],
    roles: [
      { id: 'r-admin', permissions: ['ADMINISTRATOR'], position: 3 },
      { id: 'r-mod', permissions: ['MANAGE_MESSAGES', 'KICK_MEMBERS'], position: 2 },
      { id: 'r-muted', permissions: [], position: 1 },
      { id: 'g', permissions: ['VIEW_CHANNEL', 'SEND_MESSAGES'], position: 0 },
    ],
    memberRoles: { mod: ['r-mod'], admin: ['r-admin'], muted: ['r-muted'] },
    channels: [
      { id: 'c1', overrides: {} },
      { id: 'c2', overrides: { 'r-muted': { allow: [], deny: ['SEND_MESSAGES'] }, 'r-mod': { allow: [], deny: ['MANAGE_MESSAGES'] } } },
      { id: 'secret', overrides: { g: { allow: [], deny: ['VIEW_CHANNEL'] } } },
    ],
  }
  assert.ok(hasPermission(guild, 'owner', 'MANAGE_SERVER'))
  assert.ok(hasPermission(guild, 'admin', 'KICK_MEMBERS'))
  assert.ok(hasPermission(guild, 'mod', 'MANAGE_MESSAGES'))
  assert.ok(hasPermission(guild, 'mod', 'MANAGE_MESSAGES', 'c1'))
  assert.ok(!hasPermission(guild, 'mod', 'MANAGE_MESSAGES', 'c2'), 'запрет в канале')
  assert.ok(!hasPermission(guild, 'pleb', 'MANAGE_MESSAGES'))
  assert.ok(hasPermission(guild, 'muted', 'SEND_MESSAGES', 'c1'))
  assert.ok(!hasPermission(guild, 'muted', 'SEND_MESSAGES', 'c2'))
  assert.ok(!hasPermission(guild, 'pleb', 'SEND_MESSAGES', 'secret'), 'не видит канал — и писать не может')
  assert.ok(hasPermission(guild, 'admin', 'SEND_MESSAGES', 'secret'), 'администратору исключения не мешают')
  assert.equal(permissionsOf(guild, 'stranger').size, 0, 'не участник — без прав')
})
