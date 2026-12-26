import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { createMusicStream } from '../src/lib/musicStream.js'

class Player extends EventTarget {
  src = ''
  plays = 0
  paused = true
  ended = false
  error = null
  play() {
    this.plays++
    this.paused = false
    return Promise.resolve()
  }
  pause() { this.paused = true }
  removeAttribute() { this.src = '' }
  load() {}
}

test('Прежний ключ восстанавливает поток после пяти обрывов, здоровый поток не перезапускается', async () => {
  const stream = createMusicStream(1)
  const p = new Player()
  const audio = p as unknown as HTMLAudioElement
  stream.sync(audio, 'track-a')
  stream.sync(audio, 'track-a')
  assert.equal(p.plays, 1)
  for (let i = 0; i < 7; i++) {
    p.dispatchEvent(new Event('error'))
    p.dispatchEvent(new Event('ended'))
    await wait(5)
  }
  assert.equal(p.plays, 6)
  stream.sync(audio, 'track-a')
  assert.equal(p.plays, 7)
  p.dispatchEvent(new Event('playing'))
  stream.sync(audio, 'track-a')
  assert.equal(p.plays, 7)
  p.dispatchEvent(new Event('error'))
  stream.sync(audio, 'track-b')
  await wait(10)
  assert.equal(p.plays, 8)
  assert.equal(p.src, '/api/music/stream/track-b')
  p.dispatchEvent(new Event('error'))
  stream.sync(null, null)
  await wait(10)
  assert.equal(p.plays, 8)
  assert.equal(p.src, '')
})
