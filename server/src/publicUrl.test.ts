import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isPublicUrl } from './publicUrl.js'

// Адреса — числами: проверка не должна зависеть от DNS и интернета
test('внутрь сервера и в локальную сеть — нельзя', async () => {
  for (const url of [
    'http://127.0.0.1:3001/api/state',
    'http://localhost/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://10.0.0.5/a.mp3',
    'http://192.168.1.1/',
    'http://172.16.0.1/',
    'http://169.254.169.254/latest/meta-data/',
    'http://0.0.0.0/',
    'http://[fe80::1]/',
    'http://[fd00::1]/',
  ]) {
    assert.equal(await isPublicUrl(url), false, url)
  }
})

test('не http(s), логин в адресе, мусор — нельзя', async () => {
  for (const url of ['file:///etc/passwd', 'ftp://8.8.8.8/a.mp3', 'concat:a|b', 'http://user:pass@8.8.8.8/', '-o /tmp/x', '', 'http://']) {
    assert.equal(await isPublicUrl(url), false, url)
  }
})

test('обычный адрес в интернете — можно', async () => {
  assert.equal(await isPublicUrl('https://8.8.8.8/song.mp3'), true)
  assert.equal(await isPublicUrl('http://[2001:4860:4860::8888]/song.mp3'), true)
})
