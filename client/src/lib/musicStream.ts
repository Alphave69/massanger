/** Повторы привязаны к конкретному плееру и ключу. Новое состояние после переподключения
 * восстанавливает и прежний поток, даже если его пять попыток уже исчерпаны. */
export function createMusicStream(delay = 1500) {
  let audio: HTMLAudioElement | null = null
  let key: string | null = null
  let attempts = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function reset() {
    clearTimeout(timer)
    timer = undefined
    attempts = 0
  }

  function play() {
    if (!audio || !key) return
    const current = audio
    const expected = key
    audio.src = '/api/music/stream/' + key
    void audio.play().catch(() => {
      if (current === audio && expected === key) retry()
    })
  }

  function retry() {
    if (!key || !audio || timer !== undefined || attempts >= 5) return
    attempts++
    timer = setTimeout(() => {
      timer = undefined
      play()
    }, delay)
  }

  function sync(next: HTMLAudioElement | null, nextKey: string | null) {
    if (next === audio && key === nextKey && (!key || (audio && !audio.error && !audio.ended && !audio.paused && attempts === 0))) return
    reset()
    if (audio && (audio !== next || !nextKey)) {
      audio.removeEventListener('error', retry)
      audio.removeEventListener('ended', retry)
      audio.removeEventListener('playing', reset)
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      audio = null
    }
    key = nextKey
    if (!nextKey || !next) return
    if (audio !== next) {
      audio = next
      audio.addEventListener('error', retry)
      audio.addEventListener('ended', retry)
      audio.addEventListener('playing', reset)
    }
    play()
  }

  return { sync }
}
