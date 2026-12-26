// На входе доверенная копия администратора. Готовим данные вне каталога работающей службы.
import { copyFileSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const [source, files, dest] = process.argv.slice(2)
if (!lstatSync(source).isFile()) throw new Error('Ожидался файл базы')
copyFileSync(source, join(dest, 'db.json'))
const db = JSON.parse(readFileSync(join(dest, 'db.json'), 'utf8'))
for (const key of ['users', 'guilds', 'messages', 'uploads', 'dms', 'relations', 'migrations']) {
  if (!Array.isArray(db[key]) && (['users', 'guilds', 'messages'].includes(key) || key in db)) {
    throw new Error('Некорректная копия базы, проверь поле ' + key)
  }
}
for (const key of ['users', 'guilds', 'messages', 'dms', 'relations', 'uploads']) {
  const ids = new Set()
  for (const item of db[key] ?? []) {
    if (!item || typeof item.id !== 'string' || !item.id || ids.has(item.id)) {
      throw new Error('Нет id или есть дубликаты в ' + key)
    }
    ids.add(item.id)
  }
}
if (db.guilds.some((guild) => !Array.isArray(guild.channels) || !Array.isArray(guild.memberIds))) {
  throw new Error('Повреждён список каналов или участников')
}
const uploads = join(dest, 'uploads')
mkdirSync(uploads)
for (const { id, ext, size } of db.uploads ?? []) {
  if (!/^[a-f0-9]{32}$/.test(id) || typeof ext !== 'string' || !/^[a-z0-9]+$/.test(ext)) {
    throw new Error('Недопустимое имя файла в копии')
  }
  const name = id + '.' + ext
  const src = join(files, name)
  const stat = lstatSync(src)
  if (!stat.isFile() || stat.size !== size) throw new Error('Проверь размер и тип файла ' + name)
  copyFileSync(src, join(uploads, name))
}
console.log('Проверено сообщений: %d, вложений: %d', db.messages.length, db.uploads?.length ?? 0)
