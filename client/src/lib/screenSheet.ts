import { create } from 'zustand'
import type { VoiceMenuAnchor } from './voiceMenu'

/** Окошко «что и как показать» перед демонстрацией экрана: качество, кадры, режим и кнопка «Поделиться» */
export const useScreenSheet = create<{ open: { anchor: VoiceMenuAnchor; seq: number } | null }>(() => ({ open: null }))

let seq = 0

export const screenSheet = {
  /** У кнопки «Экран»: над ней (кнопки звонка внизу) или под ней, если сверху места нет */
  openAt(el: Element) {
    const r = el.getBoundingClientRect()
    useScreenSheet.setState({ open: { anchor: { kind: 'rect', left: r.left, right: r.right, top: r.top, bottom: r.bottom }, seq: ++seq } })
  },
  toggleAt(el: Element) {
    if (useScreenSheet.getState().open) screenSheet.close()
    else screenSheet.openAt(el)
  },
  close: () => useScreenSheet.getState().open && useScreenSheet.setState({ open: null }),
}
