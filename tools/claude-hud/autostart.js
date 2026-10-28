#!/usr/bin/env node
// Автозапуск Claude HUD при входе в Windows:
//   node autostart.js on   — ярлык в «Автозагрузке» + запустить прямо сейчас
//   node autostart.js off  — убрать ярлык и остановить сервер
// Ярлык запускает «node server.js --background»: сервер работает в фоне, без окна.

'use strict'

const fs = require('node:fs')
const path = require('node:path')
const { spawnSync } = require('node:child_process')

const mode = process.argv[2]
const server = path.join(__dirname, 'server.js')
const portArg = process.argv.find((a) => a.startsWith('--port=')) || (process.env.PORT ? `--port=${process.env.PORT}` : '')

if (mode !== 'on' && mode !== 'off') {
  console.log('Использование: node autostart.js on | off')
  process.exit(1)
}

if (process.platform !== 'win32') {
  console.log('Этот скрипт ставит автозапуск только в Windows.')
  console.log(`На Linux/macOS добавь в автозапуск команду: node "${server}" --background`)
  process.exit(1)
}

const startup = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
const link = path.join(startup, 'Claude HUD.lnk')
const run = (...args) => spawnSync(process.execPath, [server, ...args, portArg].filter(Boolean), { stdio: 'inherit' })

if (mode === 'on') {
  // ярлык создаёт PowerShell; команда передаётся в base64 — без проблем с кавычками и русскими буквами в путях
  const q = (s) => String(s).replace(/'/g, "''")
  const ps = [
    `$s = (New-Object -ComObject WScript.Shell).CreateShortcut('${q(link)}')`,
    `$s.TargetPath = '${q(process.execPath)}'`,
    `$s.Arguments = '"${q(server)}" --background ${portArg}'`.replace(/ '$/, "'"),
    `$s.WorkingDirectory = '${q(__dirname)}'`,
    '$s.WindowStyle = 7', // свёрнуто: при входе не мелькает окно
    `$s.Description = 'Claude HUD'`,
    '$s.Save()',
  ].join('; ')
  const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(ps, 'utf16le').toString('base64')], { stdio: 'inherit' })
  if (res.status !== 0 || !fs.existsSync(link)) {
    console.error('Не получилось создать ярлык в автозагрузке.')
    process.exit(1)
  }
  console.log(`Автозапуск включён: ${link}`)
  console.log('Если перенесёшь папку claude-hud — запусти autostart-on.bat ещё раз.')
  run('--background')
} else {
  if (fs.existsSync(link)) {
    fs.unlinkSync(link)
    console.log('Автозапуск выключен')
  } else {
    console.log('Автозапуск и так был выключен')
  }
  run('--stop')
}
