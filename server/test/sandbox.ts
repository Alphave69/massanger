import { fork, type ChildProcess } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { once } from 'node:events'
import type { TestContext } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

// Все пути сервера (включая .env и uploads) вычисляются от исходников.
// Копируем только код во временную папку, поэтому настоящие данные даже не открываются.
export async function sandbox(t: TestContext, config: Record<string, string> = {}) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const dir = await mkdtemp(join(root, '.test-'))
  let child: ChildProcess | undefined
  const env = {
    PORT: '0', NUNTIUS_HOST: '127.0.0.1', NUNTIUS_OWNER: '', NUNTIUS_OWNER_ID: '',
    JWT_SECRET: randomBytes(32).toString('hex'), SMTP_HOST: '', SMTP_USER: '', SMTP_PASS: '',
    YANDEX_MUSIC_TOKEN: '', MUSIC_PROXY: '', RELEASES_TOKEN: '', ...config,
  }
  const was = Object.keys(env).map((key) => [key, process.env[key]] as const)
  Object.assign(process.env, env)
  async function stop() {
    if (!child || child.exitCode !== null || child.signalCode) return
    const exited = once(child, 'exit')
    child.send('stop')
    const timeout = setTimeout(() => child?.kill(), 8000)
    const [code] = await exited
    clearTimeout(timeout)
    child = undefined
    if (code !== 0) throw new Error('Сервер завершился с кодом ' + code)
  }
  t.after(async () => {
    try {
      await stop()
    } finally {
      for (const [key, value] of was) {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      await rm(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  await cp(join(root, 'src'), join(dir, 'src'), { recursive: true, filter: (path) => !path.endsWith('.test.ts') })
  const load = (name: string) => import(pathToFileURL(join(dir, 'src', name + '.ts')).href)
  const store: typeof import('../src/store.js') = await load('store')
  const auth: typeof import('../src/auth.js') = await load('auth')
  async function start() {
    await store.flushNow()
    const runner = join(dir, 'run.mjs')
    await writeFile(runner, `
      import { http } from './src/index.ts'
      const ready = () => process.send(http.address().port)
      if (http.listening) ready()
      else http.once('listening', ready)
      process.on('message', (message) => { if (message === 'stop') process.emit('SIGTERM', 'SIGTERM') })
    `)
    child = fork(runner, { cwd: dir, execArgv: ['--import', 'tsx'], stdio: ['ignore', 'ignore', 'inherit', 'ipc'] })
    const port = await new Promise<number>((resolve, reject) => {
      child!.once('message', (port) => resolve(Number(port)))
      child!.once('error', reject)
      child!.once('exit', (code) => reject(new Error('Ошибка запуска ' + code)))
    })
    return 'http://127.0.0.1:' + port
  }
  const user = (username: string) => store.createUser({ username, displayName: username, email: null, passwordHash: '' })
  return { dir, store, auth, user, start, stop, load }
}
