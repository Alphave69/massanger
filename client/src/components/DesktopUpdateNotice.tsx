import { useState } from 'react'
import { Download, X } from 'lucide-react'
import { isDesktopApp } from '../lib/platform'

/**
 * Старые сборки приложения для Windows искали обновления в открытом релизе GitHub — теперь он закрыт,
 * и сами они больше не обновятся. Новые сборки берут обновления с нашего сайта и ставят отметку
 * updatesFromSite (desktop/src/preload.js). Без отметки просим один раз скачать новую версию.
 */
const HIDE_KEY = 'nuntius.updateNotice.hiddenAt'
const HIDE_MS = 3 * 24 * 60 * 60_000 // «Позже» — снова напомним через 3 дня

function needsReinstall() {
  if (!isDesktopApp()) return false
  if ((window as { nuntiusDesktop?: { updatesFromSite?: boolean } }).nuntiusDesktop?.updatesFromSite) return false
  try {
    return Date.now() - Number(localStorage.getItem(HIDE_KEY) || 0) > HIDE_MS
  } catch {
    return true
  }
}

export function DesktopUpdateNotice() {
  const [shown, setShown] = useState(needsReinstall)
  if (!shown) return null

  const hide = () => {
    try {
      localStorage.setItem(HIDE_KEY, String(Date.now()))
    } catch {
      // хранилище недоступно — просто прячем до перезапуска
    }
    setShown(false)
  }

  return (
    <aside className="update-note" role="status">
      <button className="update-note__close" onClick={hide} aria-label="Напомнить позже">
        <X size={15} />
      </button>
      <b>Обнови приложение</b>
      <p>Эта версия больше не обновляется сама. Скачай новую один раз и установи поверх — дальше всё снова будет обновляться автоматически.</p>
      {/* target=_blank: приложение открывает такие ссылки в обычном браузере, и файл скачивается там */}
      <a className="btn btn--primary update-note__btn" href={`${location.origin}/download/Nuntius-Setup.exe`} target="_blank" rel="noopener noreferrer" onClick={hide}>
        <Download size={16} /> Скачать новую версию
      </a>
    </aside>
  )
}
