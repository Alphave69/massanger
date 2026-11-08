import type { KeyboardEvent } from 'react'
import { setSetting, useSettings, type Settings } from '../../lib/settings'

/**
 * Кнопки качества демонстрации экрана — одни и те же в окошке перед показом, в меню своей плитки
 * (меняют качество на лету) и в настройках. Выбор запоминается в настройках
 */

interface SegOption<T extends string | number> {
  value: T
  label: string
  /** Подсказка (title) на кнопке */
  hint?: string
}

/** Ряд кнопок-переключателей: один выбран; стрелки ←/→ переключают с клавиатуры */
export function Seg<T extends string | number>({ label, value, options, onChange }: { label?: string; value: T; options: SegOption<T>[]; onChange: (v: T) => void }) {
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    e.preventDefault()
    const i = options.findIndex((o) => o.value === value)
    const next = options[(i + (e.key === 'ArrowRight' ? 1 : options.length - 1)) % options.length]
    onChange(next.value)
    e.currentTarget.querySelector<HTMLElement>(`[data-seg="${next.value}"]`)?.focus()
  }
  return (
    <div className="seg-row">
      {label && <span className="seg-row__label">{label}</span>}
      <div className="seg" role="radiogroup" aria-label={label} onKeyDown={onKey}>
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            role="radio"
            data-seg={o.value}
            aria-checked={o.value === value}
            tabIndex={o.value === value ? 0 : -1}
            title={o.hint}
            className={`seg__btn${o.value === value ? ' is-active' : ''}`}
            onClick={() => onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  )
}

export const QUALITY_OPTIONS: SegOption<Settings['screenQuality']>[] = [
  { value: '720', label: '720p', hint: 'Легче всего для процессора и интернета' },
  { value: '1080', label: '1080p', hint: 'Как обычно: чёткий текст' },
  { value: 'source', label: 'Исходное', hint: 'Без уменьшения — тяжело для процессора и интернета' },
]

export const FPS_OPTIONS: SegOption<Settings['screenFps']>[] = [
  { value: 15, label: '15', hint: 'Экономно — для текста и слайдов' },
  { value: 30, label: '30', hint: 'Как обычно' },
  { value: 60, label: '60', hint: 'Для игр — сильно грузит процессор' },
]

export const MODE_OPTIONS: SegOption<Settings['screenMode']>[] = [
  { value: 'smooth', label: 'Плавно', hint: 'Игры и видео: держим кадры' },
  { value: 'sharp', label: 'Чётко', hint: 'Текст и код: держим резкость' },
]

/** Качество, кадры и режим; live — демонстрация уже идёт и выбор применяется на лету */
export function ScreenQualityChips({ live }: { live?: boolean }) {
  const quality = useSettings((s) => s.screenQuality)
  const fps = useSettings((s) => s.screenFps)
  const mode = useSettings((s) => s.screenMode)
  return (
    <div className="sq">
      <Seg label="Разрешение" value={quality} options={QUALITY_OPTIONS} onChange={(v) => setSetting('screenQuality', v)} />
      <Seg label="Кадров в секунду" value={fps} options={FPS_OPTIONS} onChange={(v) => setSetting('screenFps', v)} />
      {fps === 60 && <p className="sq__note">60 к/с сильно грузит процессор — для игр на мощном компьютере</p>}
      <Seg label="Режим" value={mode} options={MODE_OPTIONS} onChange={(v) => setSetting('screenMode', v)} />
      {live && <p className="sq__note">Снизить качество можно на лету, повысить — при следующем запуске демонстрации</p>}
    </div>
  )
}
