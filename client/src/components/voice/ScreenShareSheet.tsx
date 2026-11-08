import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MonitorUp } from 'lucide-react'
import { useIsMobile } from '../../lib/mobile'
import { screenSheet, useScreenSheet } from '../../lib/screenSheet'
import { uiZoom } from '../../lib/settings'
import { useSheetSwipe } from '../../lib/swipe'
import { toggleScreen, useVoice } from '../../lib/voice'
import type { VoiceMenuAnchor } from '../../lib/voiceMenu'
import { ScreenQualityChips } from './ScreenQuality'

/**
 * Окошко перед демонстрацией экрана: разрешение, кадры, режим — и «Поделиться». Щелчок по «Поделиться» —
 * тот самый жест пользователя, по которому браузер даёт выбрать экран (поэтому выбор качества идёт до него,
 * а не после). На телефоне — шторкой снизу. Выбор запоминается в настройках
 */
export function ScreenShareSheet() {
  const open = useScreenSheet((s) => s.open)
  const sheet = useIsMobile()
  const roomId = useVoice((s) => s.roomId)
  const sharing = useVoice((s) => Boolean(s.localScreen))

  // Вышли из голоса или демонстрация уже идёт — окошко ни к чему
  useEffect(() => {
    if (!roomId || sharing) screenSheet.close()
  }, [roomId, sharing])

  if (!open || !roomId || sharing) return null
  return createPortal(
    <div className="zoomed vmenu-layer">
      {sheet && <div className="vmenu-backdrop" onClick={() => screenSheet.close()} aria-hidden="true" />}
      <SheetPop key={open.seq} anchor={open.anchor} sheet={sheet} />
    </div>,
    document.body,
  )
}

const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max))

function SheetPop({ anchor, sheet }: { anchor: VoiceMenuAnchor; sheet: boolean }) {
  const popRef = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null)
  useSheetSwipe(popRef, () => screenSheet.close(), sheet, () => popRef.current?.parentElement?.querySelector<HTMLElement>('.vmenu-backdrop'))

  // Над кнопкой «Экран» (она внизу сцены), по центру неё; не влезает — под ней. Координаты окна → CSS-пиксели слоя
  useLayoutEffect(() => {
    const el = popRef.current
    if (!el || sheet) return
    const k = uiZoom()
    const w = el.offsetWidth
    const h = el.offsetHeight
    const vw = window.innerWidth / k
    const vh = window.innerHeight / k
    let left: number
    let top: number
    if (anchor.kind === 'point') {
      left = anchor.x / k - w / 2
      top = anchor.y / k - h - 8
    } else {
      left = (anchor.left + anchor.right) / 2 / k - w / 2
      const above = anchor.top / k - h - 8
      top = above < 8 ? anchor.bottom / k + 8 : above
    }
    setPos({ left: clamp(left, 8, vw - w - 8), top: clamp(top, 8, vh - h - 8) })
  }, [anchor, sheet])

  // Фокус — на кнопку «Поделиться» (Enter сразу делится); на телефоне не нужен
  const placed = pos !== null
  useEffect(() => {
    if (placed && !sheet) popRef.current?.querySelector<HTMLElement>('.sshare__go')?.focus({ preventScroll: true })
  }, [placed, sheet])

  // Закрыть: клик мимо (кроме самой кнопки «Экран» — она сама и открывает, и закрывает), Esc, смена размера, уход из окна
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const t = e.target
      if (t instanceof Node && popRef.current?.contains(t)) return
      if (t instanceof Element && t.closest('.vmenu-backdrop, [data-sshare-trigger]')) return
      screenSheet.close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      screenSheet.close()
    }
    const width = window.innerWidth
    const onResize = () => (!sheet || window.innerWidth !== width) && screenSheet.close()
    const shut = () => screenSheet.close()
    window.addEventListener('pointerdown', onDown, true)
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('resize', onResize)
    window.addEventListener('blur', shut)
    return () => {
      window.removeEventListener('pointerdown', onDown, true)
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('resize', onResize)
      window.removeEventListener('blur', shut)
    }
  }, [sheet])

  const share = () => {
    screenSheet.close()
    void toggleScreen()
  }

  return (
    <div
      ref={popRef}
      className={`vmenu sshare${sheet ? ' vmenu--sheet' : ''}`}
      role="dialog"
      aria-label="Демонстрация экрана"
      style={sheet ? undefined : { left: pos?.left ?? -9999, top: pos?.top ?? 0, visibility: pos ? 'visible' : 'hidden' }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {sheet && <span className="vmenu__grip" aria-hidden="true" />}
      <div className="vmenu__label">
        <MonitorUp size={12} /> Демонстрация экрана
      </div>
      <ScreenQualityChips />
      <button type="button" className="btn btn--primary sshare__go" onClick={share}>
        <MonitorUp size={16} /> Поделиться
      </button>
    </div>
  )
}
