import type { HistoryMode, Message, MessagePage } from './api'

export const WINDOW_SIZE = 300
export type PageEdges = Pick<MessagePage, 'hasOlder' | 'hasNewer'>

/** Одно окно запроса. Пока сервер готовит историю, запоминаем только последнее
 * изменение каждого сообщения и порядок новых сообщений, без привязки к часам. */
export class HistoryLoad {
  readonly changes = new Map<string, Message | null>()
  readonly added = new Set<string>()

  add(message: Message) {
    if (this.added.has(message.id) || this.changes.get(message.id) === null) return false
    this.added.add(message.id)
    if (!this.changes.has(message.id)) this.changes.set(message.id, message)
    return true
  }

  update(message: Message) {
    if (this.changes.get(message.id) !== null) this.changes.set(message.id, message)
  }

  remove(id: string) {
    this.changes.set(id, null)
  }

  merge(mode: HistoryMode, page: MessagePage, current: Message[], edges?: PageEdges): MessagePage {
    const before = mode === 'before'
    const after = mode === 'after'
    let hasOlder = after ? Boolean(edges?.hasOlder) : page.hasOlder
    let hasNewer = before ? Boolean(edges?.hasNewer) : page.hasNewer
    const base = before ? [...page.messages, ...current] : after ? [...current, ...page.messages] : page.messages
    const merged = new Map<string, Message>()
    for (const m of base) {
      const updated = this.changes.get(m.id)
      if (updated !== null) merged.set(m.id, updated ?? m)
    }
    // Не склеиваем старый отрезок истории с новыми сообщениями через пропуск.
    if (!hasNewer) {
      for (const id of this.added) {
        const message = this.changes.get(id)
        if (message) merged.set(id, message)
      }
    }
    let messages = Array.from(merged.values())
    if (messages.length > WINDOW_SIZE) {
      if (before) {
        messages = messages.slice(0, WINDOW_SIZE)
        hasNewer = true
      } else {
        messages = messages.slice(-WINDOW_SIZE)
        hasOlder = true
      }
    }
    return { messages, hasOlder, hasNewer }
  }
}
