#!/usr/bin/env node
// Подключить хуки Claude HUD к Claude Code: node install-hooks.js
// Убрать их обратно:                        node install-hooks.js --remove
// Хуки берутся из hooks.example.json и дописываются в ~/.claude/settings.json (остальные настройки не трогаем,
// перед записью кладём копию файла рядом). Другой порт: PORT=4318 node install-hooks.js

'use strict'

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const PORT = Number(process.env.PORT) || 4317
const remove = process.argv.includes('--remove')
const dir = process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')
const file = path.join(dir, 'settings.json')
const URL_RE = /localhost:\d+\/hook/
const url = `http://localhost:${PORT}/hook`

/** Группа хуков — наша, если любой её хук стучится на …localhost:<порт>/hook */
const ours = (group) =>
  Array.isArray(group && group.hooks) && group.hooks.some((h) => URL_RE.test(String((h && (h.url || h.command)) || '')))

let settings = {}
let raw = ''
if (fs.existsSync(file)) {
  raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, '')
  try {
    settings = raw.trim() ? JSON.parse(raw) : {}
  } catch (err) {
    console.error(`В ${file} ошибка JSON (${err.message}).`)
    console.error('Файл не трогаю — поправь его или вставь хуки вручную (см. README).')
    process.exit(1)
  }
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) {
    console.error(`${file} — не объект JSON, файл не трогаю.`)
    process.exit(1)
  }
}

const hooks = settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {}

// старые хуки HUD убираем всегда — повторный запуск ничего не задвоит
for (const event of Object.keys(hooks)) {
  if (!Array.isArray(hooks[event])) continue
  hooks[event] = hooks[event].filter((g) => !ours(g))
  if (!hooks[event].length) delete hooks[event]
}

let added = 0
if (!remove) {
  const example = JSON.parse(fs.readFileSync(path.join(__dirname, 'hooks.example.json'), 'utf8'))
  for (const [event, groups] of Object.entries(example.hooks)) {
    const fresh = JSON.parse(JSON.stringify(groups).replace(/localhost:4317\/hook/g, `localhost:${PORT}/hook`))
    hooks[event] = [...(Array.isArray(hooks[event]) ? hooks[event] : []), ...fresh]
    added++
  }
  // если HTTP-хуки ограничены списком адресов — наш адрес должен в нём быть
  if (Array.isArray(settings.allowedHttpHookUrls) && !settings.allowedHttpHookUrls.includes(url)) {
    settings.allowedHttpHookUrls.push(url)
  }
} else if (Array.isArray(settings.allowedHttpHookUrls)) {
  settings.allowedHttpHookUrls = settings.allowedHttpHookUrls.filter((u) => u !== url)
}

if (Object.keys(hooks).length) settings.hooks = hooks
else delete settings.hooks

fs.mkdirSync(dir, { recursive: true })
// копию делаем один раз — в ней остаются настройки до самого первого запуска
const backup = `${file}.bak-hud`
if (raw && !fs.existsSync(backup)) {
  fs.writeFileSync(backup, raw)
  console.log(`Копия прежних настроек: ${backup}`)
}
fs.writeFileSync(file, JSON.stringify(settings, null, 2) + '\n')

if (remove) {
  console.log(`Хуки Claude HUD убраны из ${file}`)
} else {
  console.log(`Готово: ${added} событий шлют данные на ${url}`)
  console.log(`Файл: ${file}`)
  if (settings.disableAllHooks) console.log('Внимание: в настройках disableAllHooks: true — хуки не будут работать, пока это не выключить.')
  console.log('Теперь начни НОВУЮ сессию Claude Code (уже открытые хуков не увидят).')
}
