// node --import tsx scripts/bench-save.mjs — только синтетические данные во временной папке.
import { mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate as tick } from 'node:timers/promises'
import { createPersistence } from '../server/src/persistence.ts'

const folder = mkdtempSync(join(tmpdir(), 'nuntius-benchmark-'))
async function measure(save) {
  let prev = performance.now()
  let max = 0
  const sample = () => {
    const now = performance.now()
    max = Math.max(max, now - prev)
    prev = now
  }
  const timer = setInterval(sample, 1)
  try {
    await tick()
    const start = performance.now()
    await save()
    const end = performance.now()
    sample()
    return { duration: end - start, gap: max }
  } finally {
    clearInterval(timer)
  }
}

const median = (data) => data.sort((a, b) => a - b)[Math.floor(data.length / 2)].toFixed(1)
try {
  for (const n of [50_000, 100_000]) {
    const data = {
      messages: Array.from({ length: n }, (_, id) => ({
        id: String(id).padStart(36, '0'), authorId: String(id % 10).padStart(36, '0'),
        channelId: String(id % 12).padStart(36, '0'), createdAt: 1760000000000 + id,
        content: 'Проверяем, как быстро открывается чат и отправляется сообщение, пока записывается история. ' + id,
      })),
      users: [], guilds: [], dms: [], uploads: [], relations: [], migrations: [],
    }
    const file = join(folder, n + '.json')
    const writer = createPersistence(file, data)
    const { length } = data.messages
    const old = () => {
      writeFileSync(file + '.tmp', JSON.stringify(data))
      renameSync(file + '.tmp', file + '.old')
    }
    const current = () => {
      writer.save()
      return writer.flushNow()
    }
    for (const save of [old, current]) {
      data.messages.length = length
      await save()
      const runs = []
      for (let i = 0; i < 7; i++) {
        data.messages.push({ ...data.messages.at(-1), id: 'new-' + i, createdAt: Date.now() })
        runs.push(await measure(save))
      }
      console.log('%d messages, %s MB, %s, median save %s ms, median worst timer gap %s ms', n,
        (statSync(save === old ? file + '.old' : file).size / 1e6).toFixed(2), save.name,
        median(runs.map((r) => r.duration)), median(runs.map((r) => r.gap)))
    }
  }
} finally {
  rmSync(folder, { recursive: true, force: true })
}
