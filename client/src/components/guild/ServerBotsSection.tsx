import { useEffect, useState } from 'react'
import { Bot, LoaderCircle, Plus, Shield, UserMinus } from 'lucide-react'
import { api, ApiError, type Guild, type GuildBotEntry, type User } from '../../lib/api'
import { READ_ALL_HINT } from '../../lib/bots'
import { formatSince, plural } from '../../lib/format'
import { can, outranks } from '../../lib/perms'
import { chat, presenceOf, useChat } from '../../lib/store'
import { ui } from '../../lib/ui'
import { Avatar } from '../Avatar'
import { SectionHead, Toggle } from '../settings/controls'
import { BotTag } from '../UserTags'
import { RoleChip } from './RoleBits'

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : 'Что-то пошло не так')

/** Столько ботов можно на одном сервере (так же считает сервер) */
const GUILD_BOT_LIMIT = 10
const COMMANDS: [string, string, string] = ['команда', 'команды', 'команд']


interface Row {
  id: string
  user: User | undefined
  readMessages: boolean
  commands: number
  roleId?: string
  addedBy?: string | null
  addedAt?: number
}

/** Настройки сервера → «Боты»: кто здесь, его роль, «Читать все сообщения», убрать; «Добавить бота» */
export function ServerBotsSection({ guild }: { guild: Guild }) {
  // подробности (кто добавил, когда) — с сервера; сам список — из данных сервера: он обновляется сам
  const [entries, setEntries] = useState<GuildBotEntry[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const botIds = (guild.bots ?? []).map((b) => b.id).join(',')

  useEffect(() => {
    let alive = true
    api
      .guildBots(guild.id)
      .then(({ bots }) => alive && (setEntries(bots), setLoadError(null)))
      .catch((err) => alive && setLoadError(errorText(err)))
    return () => {
      alive = false
    }
  }, [guild.id, botIds])

  const rows: Row[] = guild.bots
    ? guild.bots.map((b) => {
        const e = entries?.find((x) => x.bot.id === b.id)
        return {
          id: b.id,
          user: guild.members.find((m) => m.id === b.id) ?? e?.bot,
          readMessages: b.readMessages,
          commands: b.commands?.length ?? 0,
          roleId: e?.roleId ?? guild.roles?.find((r) => r.managed === b.id)?.id,
          addedBy: e?.addedBy,
          addedAt: e?.addedAt,
        }
      })
    : (entries ?? []).map((e) => ({
        id: e.bot.id,
        user: guild.members.find((m) => m.id === e.bot.id) ?? e.bot,
        readMessages: e.readMessages,
        commands: 0,
        roleId: e.roleId,
        addedBy: e.addedBy,
        addedAt: e.addedAt,
      }))

  const full = rows.length >= GUILD_BOT_LIMIT
  const loading = !guild.bots && entries === null && !loadError

  return (
    <>
      <SectionHead title="Боты" subtitle="Программы-помощники на сервере. У каждого бота своя роль — он может только то, что разрешено ей." />

      <div className="sbots-top">
        <button className="btn btn--primary btn--sm" onClick={() => ui.openBotModal({ guildId: guild.id })} disabled={full}>
          <Plus size={15} /> Добавить бота
        </button>
        <span className="muted">{full ? `Это предел — ${GUILD_BOT_LIMIT} ботов на сервер.` : `${rows.length} из ${GUILD_BOT_LIMIT}. Добавить можно по id бота или ссылке-приглашению.`}</span>
      </div>

      {loadError && !guild.bots && <div className="notice notice--error">Не загрузилось: {loadError}</div>}
      {loading && (
        <div className="bot-list">
          <div className="bot-card bot-card--ghost" />
        </div>
      )}
      {!loading && rows.length === 0 && (
        <div className="bots-empty">
          <span className="bots-empty__icon">
            <Bot size={26} />
          </span>
          <b>Ботов на сервере нет</b>
          <span>Бот отвечает на команды «/», может приветствовать новичков или следить за порядком — смотря что умеет.</span>
        </div>
      )}
      {rows.length > 0 && (
        <div className="bot-list">
          {rows.map((r, i) => (
            <ServerBotRow key={r.id} guild={guild} row={r} index={i} onPatched={(readMessages) => setEntries((l) => l && l.map((e) => (e.bot.id === r.id ? { ...e, readMessages } : e)))} />
          ))}
        </div>
      )}
    </>
  )
}

function ServerBotRow({ guild, row, index, onPatched }: { guild: Guild; row: Row; index: number; onPatched: (readMessages: boolean) => void }) {
  const online = useChat((s) => presenceOf(s, row.id) !== 'offline')
  const addedBy = useChat((s) => (row.addedBy ? s.users[row.addedBy] : undefined))
  const [busy, setBusy] = useState<'read' | 'remove' | null>(null)
  const [confirm, setConfirm] = useState(false)
  // переключили — показываем сразу, не дожидаясь обновления сервера
  const [readDraft, setReadDraft] = useState<boolean | null>(null)
  const read = readDraft ?? row.readMessages
  useEffect(() => setReadDraft(null), [row.readMessages])

  const role = guild.roles?.find((r) => r.id === row.roleId)
  // «Управлять сервером» — всегда; «Выгонять» — если бот ниже (так же решает сервер)
  const canRemove = can(guild, 'MANAGE_SERVER') || (can(guild, 'KICK_MEMBERS') && outranks(guild, row.id))
  const name = row.user?.displayName ?? 'Бот'

  const setRead = async (value: boolean) => {
    if (busy) return
    setBusy('read')
    setReadDraft(value)
    try {
      const res = await api.updateGuildBot(guild.id, row.id, { readMessages: value })
      if (res.guild) chat.upsertGuild(res.guild)
      onPatched(value)
    } catch (err) {
      setReadDraft(null)
      chat.toast({ title: 'Не сохранилось', text: errorText(err), error: true })
    }
    setBusy(null)
  }

  const remove = async () => {
    if (!confirm) return setConfirm(true)
    setBusy('remove')
    try {
      const res = await api.removeGuildBot(guild.id, row.id)
      if (res.guild) chat.upsertGuild(res.guild)
      chat.toast({ title: 'Бот убран с сервера', text: name })
    } catch (err) {
      chat.toast({ title: 'Не получилось убрать', text: errorText(err), error: true })
      setBusy(null)
      setConfirm(false)
    }
  }

  const facts = [
    row.commands ? plural(row.commands, COMMANDS) : 'без команд',
    row.addedAt ? `добавлен ${formatSince(row.addedAt).toLowerCase()}${addedBy ? ` · ${addedBy.displayName}` : ''}` : null,
  ].filter(Boolean)

  return (
    <div className="bot-card sbot" style={{ animationDelay: `${Math.min(index, 8) * 30}ms` }}>
      <div className="sbot__head">
        <button type="button" className="sbot__avatar" onClick={(e) => ui.showProfile(row.id, e.currentTarget)} aria-label={`Профиль: ${name}`}>
          {row.user ? <Avatar user={row.user} size={44} status={online ? 'online' : 'offline'} /> : <span className="bots-empty__icon"><Bot size={20} /></span>}
        </button>
        <span className="bot-card__who">
          <span className="bot-card__name">
            <span className="truncate">{name}</span>
            <BotTag />
          </span>
          <span className="bot-card__sub truncate">
            {row.user ? `@${row.user.username}` : row.id} · {facts.join(' · ')}
          </span>
        </span>
        <span className={`bot-state${online ? ' is-online' : ''}`}>
          <i />
          {online ? 'в сети' : 'не в сети'}
        </span>
      </div>
      <div className="sbot__role">
        <span className="sbot__label">
          <Shield size={13} /> Роль бота
        </span>
        {role ? <RoleChip role={role} /> : <span className="muted">—</span>}
        {can(guild, 'MANAGE_ROLES') && <span className="muted sbot__role-hint">права — в разделе «Роли»</span>}
      </div>
      <div className="sbot__read">
        <Toggle label="Читать все сообщения" hint={READ_ALL_HINT} checked={read} disabled={busy !== null} onChange={(v) => void setRead(v)} />
      </div>
      {canRemove && (
        <div className="sbot__actions">
          {confirm && <span className="muted sbot__confirm-text">Бот уйдёт с сервера вместе со своей ролью. Вернуть можно, добавив заново.</span>}
          {confirm && (
            <button className="btn btn--ghost btn--sm" onClick={() => setConfirm(false)} disabled={busy !== null}>
              Отмена
            </button>
          )}
          <button className={`btn btn--sm ${confirm ? 'btn--primary' : 'btn--ghost'}`} onClick={() => void remove()} disabled={busy !== null}>
            {busy === 'remove' ? <LoaderCircle size={15} className="spin" /> : <UserMinus size={15} />} {confirm ? 'Да, убрать' : 'Убрать с сервера'}
          </button>
        </div>
      )}
    </div>
  )
}
