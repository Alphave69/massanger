import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createPersistence } from './persistence.js'

async function fixture(t: TestContext) {
  const folder = await mkdtemp(join(tmpdir(), 'nuntius-save-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const file = join(folder, 'db.json')
  const data = {
    users: [{ name: 'Ира' }], messages: Array.from({ length: 1301 }, (_, i) => ({ id: i, text: '✦ " ' + i, votes: ['a'] })),
    uploads: [{ id: 'a', attachedTo: '' }],
  }
  const read = async () => JSON.parse(await readFile(file, 'utf8'))
  return { file, folder, data, read }
}

test('Снимок согласован при правке, удалении, добавлении и привязке файла во время записи', async (t) => {
  const { file, data, read } = await fixture(t)
  const writer = createPersistence(file, data)
  const initial = structuredClone(data)
  writer.save()
  const pending = writer.flushNow()
  data.users[0].name = 'Ася'
  writer.beforeChange(data.messages[1025])
  data.messages[1025].votes.push('b')
  writer.beforeChange(data.messages[1025])
  data.messages[1025].text = 'Правка'
  writer.beforeChange(data.uploads[0])
  data.uploads[0].attachedTo = '1025'
  data.messages.push({ id: 1301, text: 'Ещё', votes: [] })
  data.messages = data.messages.filter((m) => m.id !== 18)
  await pending
  assert.deepEqual(await read(), initial)
  writer.save()
  await writer.flushNow()
  assert.deepEqual(await read(), data)
})

test('Повторная запись учитывает правки в полных блоках, сдвиг после удаления и новые сообщения', async (t) => {
  const { file, data, read } = await fixture(t)
  const writer = createPersistence(file, data)
  for (const index of [0, 255, 256, 511, 1000]) {
    writer.save()
    await writer.flushNow()
    writer.beforeChange(data.messages[index])
    data.messages[index].votes.push('b')
    data.messages.push({ id: 2000 + index, text: 'новое', votes: [] })
    writer.save()
    await writer.flushNow()
    assert.deepEqual(await read(), data)
  }
  data.messages = data.messages.slice(1)
  writer.save()
  await writer.flushNow()
  assert.deepEqual(await read(), data)
})

test('Остановка ждёт последнюю из параллельных правок и не оставляет временные файлы', async (t) => {
  const { file, folder, data, read } = await fixture(t)
  const writer = createPersistence(file, data, undefined, 5)
  writer.save()
  const waits = [writer.flushNow()]
  for (let i = 0; i < 20; i++) {
    data.users[0].name += 'я'
    writer.save()
    waits.push(writer.flushNow())
  }
  await Promise.all(waits)
  await wait(15)
  assert.deepEqual(await read(), data)
  assert.deepEqual(await readdir(folder), ['db.json'])
})

test('Стороннее восстановление не затирается, последняя версия из памяти хранится отдельно', async (t) => {
  const { file, data, read } = await fixture(t)
  const writer = createPersistence(file, data)
  writer.save()
  await writer.flushNow()
  await writeFile(file, '{"restored":true}')
  writer.save()
  await assert.rejects(writer.flushNow(), /изменилась вне приложения/)
  assert.equal(writer.healthy(), false)
  assert.deepEqual(await read(), { restored: true })
  assert.deepEqual(JSON.parse(await readFile(file + '.pending-' + process.pid, 'utf8')), data)
})

test('Ошибка сериализации не портит базу, повторная запись восстанавливает работу', async (t) => {
  const { file, folder, data, read } = await fixture(t)
  const writer = createPersistence(file, data)
  writer.save()
  await writer.flushNow()
  const circular = { self: {} }
  circular.self = circular
  Object.assign(data.messages.at(-1)!, { circular })
  writer.save()
  await assert.rejects(writer.flushNow(), /circular/i)
  assert.equal(writer.healthy(), false)
  assert.deepEqual(await readdir(folder), ['db.json'])
  assert.equal((await read()).messages.length, data.messages.length)
  data.messages = []
  data.uploads = []
  await writer.flushNow()
  assert.equal(writer.healthy(), true)
  assert.deepEqual(await read(), data)
})
