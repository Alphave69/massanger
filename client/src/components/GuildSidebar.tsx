import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronDown, Copy, HeadphoneOff, Lock, LogOut, MicOff, MonitorUp, Plus, Settings, UserPlus, Video, Volume2 } from 'lucide-react'
import type { Channel, Guild, VoiceMember } from '../lib/api'
import { nameColor } from '../lib/color'
import { can, isPrivateChannel, roleColor } from '../lib/perms'
import { isOnline } from '../lib/status'
import { activeChannelId, chat, useChat } from '../lib/store'
import { ui } from '../lib/ui'
import { useLongPress } from '../lib/mobile'
import { joinVoice, useVoice, watchScreen } from '../lib/voice'
import { useVoiceMenu, voiceMenu } from '../lib/voiceMenu'
import { Avatar } from './Avatar'
import { plural } from '../lib/format'
import { UserBar } from './UserBar'
import { VoicePanel } from './voice/VoicePanel'

const TIMES: [string, string, string] = ['раз', 'раза', 'раз']

const NO_MEMBERS: VoiceMember[] = []

export function GuildSidebar({ guildId, onLogout }: { guildId: string; onLogout: () => void }) {
  const guild = useChat((s) => s.guilds.find((g) => g.id === guildId))
  const activeId = useChat((s) => activeChannelId(s))
  const unread = useChat((s) => s.unread)
  const pings = useChat((s) => s.mentions)
  const presence = useChat((s) => s.presence)
  const meId = useChat((s) => s.me?.id)
  const [menuOpen, setMenuOpen] = useState(false)
  const headRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!menuOpen) return
    const close = (e: PointerEvent) => !headRef.current?.contains(e.target as Node) && setMenuOpen(false)
    window.addEventListener('pointerdown', close)
    return () => window.removeEventListener('pointerdown', close)
  }, [menuOpen])

  if (!guild) return <aside className="side panel" />

  const isOwner = guild.ownerId === meId
  const canChannels = can(guild, 'MANAGE_CHANNELS')
  const canInvite = can(guild, 'CREATE_INVITE')
  const canTune = canChannels || can(guild, 'MANAGE_ROLES')
  const online = guild.members.filter((m) => m.id === meId || isOnline(presence[m.id])).length
  const text = guild.channels.filter((c) => c.type === 'text')
  const voice = guild.channels.filter((c) => c.type === 'voice')

  const menu = (label: string, icon: ReactNode, action: () => void, danger = false) => (
    <button
      className={`menu__item${danger ? ' menu__item--danger' : ''}`}
      onClick={() => {
        setMenuOpen(false)
        action()
      }}
    >
      {label} {icon}
    </button>
  )

  return (
    <aside className="side panel glow" key={guild.id}>
      <header className="side__head side__head--button" ref={headRef}>
        <button className={`side__guild${menuOpen ? ' is-open' : ''}`} onClick={() => setMenuOpen((v) => !v)}>
          <span className="side__title truncate">{guild.name}</span>
          <ChevronDown size={18} className="side__chevron" />
        </button>
        <span className="side__meta">
          <i className="live-dot" /> {online} в сети · {guild.members.length} всего
        </span>
        {menuOpen && (
          <div className="menu">
            {canInvite && menu('Пригласить друзей', <UserPlus size={16} />, () => ui.openModal('invite'))}
            {canInvite &&
              menu('Скопировать код', <Copy size={16} />, () =>
                void navigator.clipboard?.writeText(guild.id).then(() => chat.toast({ title: 'Код скопирован', text: 'Отправь его другу' })),
              )}
            {canInvite && <div className="menu__sep" />}
            {menu('Настройки сервера', <Settings size={16} />, () => ui.openServerSettings(guild.id))}
            {canChannels && menu('Создать канал', <Plus size={16} />, () => ui.openChannelModal({ mode: 'create', guildId: guild.id, type: 'text' }))}
            {!isOwner && <div className="menu__sep" />}
            {!isOwner && menu('Покинуть сервер', <LogOut size={16} />, () => ui.openServerSettings(guild.id, 'overview'), true)}
          </div>
        )}
      </header>

      <div className="side__scroll">
        <ChannelGroup title="Текстовые каналы" onAdd={canChannels ? () => ui.openChannelModal({ mode: 'create', guildId: guild.id, type: 'text' }) : undefined}>
          {text.map((c) => {
            const count = unread[c.id] ?? 0
            const pinged = c.id !== activeId ? (pings[c.id] ?? 0) : 0
            return (
              <div key={c.id} className={`channel${c.id === activeId ? ' is-active' : ''}${count ? ' has-unread' : ''}`}>
                <button
                  className="channel__main"
                  onClick={() => {
                    chat.openGuildChannel(guild.id, c.id)
                    ui.showMain()
                  }}
                >
                  <ChannelGlyph guild={guild} channel={c} />
                  <span className="truncate">{c.name}</span>
                </button>
                {pinged > 0 ? (
                  <span className="mention-badge" data-tip={pinged === 1 ? 'Тебя упомянули' : `Тебя упомянули ${plural(pinged, TIMES)}`}>
                    @{pinged > 1 ? pinged : ''}
                  </span>
                ) : (
                  count > 0 && c.id !== activeId && <span className="channel__dot" />
                )}
                {canTune && <ChannelGear guild={guild} channel={c} />}
              </div>
            )
          })}
        </ChannelGroup>
        <ChannelGroup title="Голосовые каналы" onAdd={canChannels ? () => ui.openChannelModal({ mode: 'create', guildId: guild.id, type: 'voice' }) : undefined}>
          {voice.map((c) => (
            <VoiceChannelRow key={c.id} guild={guild} channel={c} active={c.id === activeId} canTune={canTune} />
          ))}
        </ChannelGroup>
      </div>

      <VoicePanel />
      <UserBar onLogout={onLogout} />
    </aside>
  )
}

/** Значок канала: # или динамик; у закрытого от всех канала — замочек */
function ChannelGlyph({ guild, channel }: { guild: Guild; channel: Channel }) {
  const locked = isPrivateChannel(guild, channel)
  return (
    <span className={`channel__glyph${locked ? ' channel__glyph--locked' : ''}`} {...(locked ? { 'data-tip': 'Приватный канал' } : null)}>
      {channel.type === 'text' ? '#' : <Volume2 size={16} />}
      {locked && <Lock size={13} strokeWidth={2.6} className="channel__lock" />}
    </span>
  )
}

function ChannelGear({ guild, channel }: { guild: Guild; channel: Channel }) {
  return (
    <button
      className="channel__gear"
      data-tip="Настроить канал"
      aria-label="Настроить канал"
      onClick={() => ui.openChannelModal({ mode: 'edit', guildId: guild.id, channelId: channel.id })}
    >
      <Settings size={14} />
    </button>
  )
}

function VoiceChannelRow({ guild, channel, active, canTune }: { guild: Guild; channel: Channel; active: boolean; canTune: boolean }) {
  const members = useVoice((s) => s.rooms[channel.id] ?? NO_MEMBERS)
  const here = useVoice((s) => s.roomId === channel.id)
  // Без права подключаться канал виден, но приглушён: зайти нельзя, посмотреть, кто там, — можно
  const noConnect = !can(guild, 'CONNECT', channel.id)
  return (
    <>
      <div className={`channel channel--voice${active ? ' is-active' : ''}${here ? ' is-here' : ''}${noConnect ? ' is-locked' : ''}`}>
        <button
          className="channel__main"
          onClick={() => {
            chat.openGuildChannel(guild.id, channel.id)
            ui.showMain()
            if (noConnect) chat.toast({ title: 'Нет доступа', text: `У тебя нет права подключаться к «${channel.name}»` })
            else void joinVoice(channel.id)
          }}
        >
          <ChannelGlyph guild={guild} channel={channel} />
          <span className="truncate">{channel.name}</span>
          {members.length > 0 && <span className="channel__count">{members.length}</span>}
        </button>
        {canTune && <ChannelGear guild={guild} channel={channel} />}
      </div>
      {members.length > 0 && (
        <div className="voice-users">
          {members.map((m) => (
            <VoiceUser key={m.userId} guild={guild} member={m} roomId={channel.id} />
          ))}
        </div>
      )}
    </>
  )
}

function VoiceUser({ guild, member, roomId }: { guild: Guild; member: VoiceMember; roomId: string }) {
  const user = useChat((s) => s.users[member.userId])
  // Кто говорит — знаем только про свою комнату
  const speaking = useVoice((s) => s.roomId === roomId && Boolean(s.speaking[member.userId]))
  const menuOpen = useVoiceMenu((s) => s.menu?.userId === member.userId && s.menu.roomId === roomId)
  // Правый клик и долгое нажатие пальцем — меню человека: громкость, профиль, модерация
  const press = useLongPress((x, y) => voiceMenu.open(member.userId, roomId, { kind: 'point', x, y }))
  if (!user) return null
  const color = roleColor(guild, member.userId)

  // «В эфире»: открыть канал и его экран крупно (если мы в этом голосе — сразу, если нет — как только зайдём)
  const watch = () => {
    watchScreen(roomId, member.userId)
    chat.openGuildChannel(guild.id, roomId)
    ui.showMain()
  }

  return (
    <div className={`voice-user-row${menuOpen ? ' is-menu' : ''}`}>
      <button
        className={`voice-user${speaking ? ' is-speaking' : ''}`}
        onClick={(e) => ui.showProfile(member.userId, e.currentTarget)}
        {...press.handlers}
        onContextMenu={(e) => {
          press.cancel()
          e.preventDefault()
          if (!press.justFired()) voiceMenu.open(member.userId, roomId, { kind: 'point', x: e.clientX, y: e.clientY })
        }}
      >
        <Avatar user={user} size={22} />
        <span className="truncate" style={nameColor(color)}>
          {user.displayName}
        </span>
        <span className="voice-user__icons">
          {member.video && <Video size={13} />}
          {member.serverMuted ? <MicOff size={13} className="is-server" aria-label="заглушён на сервере" /> : member.muted && <MicOff size={13} />}
          {member.deafened && <HeadphoneOff size={13} />}
        </span>
      </button>
      {member.screen && (
        <button className="voice-live" onClick={watch} data-tip="Смотреть демонстрацию" aria-label={`Смотреть демонстрацию: ${user.displayName}`}>
          <MonitorUp size={11} strokeWidth={2.6} /> в эфире
        </button>
      )}
    </div>
  )
}

function ChannelGroup({ title, children, onAdd }: { title: string; children: ReactNode; onAdd?: () => void }) {
  const [open, setOpen] = useState(true)
  return (
    <section className={`chgroup${open ? '' : ' is-collapsed'}`}>
      <div className="chgroup__head">
        <button className="side__label side__label--button" onClick={() => setOpen((v) => !v)}>
          <ChevronDown size={12} className="chgroup__chevron" />
          <span>{title}</span>
        </button>
        {onAdd && (
          <button className="chgroup__add" onClick={onAdd} data-tip="Создать канал" aria-label="Создать канал">
            <Plus size={15} />
          </button>
        )}
      </div>
      <div className="chgroup__list">
        <div>{children}</div>
      </div>
    </section>
  )
}
