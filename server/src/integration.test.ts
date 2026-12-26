import assert from 'node:assert/strict'
import { test } from 'node:test'
import { io } from 'socket.io-client'
import { sandbox } from '../test/sandbox.js'

test('Переименование, права на Яндекс и создание ботов проверяются на сервере', { timeout: 25000 }, async (t) => {
  const { store, user, auth, start } = await sandbox(t, { NUNTIUS_OWNER: '@Owner' })
  const guest = user('guest')
  const owner = user('owner')
  const admin = user('admin')
  store.updateUser(admin, { admin: true })
  store.updateUser(owner, { username: 'newname' })
  const other = user('owner')
  assert.equal(store.isAppOwner(guest), false)
  assert.equal(store.isAppOwner(owner), true)
  assert.equal(store.isAppOwner(other), false)
  assert.equal(store.canUseYandex(owner.id), true)
  assert.equal(store.canUseYandex(admin.id), true)
  assert.equal(store.canUseYandex(other.id), false)
  const pending = store.addRelation(guest.id, owner.id)
  assert.equal(store.canUseYandex(guest.id), false)
  store.acceptRelation(pending)
  assert.equal(store.canUseYandex(guest.id), true)
  store.removeRelation(pending)
  assert.equal(store.canUseYandex(guest.id), false)
  const url = await start()
  const headers = (u: typeof owner) => ({ authorization: 'Bearer ' + auth.signToken(u), 'content-type': 'application/json' })
  const me = async (u: typeof owner) => (await (await fetch(url + '/api/me', { headers: headers(u) })).json()).user
  assert.equal((await me(owner)).owner, true)
  assert.equal((await me(other)).admin, false)
  const create = (u: typeof owner) => fetch(url + '/api/bots', { method: 'POST', headers: headers(u), body: '{"name":"Test"}' })
  assert.equal((await create(guest)).status, 403)
  const bot = await (await create(admin)).json()
  assert.ok(bot.token)
  const botAccess = async () => (await fetch(url + '/api/bot/v1/me', { headers: { authorization: 'Bot ' + bot.token } })).status
  assert.equal(await botAccess(), 200)
  const revoke = await fetch(url + '/api/admin/users/' + admin.id, { method: 'PATCH', headers: headers(owner), body: '{"admin":false}' })
  assert.equal(revoke.status, 200)
  assert.equal(await botAccess(), 401)
  assert.equal((await create(admin)).status, 403)
})

test('Вложения доступны участникам исходного чата и пересылки. Права сохраняются после перезапуска', { timeout: 30000 }, async (t) => {
  const { store, user, auth, start, stop } = await sandbox(t)
  const a = user('alice'), b = user('bob'), c = user('carol')
  const first = store.openDm(a.id, b.id), second = store.openDm(a.id, c.id)
  const token = auth.signToken(a)
  const authA = { authorization: 'Bearer ' + token }
  const authB = { authorization: 'Bearer ' + auth.signToken(b) }
  const authC = { authorization: 'Bearer ' + auth.signToken(c) }
  let url = await start()
  const state = await fetch(url + '/api/state', { headers: authB })
  const cookie = state.headers.get('set-cookie')!
  assert.match(cookie, /HttpOnly/i)
  assert.match(cookie, /Path=\/files\//)
  const session = { cookie: cookie.split(';')[0] }
  const fileToken = session.cookie.split('=')[1]
  assert.equal((await fetch(url + '/api/me', { headers: { authorization: 'Bearer ' + fileToken } })).status, 401)
  const uploadResponse = await fetch(url + '/api/uploads', {
    method: 'POST', headers: { ...authA, 'x-file-name': 'example.txt', 'content-type': 'application/octet-stream' }, body: 'sample',
  })
  const { upload } = await uploadResponse.json()
  assert.ok(upload)
  const read = (headers = {}) => fetch(url + upload.url, { headers })
  assert.equal((await read()).status, 404)
  assert.equal((await read(authA)).status, 200)
  assert.equal((await read(authB)).status, 404)
  const socket = io(url, { auth: { token }, transports: ['websocket'], reconnection: false })
  t.after(() => { socket.disconnect() })
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('connect_error', reject)
  })
  const { message } = await socket.timeout(3000).emitWithAck('message:send', { channelId: first.id, attachments: [upload.id] })
  assert.ok(message)
  const part = await read({ ...session, range: 'bytes=1-3' })
  assert.equal(part.status, 206)
  assert.equal(await part.text(), 'amp')
  assert.match(part.headers.get('cache-control')!, /no-store/)
  assert.equal((await read(authC)).status, 404)
  const forwarded = await socket.timeout(3000).emitWithAck('message:forward', { messageId: message.id, toChannelId: second.id })
  assert.ok(forwarded.message)
  assert.equal((await read(authC)).status, 200)
  assert.equal((await fetch(url + '/api/messages/' + message.id, { method: 'DELETE', headers: authA })).status, 200)
  assert.equal((await read(authB)).status, 404)
  socket.disconnect()
  await stop()
  url = await start()
  assert.equal((await read(authB)).status, 404)
  assert.equal(await (await read(authC)).text(), 'sample')
  const logout = await fetch(url + '/api/auth/logout', { method: 'POST' })
  assert.match(logout.headers.get('set-cookie')!, /1970/)
  await fetch(url + '/api/me/logout-all', { method: 'POST', headers: authC })
  assert.equal((await read(authC)).status, 404)
})
