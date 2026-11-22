import { useEffect, useRef, useState } from 'react'
import { api, ApiError } from '../lib/api'
import { connectRealtime } from '../lib/realtime'
import { onUnseenBadges } from '../lib/badges'
import { initVoice, resetVoice } from '../lib/voice'
import { activeChannelId, chat, useChat } from '../lib/store'
import { ui, useUi } from '../lib/ui'
import { msgUi, useMsgUi } from '../lib/msgActions'
import { isMobile, trackBackButton, trackViewport, useIsMobile } from '../lib/mobile'
import { useShellSwipe } from '../lib/shellSwipe'
import { Dock } from './Dock'
import { HomeSidebar } from './HomeSidebar'
import { GuildSidebar } from './GuildSidebar'
import { FriendsPage } from './FriendsPage'
import { ChatView } from './ChatView'
import { MemberList } from './MemberList'
import { DmProfile } from './DmProfile'
import { Toasts } from './Toasts'
import { DesktopUpdateNotice } from './DesktopUpdateNotice'
import { Modals } from './Modals'
import { ProfileCard } from './ProfileCard'
import { MiniSphere } from './MiniSphere'
import { Settings } from './settings/Settings'
import { ServerSettings } from './guild/ServerSettings'
import { ChannelModal } from './guild/ChannelModal'
import { GroupModal } from './groups/GroupModal'
import { IncomingCall } from './voice/IncomingCall'
import { VoiceChannelView } from './voice/VoiceChannelView'
import { EggLayer } from './eggs/EggLayer'
import { BadgeCelebration } from './badges/BadgeCelebration'
import { MessageMenu } from './chat/MessageMenu'
import { ForwardModal } from './chat/ForwardModal'
import { VoiceUserMenu } from './voice/VoiceUserMenu'
import { ScreenShareSheet } from './voice/ScreenShareSheet'
import { MusicModal } from './voice/MusicModal'
import { MediaHelp } from './voice/MediaHelp'
import { useVoiceMenu, voiceMenu } from '../lib/voiceMenu'
import { closeMediaHelp, useMediaHelp } from '../lib/mediaHelp'
import { lightbox, useLightbox } from '../lib/lightbox'
import { setUploadLimits } from '../lib/uploads'
import { Lightbox } from './chat/Lightbox'
import { AddBotModal } from './bots/AddBotModal'
import { bots, takeAddBotLink } from '../lib/bots'

interface Props {
  onLogout: () => void
}

/** Латынь под сферой, пока грузимся: Nuntius — «вестник» по-латыни */
const QUOTES: [string, string][] = [
  ['Festina lente', 'Поспешай медленно'],
  ['Verba volant, scripta manent', 'Слова улетают, написанное остаётся'],
  ['Dum spiro, spero', 'Пока дышу — надеюсь'],
  ['Carpe diem', 'Лови момент'],
  ['Per aspera ad astra', 'Через тернии к звёздам'],
  ['Veni, vidi, vici', 'Пришёл, увидел, победил'],
  ['Memento mori', 'Помни о смерти (но сначала ответь на сообщения)'],
  ['Alea iacta est', 'Жребий брошен'],
  ['Tempus fugit', 'Время бежит'],
  ['Nuntius', 'Вестник — это ты'],
]

/** Телефон: открыто что-то, что закрывает кнопка «Назад» (окно, шторка, настройки, панель справа, сам чат) */
function hasOpenLayer() {
  const u = useUi.getState()
  const m = useMsgUi.getState()
  if (useLightbox.getState().open || useVoiceMenu.getState().menu || useMediaHelp.getState().denied) return true
  return Boolean(
    m.menu || m.forward || u.channelModal || u.botModal || u.groupModal || u.modal || u.profile || u.settings || u.serverSettings || u.asideOpen || u.mobileMain,
  )
}

/** Поверх главного экрана открыто окно, шторка или настройки — свайпы главного экрана ждут */
function hasOverlay() {
  const u = useUi.getState()
  const m = useMsgUi.getState()
  if (useLightbox.getState().open || useVoiceMenu.getState().menu || useMediaHelp.getState().denied) return true
  return Boolean(m.menu || m.forward || u.channelModal || u.botModal || u.groupModal || u.modal || u.profile || u.settings || u.serverSettings)
}

/** «Назад» на телефоне: закрываем то, что лежит сверху */
function closeTopLayer() {
  const u = useUi.getState()
  const m = useMsgUi.getState()
  if (useLightbox.getState().open) lightbox.close()
  else if (useVoiceMenu.getState().menu) voiceMenu.close()
  else if (useMediaHelp.getState().denied) closeMediaHelp()
  else if (m.menu) msgUi.closeMenu()
  else if (m.forward) msgUi.closeForward()
  else if (u.channelModal) ui.closeChannelModal()
  else if (u.botModal) ui.closeBotModal()
  else if (u.groupModal) ui.closeGroupModal()
  else if (u.modal) ui.closeModal()
  else if (u.profile) ui.hideProfile()
  // в настройках — сначала из раздела к списку разделов, потом закрыть
  else if ((u.serverSettings || u.settings) && !u.settingsList) ui.settingsBack()
  else if (u.serverSettings) ui.closeServerSettings()
  else if (u.settings) ui.closeSettings()
  else if (u.asideOpen) ui.closeAside()
  else ui.showNav()
}

export function Shell({ onLogout }: Props) {
  const ready = useChat((s) => s.ready)
  const view = useChat((s) => s.view)
  const connected = useChat((s) => s.connected)
  const asideOpen = useUi((s) => s.asideOpen)
  const mobileMain = useUi((s) => s.mobileMain)
  const mobile = useIsMobile()
  const settingsOpen = useUi((s) => s.settings !== null || s.serverSettings !== null)
  // Открыт голосовой канал сервера — в середине «сцена» звонка вместо чата
  const voiceChannel = useChat((s) => {
    if (s.view.kind !== 'guild') return undefined
    const id = activeChannelId(s)
    const guild = s.guilds.find((g) => g.id === (s.view as { guildId: string }).guildId)
    const channel = guild?.channels.find((c) => c.id === id)
    return channel?.type === 'voice' ? channel : undefined
  })
  const viewGuild = useChat((s) => (s.view.kind === 'guild' ? s.guilds.find((g) => g.id === (s.view as { guildId: string }).guildId) : undefined))
  const totalUnread = useChat((s) => Object.values(s.unread).reduce((a, b) => a + b, 0))
  const [quote] = useState(() => QUOTES[Math.floor(Math.random() * QUOTES.length)])
  const [stateFailed, setStateFailed] = useState(false)
  const shellRef = useRef<HTMLDivElement>(null)

  // Телефон: свайпы — чат ↔ список, панель справа
  useShellSwipe(shellRef, ready && mobile, hasOverlay)

  useEffect(() => {
    let alive = true
    let retry = 0
    let tries = 0
    const load = () => {
      retry = 0
      api
        .state()
        .then((state) => {
          if (!alive) return
          chat.init(state)
          initVoice(state.voice, state.rings)
          setUploadLimits(state.uploads)
          onUnseenBadges(state.badgesUnseen)
          setStateFailed(false)
        })
        .catch((err) => {
          if (!alive) return
          if (err instanceof ApiError && err.status === 401) {
            onLogout()
            return
          }
          // Обрыв, 502 пока сервер перезапускается, «висящий» ответ — не застываем на заставке, а пробуем ещё
          // (состояние могло уже прийти при переподключении сокета — тогда хватит)
          if (useChat.getState().ready) return
          setStateFailed(true)
          retry = window.setTimeout(load, [1000, 2000, 4000, 8000][tries++] ?? 10_000)
        })
    }
    load()
    // сеть вернулась — не ждём конца паузы
    const onOnline = () => {
      if (!retry) return
      window.clearTimeout(retry)
      load()
    }
    window.addEventListener('online', onOnline)
    const stop = connectRealtime(onLogout)
    return () => {
      alive = false
      window.clearTimeout(retry)
      window.removeEventListener('online', onOnline)
      resetVoice() // выход из аккаунта — выходим и из голоса
      stop()
      chat.reset()
      bots.reset() // скрытые ответы ботов — только до выхода
      ui.reset() // иначе после выхода и нового входа сразу открылись бы настройки
      msgUi.reset()
    }
  }, [onLogout])

  // Вернулся во вкладку — открытый канал считается прочитанным
  useEffect(() => {
    // (на телефоне — только если на экране сам чат, а не список)
    const onVisible = () => !document.hidden && (!isMobile() || useUi.getState().mobileMain) && chat.markRead()
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [])

  useEffect(() => {
    document.title = totalUnread ? `(${totalUnread}) Nuntius` : 'Nuntius'
  }, [totalUnread])

  // Телефон: место над клавиатурой и кнопка «Назад» (закрывает открытое, из чата — к списку, а не уводит с сайта)
  useEffect(() => trackViewport(), [])
  useEffect(() => {
    const back = trackBackButton(hasOpenLayer, closeTopLayer)
    const offUi = useUi.subscribe(back.sync)
    const offMsg = useMsgUi.subscribe(back.sync)
    const offVoiceMenu = useVoiceMenu.subscribe(back.sync)
    const offMediaHelp = useMediaHelp.subscribe(back.sync)
    const offLightbox = useLightbox.subscribe(back.sync)
    return () => {
      offLightbox()
      offUi()
      offMsg()
      offVoiceMenu()
      offMediaHelp()
      back.stop()
    }
  }, [])

  useEffect(
    () =>
      useChat.subscribe((s, prev) => {
        if (!isMobile() || !s.ready || !prev.ready) return
        // Непрочитанное на телефоне со списка считает сам addMessage — чат не на экране
        // Открыли личку или канал откуда угодно (профиль, пересылка, новый канал) — показываем сам чат.
        // Щелчок по серверу в доке меняет только сервер — тогда остаёмся в списке его каналов
        const v = s.view
        const p = prev.view
        if (v.kind === 'dm' && (p.kind !== 'dm' || p.dmId !== v.dmId)) ui.showMain()
        else if (v.kind === 'guild' && s.channelByGuild !== prev.channelByGuild) ui.showMain()
      }),
    [],
  )

  // Телефон: чат выехал на экран — его сообщения прочитаны
  useEffect(
    () =>
      useUi.subscribe((s, prev) => {
        if (s.mobileMain && !prev.mobileMain && !document.hidden) chat.markRead()
      }),
    [],
  )

  // Открыли по ссылке ?addbot=<id> — когда всё загрузилось, предлагаем добавить бота на один из своих серверов
  // (платформа ботов обкатывается — ссылку понимают пока только админы приложения)
  useEffect(() => {
    if (!ready) return
    const botId = takeAddBotLink()
    if (botId && useChat.getState().me?.admin) ui.openBotModal({ botId })
  }, [ready])

  // Окно сузилось до телефонного — правая колонка не должна сразу закрывать чат
  useEffect(() => {
    if (mobile) ui.closeAside()
  }, [mobile])

  if (!ready) {
    return (
      <div className="splash">
        <div className="splash__inner">
          <MiniSphere size={72} dots={140} />
          <p className="splash__quote">
            <i>{quote[0]}</i>
            <span>{quote[1]}</span>
          </p>
          {stateFailed && (
            <p className="splash__quote">
              <span>Нет связи с сервером — пробуем ещё раз…</span>
            </p>
          )}
        </div>
      </div>
    )
  }

  const hasAside = view.kind !== 'home'

  return (
    <>
    <div
      ref={shellRef}
      className={`shell zoomed${hasAside && asideOpen ? ' shell--aside' : ''}${settingsOpen ? ' is-behind' : ''}${mobileMain ? ' shell--main' : ' shell--nav'}`}
      aria-hidden={settingsOpen}
      inert={settingsOpen}
    >
      <Dock />
      {view.kind === 'guild' ? <GuildSidebar guildId={view.guildId} onLogout={onLogout} /> : <HomeSidebar onLogout={onLogout} />}
      {view.kind === 'home' ? (
        <FriendsPage tab={view.tab} />
      ) : voiceChannel && viewGuild ? (
        <VoiceChannelView guild={viewGuild} channel={voiceChannel} />
      ) : (
        <ChatView />
      )}
      {hasAside && (
        <div className={`aside-wrap${asideOpen ? ' is-open' : ''}`}>
          {view.kind === 'guild' ? <MemberList guildId={view.guildId} /> : <DmProfile dmId={view.dmId} />}
        </div>
      )}
      {/* телефон: затемнение под выехавшей правой панелью — нажатие закрывает её */}
      {mobile && hasAside && <div className={`aside-backdrop${asideOpen ? ' is-open' : ''}`} onClick={ui.closeAside} aria-hidden="true" />}

      {!connected && <div className="conn-banner">Переподключаемся к серверу…</div>}
      <DesktopUpdateNotice />
      <Modals />
      <GroupModal />
      <ForwardModal />
      <ProfileCard />
    </div>
    <Settings onLogout={onLogout} />
    <ServerSettings />
    {/* окно канала открывается и из настроек сервера — поэтому снаружи «затемнённой» оболочки и поверх настроек */}
    <div className="modal-layer zoomed">
      <ChannelModal />
      <AddBotModal />
      <MusicModal />
    </div>
    {/* меню сообщения (правый клик) — порталом поверх всего */}
    <MessageMenu />
    {/* меню участника голоса (правый клик) и помощь с доступом к микрофону/камере/экрану */}
    <VoiceUserMenu />
    {/* окошко «как показать экран» (качество, кадры) перед демонстрацией */}
    <ScreenShareSheet />
    <MediaHelp />
    {/* фото на весь экран */}
    <Lightbox />
    <IncomingCall />
    {/* уведомления — поверх всего, в том числе поверх настроек */}
    <Toasts />
    <BadgeCelebration />
    <EggLayer />
    </>
  )
}
