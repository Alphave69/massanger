import { BadgeCheck } from 'lucide-react'
import type { User } from '../lib/api'

/**
 * Метки рядом с именем: «БОТ», «галочка» и т.п. Ставить сразу после displayName везде, где показывается имя.
 */
export function UserTags({ user, size = 14 }: { user: User; size?: number }) {
  if (!user.verified && !user.bot) return null
  return (
    <span className="user-tags">
      {user.bot && <BotTag size={size} />}
      {user.verified && (
        <span className="vcheck" data-tip="Подтверждённый аккаунт" aria-label="Подтверждённый аккаунт" role="img">
          <BadgeCheck size={size} fill="currentColor" stroke="var(--vcheck-ink, #000)" strokeWidth={2.2} />
        </span>
      )}
    </span>
  )
}

/** Значок «БОТ»: высота — под размер галочки рядом */
export function BotTag({ size = 14 }: { size?: number }) {
  return (
    <span className="bot-tag" style={{ fontSize: Math.max(8.5, Math.round(size * 0.66 * 10) / 10) }} data-tip="Бот — программа, а не человек" aria-label="Бот">
      БОТ
    </span>
  )
}
