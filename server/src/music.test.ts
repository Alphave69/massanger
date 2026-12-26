import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import type { Server, Socket } from 'socket.io'
import { sandbox } from '../test/sandbox.js'
import { saveAudio, yandexListPath } from './yandexMusic.js'

// Пять секунд тишины. Вызовов музыкальных сервисов в тестах нет.
function silence() {
  const pcm = Buffer.alloc(8000 * 5 * 2 + 44)
  pcm.write('RIFF', 0)
  pcm.writeUInt32LE(pcm.length - 8, 4)
  pcm.write('WAVEfmt ', 8)
  pcm.writeUInt32LE(16, 16)
  pcm.writeUInt16LE(1, 20)
  pcm.writeUInt16LE(1, 22)
  pcm.writeUInt32LE(8000, 24)
  pcm.writeUInt32LE(16000, 28)
  pcm.writeUInt16LE(2, 32)
  pcm.writeUInt16LE(16, 34)
  pcm.write('data', 36)
  pcm.writeUInt32LE(pcm.length - 44, 40)
  return pcm
}

async function fixture(t: TestContext) {
  const { dir, store, user, load } = await sandbox(t, { YANDEX_MUSIC_TOKEN: 'offline' })
  const { createMusic }: typeof import('./music.js') = await load('music')
  const owner = user('owner'), guest = user('guest')
  const id = '1'.repeat(32)
  const pcm = silence()
  await mkdir(join(dir, 'data', 'uploads'), { recursive: true })
  await writeFile(join(dir, 'data', 'uploads', id + '.wav'), pcm)
  const file = { id, ownerId: owner.id, name: 'тишина', size: pcm.length, ext: 'wav', mime: 'audio/wav',
    kind: 'audio' as const, attachedTo: null, createdAt: Date.now() }
  store.addUpload(file)
  await store.flushNow()
  const bus = new EventEmitter()
  const socket = new EventEmitter()
  const errors: string[] = []
  bus.on('music:error', ({ text }) => errors.push(text))
  type State = { now: { id: string; key: string | null; paused: boolean } | null; queue: { id: string }[] }
  let state: State = { now: null, queue: [] }
  bus.on('music:state', (s) => { state = s })
  socket.on('music:state', (s) => { state = s })
  const music = createMusic({ to: () => bus } as unknown as Server, { roomOf: () => 'voice', canSpeak: () => true }, 150)
  function attach(id: string) {
    const s = new EventEmitter()
    music.attach(s as unknown as Socket, id)
    return (event: string, query?: string) => new Promise<{ ok?: boolean; error?: string }>((resolve) => {
      s.emit('music:' + event, { query }, resolve)
    })
  }
  const rejoin = () => music.sendState(socket as unknown as Socket, 'voice')
  return { owner, guest, store, music, state: () => state, errors, rejoin, src: store.fileUrl(file),
    send: attach(owner.id), other: attach(guest.id) }
}

test('Временный файл ограничен по фактическому размеру и удаляется после использования', async () => {
  const audio = await saveAudio(new Response('abcd'))
  try {
    assert.equal(audio.size, 4)
    assert.equal(await readFile(audio.path, 'utf8'), 'abcd')
  } finally { await audio.dispose() }
  await assert.rejects(stat(audio.path), /ENOENT/)
  await assert.rejects(saveAudio(new Response('abcde'), undefined, 4), /длинная/)
  await assert.rejects(saveAudio(new Response('a', { headers: { 'content-length': '100' } }), undefined, 4), /длинная/)
})

test('Адреса плейлистов допускают логин и идентификатор, без подмены пути', () => {
  const base = 'https://music.yandex.ru/'
  assert.equal(yandexListPath(base + 'users/demo.user-2/playlists/6'), '/users/demo.user-2/playlists/6?rich-tracks=true')
  for (const id of ['.', '..', 'a/b', '%2f', 'a%2fb', 'a b']) {
    assert.equal(yandexListPath(base + 'users/' + id + '/playlists/6'), null)
    assert.equal(yandexListPath(base + 'playlists/' + id), null)
  }
})

test('Очередь переживает обрыв, сохраняет паузу, пропуск не вызывает ошибку запуска', { timeout: 15000 }, async (t) => {
  const { music, src, state, rejoin, send, errors } = await fixture(t)
  try {
    assert.ok((await send('play', src)).ok)
    assert.ok((await send('play', src)).ok)
    const first = state().now!
    const second = state().queue[0]
    music.empty('voice', true)
    rejoin()
    assert.equal(state().now?.id, first.id)
    assert.notEqual(state().now?.key, first.key)
    assert.equal(state().now?.paused, false)
    assert.equal(state().queue[0].id, second.id)
    await wait(260)
    assert.equal(state().now?.id, first.id)
    assert.ok((await send('pause')).ok)
    music.empty('voice', true)
    rejoin()
    assert.equal(state().now?.paused, true)
    assert.ok((await send('pause')).ok)
    assert.ok((await send('skip')).ok)
    await wait(350)
    assert.equal(state().now?.id, second.id)
    assert.deepEqual(errors, [])
    music.empty('voice', true)
    await wait(250)
    rejoin()
    assert.deepEqual(state().queue, [])
    assert.equal(state().now, null)
    await send('play', src)
    music.empty('voice', false)
    assert.equal(state().now, null)
  } finally { await music.stopAll() }
})

test('Яндекс недоступен посторонним. При трёх сбоях альбом останавливается с одной ошибкой', { timeout: 10000 }, async (t) => {
  const { music, store, owner, guest, state, send, other, errors } = await fixture(t)
  let calls = 0, downloads = 0
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    calls++
    if (url.includes('/download-info')) {
      downloads++
      return new Response(null, { status: 503 })
    }
    const tracks = Array.from({ length: 10 }, (_, i) => ({ id: i + 1, title: 'Тест ' + i }))
    return Response.json({ result: { visibility: 'private', tracks, volumes: [tracks] } })
  })
  try {
    const album = 'https://music.yandex.ru/album/1'
    assert.match((await other('play', album)).error!, /владелец/)
    assert.equal(calls, 0)
    store.acceptRelation(store.addRelation(owner.id, guest.id))
    assert.match((await other('play', 'https://music.yandex.ru/users/test/playlists/1')).error!, /закрытый/)
    assert.equal(downloads, 0)
    assert.ok((await send('play', album)).ok)
    await wait(50)
    assert.equal(downloads, 3)
    assert.equal(errors.length, 1)
    assert.equal(state().now, null)
    assert.deepEqual(state().queue, [])
  } finally {
    await music.stopAll()
    await store.flushNow()
  }
})
