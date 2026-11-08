import { useEffect, useRef, useState, type ChangeEvent, type ClipboardEvent } from 'react'

const LENGTH = 6

/** Оставить только цифры: из письма код приходит с пробелами, дефисами, табуляциями, а то и с текстом («Ваш код: 123 456») */
export const onlyDigits = (text: string) => text.replace(/\D/g, '')

interface Props {
  value: string
  onChange: (value: string) => void
  /** Вызывается, как только введены все 6 цифр */
  onComplete?: (value: string) => void
  autoFocus?: boolean
  /** Идёт проверка: клетки тусклые, ввод не принимается, но фокус остаётся — после ошибки можно сразу печатать снова */
  disabled?: boolean
}

/**
 * Шесть клеток для кода из письма. Внутри — одно невидимое поле: работают набор по цифре, Backspace,
 * вставка целиком (Ctrl+V, Shift+Insert, правая кнопка) и автоподстановка кода из SMS/почты.
 * Вставленный текст чистим до цифр и подставляем вместо набранного; как только цифр шесть — onComplete.
 */
export function CodeInput({ value, onChange, onComplete, autoFocus, disabled }: Props) {
  const ref = useRef<HTMLInputElement>(null)

  const commit = (digits: string) => {
    const next = digits.slice(0, LENGTH)
    onChange(next)
    if (next.length === LENGTH && next !== value) onComplete?.(next)
  }

  const handleInput = (e: ChangeEvent<HTMLInputElement>) => {
    if (disabled) return
    const raw = e.target.value
    let digits = onlyDigits(raw)
    // Вставилось сразу много (автоподстановка на Android, перетаскивание текста) и цифр вышло больше шести:
    // берём код из вставленного куска, а не приклеиваем его к набранному. Кусок заканчивается там, где курсор
    if (raw.length - value.length > 1 && digits.length > LENGTH) {
      const beforeCaret = onlyDigits(raw.slice(0, e.target.selectionStart ?? raw.length))
      if (beforeCaret.length >= LENGTH) digits = beforeCaret.slice(-LENGTH)
    }
    commit(digits)
  }

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>) => {
    if (disabled) return
    const digits = onlyDigits(e.clipboardData.getData('text'))
    // цифр нет — пусть браузер вставляет как обычно, onChange всё равно ничего не оставит
    if (!digits) return
    e.preventDefault()
    // вставленный код заменяет набранное целиком — иначе он приклеился бы к уже введённым цифрам
    commit(digits)
  }

  return (
    <div className={`code-input${disabled ? ' is-disabled' : ''}`} onClick={() => ref.current?.focus()}>
      {Array.from({ length: LENGTH }, (_, i) => (
        <span key={i} className={`code-input__cell${i < value.length ? ' is-filled' : ''}${i === Math.min(value.length, LENGTH - 1) ? ' is-active' : ''}`}>
          {value[i] ?? ''}
        </span>
      ))}
      <input
        ref={ref}
        className="code-input__field"
        type="text"
        value={value}
        inputMode="numeric"
        pattern="[0-9]*"
        autoComplete="one-time-code"
        autoCorrect="off"
        spellCheck={false}
        aria-label="Код из письма"
        autoFocus={autoFocus}
        // не disabled: иначе поле теряет фокус, и после неверного кода человек печатает в пустоту
        readOnly={disabled}
        aria-disabled={disabled}
        onChange={handleInput}
        onPaste={handlePaste}
      />
    </div>
  )
}

/** Обратный отсчёт до повторной отправки кода */
export function useCountdown() {
  const [left, setLeft] = useState(0)
  useEffect(() => {
    if (left <= 0) return
    const t = window.setTimeout(() => setLeft((s) => s - 1), 1000)
    return () => window.clearTimeout(t)
  }, [left])
  return [left, setLeft] as const
}
