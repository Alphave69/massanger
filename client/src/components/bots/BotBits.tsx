import { useEffect, useRef, useState } from 'react'
import { Check, Copy, KeyRound, TriangleAlert } from 'lucide-react'
import type { BotCommand, BotOptionType } from '../../lib/api'
import { commandUsage, copyToClipboard } from '../../lib/bots'
import { chat } from '../../lib/store'

/** Кнопка «Копировать»: пару секунд показывает галочку; не вышло — тост с подсказкой */
export function CopyButton({ text, label = 'Копировать', done = 'Скопировано', primary, small = true }: { text: string; label?: string; done?: string; primary?: boolean; small?: boolean }) {
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const copy = async () => {
    if (await copyToClipboard(text)) {
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1800)
    } else {
      chat.toast({ title: 'Не скопировалось', text: 'Буфер обмена недоступен — выдели текст и скопируй вручную', error: true })
    }
  }
  return (
    <button type="button" className={`btn ${small ? 'btn--sm ' : ''}${primary ? 'btn--primary' : 'btn--outline'} copy-btn${copied ? ' is-copied' : ''}`} onClick={() => void copy()}>
      {copied ? <Check size={15} /> : <Copy size={15} />}
      {copied ? done : label}
    </button>
  )
}

/** Подпись + значение моноширинным + «Копировать» */
export function CopyField({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="copy-field">
      <span className="set-group__title">{label}</span>
      <div className="copy-field__line">
        <code className="copy-field__value">{value}</code>
        <CopyButton text={value} />
      </div>
      {hint && <span className="copy-field__hint">{hint}</span>}
    </div>
  )
}

/** Токен показываем один раз: крупно, с копированием и предупреждением */
export function TokenBox({ name, token, reset, onDone }: { name: string; token: string; reset?: boolean; onDone: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  // появился — на виду, даже если список ботов длинный
  useEffect(() => ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), [token])
  return (
    <div ref={ref} className="token-box glow" role="alert">
      <div className="token-box__head">
        <span className="token-box__icon">
          <KeyRound size={18} />
        </span>
        <div className="token-box__title">
          <b>{reset ? 'Новый токен' : 'Токен бота'} «{name}» — сохрани его сейчас</b>
          <span>Больше мы его не покажем. Потеряешь — придётся сбросить и вписать новый в программу бота.</span>
        </div>
      </div>
      <code className="token-box__token">{token}</code>
      <div className="token-box__actions">
        <CopyButton text={token} label="Копировать токен" primary small={false} />
        <button type="button" className="btn btn--ghost" onClick={onDone}>
          Я сохранил
        </button>
      </div>
      <p className="token-box__warn">
        <TriangleAlert size={14} /> Токен — это пароль бота. Не отправляй его в чат и не выкладывай в открытый код.
        {reset && ' Старый токен уже не работает.'}
      </p>
    </div>
  )
}

const TYPE_LABEL: Record<BotOptionType, string> = {
  string: 'текст',
  integer: 'целое число',
  number: 'число',
  boolean: 'да / нет',
  user: 'человек',
  channel: 'канал',
  role: 'роль',
}

/** Слэш-команды бота — только для чтения (их задаёт программа бота) */
export function CommandList({ commands }: { commands: BotCommand[] }) {
  if (!commands.length) {
    return <p className="muted bot-cmds__empty">Команд пока нет — их регистрирует сама программа бота при запуске (PUT /commands).</p>
  }
  return (
    <ul className="bot-cmds">
      {commands.map((c) => {
        const usage = commandUsage(c)
        return (
          <li key={c.name} className="bot-cmd">
            <div className="bot-cmd__line">
              <code className="bot-cmd__name">
                /{c.name}
                {usage && <span className="bot-cmd__args"> {usage}</span>}
              </code>
              {c.description && <span className="bot-cmd__desc">{c.description}</span>}
            </div>
            {c.options?.length ? (
              <ul className="bot-cmd__opts">
                {c.options.map((o) => (
                  <li key={o.name}>
                    <code>{o.name}</code>
                    <span className="bot-cmd__type">
                      {TYPE_LABEL[o.type] ?? o.type}
                      {o.required ? '' : ', можно не указывать'}
                    </span>
                    {o.description && <span className="bot-cmd__odesc">— {o.description}</span>}
                  </li>
                ))}
              </ul>
            ) : null}
          </li>
        )
      })}
    </ul>
  )
}
