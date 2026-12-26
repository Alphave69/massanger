import assert from 'node:assert/strict'
import { test } from 'node:test'
import { api, type Message, type MessagePage } from '../src/lib/api.js'
import { chat, useChat } from '../src/lib/store.js'
import { WINDOW_SIZE } from '../src/lib/history.js'

const msg = (i: number): Message => ({ id: String(i), content: '№' + i, channelId: 'dm', authorId: 'B', createdAt: 12345 })
const page = (start: number, count: number, hasOlder = false, hasNewer = false): MessagePage => ({
  messages: Array.from({ length: count }, (_, i) => msg(start + i)), hasOlder, hasNewer,
})
const read = () => useChat.getState().messages.dm
const ids = () => read().map((m) => Number(m.id))
const edges = () => useChat.getState().pages.dm

function delayed() {
  let finish!: (value: MessagePage) => void
  const promise = new Promise<MessagePage>((resolve) => { finish = resolve })
  return { finish, promise }
}

test.beforeEach(() => {
  Object.defineProperty(globalThis, 'document', { value: { hidden: false }, configurable: true })
  chat.reset()
  chat.setView({ kind: 'dm', dmId: 'dm' })
})

test('Первое открытие: новое сообщение, правка, удаление и реакция опережают историю', async (t) => {
  const request = delayed()
  t.mock.method(api, 'messages', () => request.promise)
  const pending = chat.loadHistory('dm')
  assert.equal(chat.addMessage(msg(4)).isNew, true)
  assert.equal(chat.addMessage(msg(4)).isNew, false)
  chat.updateMessage({ ...msg(1), content: 'исправлено' })
  chat.removeMessage('dm', '2')
  chat.updateMessage({ ...msg(3), reactions: { '✦': ['A'] } })
  chat.updateMessage({ ...msg(4), content: 'ещё одна правка' })
  chat.addMessage(msg(5))
  chat.removeMessage('dm', '5')
  request.finish(page(1, 3))
  await pending
  assert.deepEqual(ids(), [1, 3, 4])
  assert.equal(read()[0].content, 'исправлено')
  assert.deepEqual(read()[1].reactions, { '✦': ['A'] })
  assert.equal(read()[2].content, 'ещё одна правка')
  assert.equal(useChat.getState().unread.dm, undefined)
})

test('Свежий ответ, выход и потеря доступа отменяют старые запросы', async (t) => {
  const requests = [delayed(), delayed(), delayed(), delayed()]
  let i = 0
  t.mock.method(api, 'messages', () => requests[i++].promise)
  const slow = chat.loadHistory('dm')
  const latest = chat.loadHistory('dm')
  requests[1].finish(page(3, 2))
  await latest
  requests[0].finish(page(1, 1))
  assert.equal(await slow, false)
  assert.deepEqual(ids(), [3, 4])
  const removed = chat.loadHistory('dm')
  chat.removeDm('dm')
  requests[2].finish(page(1, 5))
  assert.equal(await removed, false)
  assert.equal(read(), undefined)
  const logout = chat.loadHistory('dm')
  chat.reset()
  requests[3].finish(page(1, 5))
  assert.equal(await logout, false)
  assert.equal(read(), undefined)
})

test('После обрыва не возвращаются старый текст и удалённые сообщения, повторный ack не дублирует запись', async (t) => {
  t.mock.method(api, 'messages', async () => page(1, 4))
  await chat.loadHistory('dm')
  chat.markMessagesStale()
  const pending = chat.loadHistory('dm')
  chat.removeMessage('dm', '1')
  chat.updateMessage({ ...msg(2), content: 'новая версия' })
  chat.addMessage(msg(5))
  await pending
  assert.deepEqual(ids(), [2, 3, 4, 5])
  assert.equal(read()[0].content, 'новая версия')
  assert.equal(chat.addMessage(msg(5)).isNew, false)
  assert.equal(chat.isStale('dm'), false)
})

test('Переход по страницам в обе стороны без дыр, с правками и новыми сообщениями во время чтения', async (t) => {
  const responses = [page(451, 150, true), page(301, 150, true, true), page(151, 150, true, true),
    page(1, 150, false, true), page(301, 150, true, true), page(451, 150, true, true), page(601, 1, true)]
  t.mock.method(api, 'messages', async () => responses.shift())
  await chat.loadHistory('dm')
  await chat.loadHistory('dm', 'before')
  assert.equal(read().length, WINDOW_SIZE)
  const pending = chat.loadHistory('dm', 'before')
  chat.updateMessage({ ...msg(180), content: 'обновлено' })
  await pending
  assert.equal(read()[29].content, 'обновлено')
  assert.deepEqual(edges(), { hasOlder: true, hasNewer: true })
  chat.addMessage(msg(601))
  assert.equal(ids().at(-1), 450)
  await chat.loadHistory('dm', 'before')
  assert.equal(ids()[0], 1)
  assert.equal(ids().at(-1), 300)
  for (let i = 0; i < 3; i++) await chat.loadHistory('dm', 'after')
  assert.deepEqual(ids(), Array.from({ length: 300 }, (_, i) => i + 302))
  assert.deepEqual(edges(), { hasOlder: true, hasNewer: false })
})

test('Длительная сессия ограничена, при чтении выше позиция сохраняется', async (t) => {
  t.mock.method(api, 'messages', async () => page(1, 150))
  await chat.loadHistory('dm')
  for (let i = 151; i <= 650; i++) chat.addMessage(msg(i))
  assert.equal(read().length, WINDOW_SIZE)
  assert.equal(ids()[0], 351)
  assert.equal(ids().at(-1), 650)
  chat.readingAbove('dm')
  chat.addMessage(msg(651))
  assert.equal(ids()[0], 351)
  assert.equal(ids().at(-1), 650)
  assert.equal(edges().hasNewer, true)
})
