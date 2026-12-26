// Сохраняем комментарии и ручные настройки, в том числе неизвестные установщику.
import { existsSync, readFileSync } from 'node:fs'

function assignment(line) {
  const match = line.match(/^\s*([A-Za-z_][A-Za-z_0-9]*)\s*=\s*(.*?)\s*$/)
  if (!match) return []
  return [match[1], match[2].replace(/^(["'])(.*)\1$/, '$2')]
}

const file = process.argv[2]
const defaults = readFileSync(0, 'utf8').trimEnd().split(/\r?\n/)
const old = existsSync(file) ? readFileSync(file, 'utf8').replace(/^\uFEFF/, '') : ''
const lines = old ? old.replace(/\r?\n$/, '').split(/\r?\n/) : [defaults[0]]
const first = new Map()
for (const [i, line] of lines.entries()) {
  const [key] = assignment(line)
  if (key && !first.has(key)) first.set(key, i)
}
const previous = (key) => assignment(lines[first.get(key)] ?? '')[1]
const domain = previous('NUNTIUS_DOMAIN')
const generatedTurn = `turn:${domain}:3478?transport=udp,turn:${domain}:3478?transport=tcp`
const replace = new Set(['NUNTIUS_DOMAIN', 'NUNTIUS_OWNER', 'SMTP_PASS'])
if (domain && previous('TURN_URL') === generatedTurn) replace.add('TURN_URL')
if (domain && previous('CORS_ORIGINS') === 'https://' + domain) replace.add('CORS_ORIGINS')
for (const line of defaults) {
  const [key, value] = assignment(line)
  if (!key) continue
  if (!first.has(key)) lines.push(line)
  else if (previous(key) !== value && (replace.has(key) || !previous(key))) lines[first.get(key)] = line
}
process.stdout.write(lines.join('\n') + '\n')
