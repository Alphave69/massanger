import { randomUUID } from 'node:crypto'
import { statSync, type BigIntStats } from 'node:fs'
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'

const CHUNK = 256
// Ограничение для маленького VPS. Повторно используем уже закодированные полные блоки переписки.
const CACHE_LIMIT = 40 * 1024 * 1024

// Запоминаем версию файла, которую действительно прочитали. Нельзя затереть новую базу,
// если администратор заменил её во время работы или запустил второй экземпляр сервера.
export function versionOf(file: string) {
  const s = statSync(file, { bigint: true, throwIfNoEntry: false })
  return s && version(s)
}

function version(s: BigIntStats) {
  return [s.dev, s.ino, s.mtimeNs, s.size].join(':')
}

/**
 * На диске остаётся один обычный JSON. Большие массивы хранилища только растут с конца
 * либо заменяются целиком при удалении. Запоминаем массивы и их длины в начале записи.
 * Редактируемые по ходу записи объекты сохраняем в их исходном состоянии (beforeChange).
 */
export function createPersistence(
  file: string,
  data: { messages: object[]; uploads: object[] },
  expected = versionOf(file),
  interval = 2000,
) {
  let timer: NodeJS.Timeout | undefined
  let writing: Promise<void> | undefined
  let originals: WeakMap<object, object> | undefined
  let modified: WeakSet<object> | undefined
  let cachedRows: object[] | undefined
  const cache = new Map<number, Buffer>()
  let cachedBytes = 0
  let dirty = false
  let failed = false

  function beforeChange(row: object) {
    modified ??= new WeakSet()
    modified.add(row)
    if (originals && !originals.has(row)) originals.set(row, structuredClone(row))
  }

  function snapshot() {
    const { messages, uploads, ...rest } = data
    const metadata = JSON.stringify(rest).slice(0, -1)
    const blocks = [['messages', messages, messages.length], ['uploads', uploads, uploads.length]] as const
    // Удаление меняет массив и сдвигает границы блоков. Добавление меняет лишь незаконченный хвост.
    if (cachedRows !== messages) {
      cache.clear()
      cachedBytes = 0
      cachedRows = messages
    }
    const changed = modified
    modified = undefined
    const previous = new WeakMap<object, object>()
    originals = previous
    // writeFile запрашивает следующую порцию после записи предыдущей, отдавая управление сети.
    return (function* () {
      yield metadata
      let sep = metadata === '{' ? '' : ','
      for (const [name, rows, end] of blocks) {
        yield sep + '"' + name + '":['
        sep = ','
        for (let i = 0; i < end; i += CHUNK) {
          const full = name === 'messages' && i + CHUNK <= end
          const cached = full && cache.get(i)
          if (cached) {
            if (!changed || !rows.slice(i, i + CHUNK).some((row) => changed.has(row))) {
              yield cached
              continue
            }
            cache.delete(i)
            cachedBytes -= cached.length
          }
          const page = rows.slice(i, Math.min(end, i + CHUNK)).map((row) => previous.get(row) ?? row)
          const chunk = Buffer.from((i ? ',' : '') + JSON.stringify(page).slice(1, -1))
          if (full && cachedBytes + chunk.length <= CACHE_LIMIT) {
            cache.set(i, chunk)
            cachedBytes += chunk.length
          }
          yield chunk
        }
        yield ']'
      }
      yield '}'
    })()
  }

  async function write() {
    const tmp = file + '.' + randomUUID() + '.tmp'
    try {
      const chunks = snapshot()
      await mkdir(dirname(file), { recursive: true })
      await writeFile(tmp, chunks, { flag: 'wx', mode: 0o600, flush: true })
      const next = version(await stat(tmp, { bigint: true }))
      if (versionOf(file) !== expected) {
        const recovery = file + '.pending-' + process.pid
        await rename(tmp, recovery)
        throw new Error('База на диске изменилась вне приложения. Несохранённые данные в ' + recovery)
      }
      await rename(tmp, file)
      expected = next
      failed = false
    } catch (error) {
      dirty = failed = true
      cachedRows = undefined
      await unlink(tmp).catch(() => {})
      throw error
    } finally {
      originals = undefined
    }
  }

  function writeOnce() {
    if (writing) return writing
    dirty = false
    writing = write().finally(() => { writing = undefined })
    return writing
  }

  function schedule() {
    if (timer) return
    timer = setTimeout(() => {
      timer = undefined
      if (writing) return schedule()
      if (dirty) void writeOnce().catch((err) => {
        console.error('Ошибка сохранения базы:', err)
        schedule()
        timer?.unref()
      })
    }, interval)
  }

  function save() {
    dirty = true
    schedule()
  }

  // При остановке ждём и текущую запись, и все правки, сделанные во время неё.
  async function flushNow() {
    while (dirty || writing) {
      clearTimeout(timer)
      timer = undefined
      await writeOnce()
    }
  }

  return { beforeChange, save, flushNow, healthy: () => !failed }
}
