import type { RnnoiseWorkletNode } from '@sapphi-red/web-noise-suppressor'
import workletUrl from '@sapphi-red/web-noise-suppressor/rnnoiseWorklet.js?url'
import wasmUrl from '@sapphi-red/web-noise-suppressor/rnnoise.wasm?url'
import wasmSimdUrl from '@sapphi-red/web-noise-suppressor/rnnoise_simd.wasm?url'

/**
 * «Усиленное» шумоподавление — RNNoise (нейросеть xiph.org, wasm-сборка из @sapphi-red/web-noise-suppressor).
 * Работает в AudioWorklet, то есть в аудиопотоке: главный поток не грузит и в свёрнутой вкладке не тормозит.
 * Файлы (≈150 КБ wasm + ≈65 КБ обработчик) лежат в /assets и скачиваются только когда режим выбран.
 * Нейросети нужны 48 кГц — AudioContext для микрофона создаём через audioContext48k()
 */

/** 48 кГц нужны RNNoise; WebRTC и «воротам» частота не важна, под устройство вывода браузер пересчитает сам */
export function audioContext48k(): AudioContext {
  try {
    return new AudioContext({ sampleRate: 48_000 })
  } catch {
    return new AudioContext() // совсем старый браузер: «усиленное» не включится (см. ниже), остальное работает
  }
}

let wasm: Promise<ArrayBuffer> | null = null
const modules = new WeakMap<BaseAudioContext, Promise<void>>()

/** Узел RNNoise для этого контекста (моно). Не загрузилось (нет сети, старый браузер) — исключение, вызывающий живёт без него */
export async function createDenoise(ctx: AudioContext): Promise<RnnoiseWorkletNode> {
  if (ctx.sampleRate !== 48_000) throw new Error(`RNNoise нужны 48 кГц, а AudioContext работает на ${ctx.sampleRate}`)
  const lib = await import('@sapphi-red/web-noise-suppressor')
  wasm ??= lib.loadRnnoise({ url: wasmUrl, simdUrl: wasmSimdUrl }, { signal: AbortSignal.timeout?.(20_000) }).then((bin) => {
    // старый сервер отдаёт страницу вместо незнакомого файла — в wasm такое не превратится
    if (!WebAssembly.validate(bin)) throw new Error('rnnoise.wasm повреждён или вместо него пришла страница')
    return bin
  })
  const binary = await wasm.catch((err) => {
    wasm = null // в следующий раз попробуем скачать заново
    throw err
  })
  let mod = modules.get(ctx)
  if (!mod) {
    mod = ctx.audioWorklet.addModule(workletUrl)
    modules.set(ctx, mod)
    mod.catch(() => modules.delete(ctx))
  }
  await mod
  const node = new lib.RnnoiseWorkletNode(ctx, { maxChannels: 1, wasmBinary: binary })
  // голос — моно: стереомикрофон сводим в один канал до нейросети, чтобы не считать дважды
  node.channelCount = 1
  node.channelCountMode = 'explicit'
  return node
}
