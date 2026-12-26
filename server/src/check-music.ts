// npm run check-music [название] — проверить ключ Яндекс Музыки: поиск и скачивание песни целиком
import './env.js'
import { yandexAudio, yandexReady, yandexSearch } from './yandexMusic.js'

if (!yandexReady) {
  console.log('\n❌ В server/.env нет строки YANDEX_MUSIC_TOKEN=… — Яндекс Музыка не подключена (как получить ключ — DEPLOY.md, «Музыка в голосе»)\n')
  process.exit(1)
}
try {
  const track = await yandexSearch(process.argv[2] || 'Кино Группа крови')
  if (!track) throw new Error('поиск ничего не нашёл')
  console.log(`\n✅ Ключ принят, поиск работает: ${track.title}`)
  const audio = await yandexAudio(track.id)
  await audio.dispose()
  console.log(`✅ Песня скачалась целиком: ${(audio.size / 1024 / 1024).toFixed(1)} МБ — музыка с Яндекса будет играть\n`)
} catch (err) {
  console.log(`\n❌ Не получилось: ${(err as Error).message}\n`)
  process.exit(1)
}
