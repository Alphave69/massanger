import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { describeTrack, directLink, isYandexLink, pickVariant, yandexTrackId } from './yandexMusic.js'

test('ссылка на песню → её id', () => {
  assert.equal(yandexTrackId('https://music.yandex.ru/album/37155406/track/140416083?utm_source=desktop&utm_medium=copy_link'), '140416083')
  assert.equal(yandexTrackId('https://music.yandex.ru/track/153972356'), '153972356')
  assert.equal(yandexTrackId('http://music.yandex.com/album/1/track/22'), '22')
  // альбом, плейлист, чужой сайт — не песня
  assert.equal(yandexTrackId('https://music.yandex.ru/album/37155406'), null)
  assert.equal(yandexTrackId('https://music.yandex.ru/users/x/playlists/3'), null)
  assert.equal(yandexTrackId('https://evil.example/?u=https://music.yandex.ru/track/1'), null)
  assert.equal(isYandexLink('https://music.yandex.ru/album/37155406'), true)
  assert.equal(isYandexLink('https://music.yandex.ru.evil.example/track/1'), false)
})

test('название и ссылка на страницу', () => {
  assert.deepEqual(describeTrack({ id: 5, title: 'Песня', version: 'Remix', durationMs: 185_400, artists: [{ name: 'А' }, { name: 'Б' }], albums: [{ id: 7 }] }), {
    id: '5',
    title: 'А, Б — Песня (Remix)',
    duration: 185,
    url: 'https://music.yandex.ru/album/7/track/5',
  })
  assert.deepEqual(describeTrack({ id: '9' }), { id: '9', title: 'Без названия', duration: null, url: 'https://music.yandex.ru/track/9' })
})

test('вариант для скачивания: MP3 от 192, отрывки не берём', () => {
  const v = (codec: string, bitrateInKbps: number, preview = false) => ({ codec, bitrateInKbps, preview, downloadInfoUrl: `u${bitrateInKbps}` })
  assert.equal(pickVariant([v('mp3', 320), v('aac', 256), v('mp3', 192), v('mp3', 128)])?.bitrateInKbps, 192)
  assert.equal(pickVariant([v('mp3', 128), v('aac', 192)])?.bitrateInKbps, 128)
  assert.equal(pickVariant([v('mp3', 192, true), v('aac', 64)]), undefined)
})

test('прямая ссылка: подпись и оба вида ответа', () => {
  const sign = createHash('md5').update('XGRlBW9FXlekgbPrRHuSiA' + 'rmusic/U2Fs/abc' + 'deadbeef').digest('hex')
  const want = `https://s1.storage.yandex.net/get-mp3/${sign}/0005f/rmusic/U2Fs/abc`
  assert.equal(directLink('{"s":"deadbeef","ts":"0005f","path":"/rmusic/U2Fs/abc","host":"s1.storage.yandex.net"}'), want)
  assert.equal(directLink('<download-info><host>s1.storage.yandex.net</host><path>/rmusic/U2Fs/abc</path><ts>0005f</ts><region>-1</region><s>deadbeef</s></download-info>'), want)
  assert.throws(() => directLink('{"host":"s1.storage.yandex.net"}'), /нет поля path/)
})
