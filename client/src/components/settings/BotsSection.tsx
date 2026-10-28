import { useEffect, useRef, useState, type FormEvent } from 'react'
import { BookOpen, Bot, ChevronDown, ImagePlus, KeyRound, LoaderCircle, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { api, ApiError, type MyBot } from '../../lib/api'
import { botInviteLink } from '../../lib/bots'
import { plural } from '../../lib/format'
import { isProfileImage, PROFILE_ACCEPT, setBotAvatar } from '../../lib/profileMedia'
import { chat, useChat } from '../../lib/store'
import { UploadError } from '../../lib/uploads'
import { Avatar } from '../Avatar'
import { CommandList, CopyField, TokenBox } from '../bots/BotBits'
import { BotTag } from '../UserTags'
import { Group, SectionHead, Toggle } from './controls'
import { ImageCropper } from './ProfileMedia'

/** Столько ботов можно завести одному человеку (так же считает сервер) */
const BOT_LIMIT = 5
const NAME_MAX = 32
const DESCRIPTION_MAX = 190
const SERVERS: [string, string, string] = ['сервере', 'серверах', 'серверах']

const errorText = (err: unknown) => (err instanceof ApiError || err instanceof UploadError ? err.message : 'Что-то пошло не так')

type ShownToken = { botId: string; name: string; token: string; reset: boolean }

/** Бот в сети — по общему списку «кто в сети» (он обновляется сам); online из ответа сервера — только снимок на момент загрузки */
function useOnline(bot: MyBot) {
  return useChat((s) => {
    const p = s.presence[bot.id]
    return p !== undefined && p !== 'offline'
  })
}

/** «Боты» — для тех, кто пишет своих: создать, получить токен, настроить, удалить */
export function BotsSection() {
  const [list, setList] = useState<MyBot[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [token, setToken] = useState<ShownToken | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [createError, setCreateError] = useState<string | null>(null)

  const load = () => {
    setLoadError(null)
    api
      .myBots()
      .then(({ bots }) => setList(bots))
      .catch((err) => setLoadError(errorText(err)))
  }
  useEffect(load, [])

  const replace = (bot: MyBot) => setList((l) => (l ? l.map((b) => (b.id === bot.id ? { ...b, ...bot } : b)) : l))

  const create = async (e: FormEvent) => {
    e.preventDefault()
    const n = name.trim()
    if (!n || creating) return
    setCreating(true)
    setCreateError(null)
    try {
      const { bot, token: t } = await api.createBot(n)
      setList((l) => [...(l ?? []), bot])
      setToken({ botId: bot.id, name: bot.displayName, token: t, reset: false })
      setOpenId(bot.id)
      setName('')
    } catch (err) {
      setCreateError(errorText(err))
    }
    setCreating(false)
  }

  const count = list?.length ?? 0
  const full = count >= BOT_LIMIT

  return (
    <>
      <SectionHead
        title="Боты"
        subtitle="Свои боты для серверов. Бот — отдельная программа: она работает у тебя (на компьютере или VPS) и подключается к Nuntius по токену."
      />

      <div className="bots-docs">
        <BookOpen size={16} />
        <span>
          Как написать бота — <code>docs/BOTS.md</code> в репозитории
        </span>
      </div>

      {token && <TokenBox name={token.name} token={token.token} reset={token.reset} onDone={() => setToken(null)} />}

      <Group title="Новый бот">
        <form className="bot-create" onSubmit={create}>
          <input
            className="input"
            value={name}
            maxLength={NAME_MAX}
            placeholder="Имя бота, например «Кубик»"
            aria-label="Имя бота"
            disabled={full}
            onChange={(e) => setName(e.target.value)}
          />
          <button className="btn btn--primary" disabled={!name.trim() || creating || full}>
            {creating ? <LoaderCircle size={16} className="spin" /> : <Plus size={16} />} Создать бота
          </button>
        </form>
        {createError ? (
          <p className="form-error bot-create__error">{createError}</p>
        ) : (
          <p className="muted">
            {full ? `Это предел — ${BOT_LIMIT} ботов на человека. Удали ненужного, чтобы создать нового.` : `Можно завести до ${BOT_LIMIT} ботов. Токен покажем сразу после создания.`}
          </p>
        )}
      </Group>

      <Group title={list ? `Мои боты — ${count} из ${BOT_LIMIT}` : 'Мои боты'}>
        {loadError ? (
          <div className="notice notice--error">
            <span>Не загрузилось: {loadError}</span>
            <button className="btn btn--outline btn--sm" onClick={load}>
              <RotateCcw size={14} /> Повторить
            </button>
          </div>
        ) : !list ? (
          <div className="bot-list">
            {[0, 1].map((i) => (
              <div key={i} className="bot-card bot-card--ghost" />
            ))}
          </div>
        ) : list.length === 0 ? (
          <div className="bots-empty">
            <span className="bots-empty__icon">
              <Bot size={26} />
            </span>
            <b>Ботов пока нет</b>
            <span>Придумай имя и нажми «Создать бота» — получишь токен для своей программы.</span>
          </div>
        ) : (
          <div className="bot-list">
            {list.map((b, i) => (
              <BotCard
                key={b.id}
                bot={b}
                index={i}
                open={openId === b.id}
                onToggle={() => setOpenId((id) => (id === b.id ? null : b.id))}
                onChange={replace}
                onToken={(t) => setToken({ botId: b.id, name: b.displayName, token: t, reset: true })}
                onDeleted={() => {
                  setList((l) => (l ? l.filter((x) => x.id !== b.id) : l))
                  if (token?.botId === b.id) setToken(null)
                }}
              />
            ))}
          </div>
        )}
      </Group>
    </>
  )
}

interface CardProps {
  bot: MyBot
  index: number
  open: boolean
  onToggle: () => void
  onChange: (bot: MyBot) => void
  onToken: (token: string) => void
  onDeleted: () => void
}

function BotCard({ bot, index, open, onToggle, onChange, onToken, onDeleted }: CardProps) {
  const online = useOnline(bot)
  return (
    <div className={`bot-card${open ? ' is-open' : ''}`} style={{ animationDelay: `${Math.min(index, 8) * 30}ms` }}>
      <button type="button" className="bot-card__head" onClick={onToggle} aria-expanded={open}>
        <Avatar user={bot} size={44} status={online ? 'online' : 'offline'} />
        <span className="bot-card__who">
          <span className="bot-card__name">
            <span className="truncate">{bot.displayName}</span>
            <BotTag />
          </span>
          <span className="bot-card__sub truncate">@{bot.username}</span>
        </span>
        <span className="bot-card__facts">
          <span className={`bot-state${online ? ' is-online' : ''}`}>
            <i />
            {online ? 'в сети' : 'не в сети'}
          </span>
          <span className="bot-card__servers">{bot.guilds > 0 ? `на ${plural(bot.guilds, SERVERS)}` : 'ни на одном сервере'}</span>
        </span>
        <ChevronDown size={18} className="bot-card__chevron" />
      </button>
      {open && <BotEditor bot={bot} onChange={onChange} onToken={onToken} onDeleted={onDeleted} />}
    </div>
  )
}

function BotEditor({ bot, onChange, onToken, onDeleted }: { bot: MyBot; onChange: (bot: MyBot) => void; onToken: (token: string) => void; onDeleted: () => void }) {
  const [displayName, setDisplayName] = useState(bot.displayName)
  const [description, setDescription] = useState(bot.description ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [publicBusy, setPublicBusy] = useState(false)
  const [confirmReset, setConfirmReset] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [busy, setBusy] = useState<'reset' | 'delete' | null>(null)

  const dirty = displayName.trim() !== bot.displayName || description.trim() !== (bot.description ?? '')

  const save = async (e?: FormEvent) => {
    e?.preventDefault()
    if (!dirty || saving) return
    if (!displayName.trim()) return setError('Имя не может быть пустым')
    setSaving(true)
    setError(null)
    try {
      const { bot: next } = await api.updateBot(bot.id, { displayName: displayName.trim(), description: description.trim() })
      onChange(next)
      setDisplayName(next.displayName)
      setDescription(next.description ?? '')
      chat.toast({ title: 'Сохранено', text: `Бот «${next.displayName}» обновлён` })
    } catch (err) {
      setError(errorText(err))
    }
    setSaving(false)
  }

  const setPublic = async (value: boolean) => {
    if (publicBusy) return
    setPublicBusy(true)
    try {
      onChange((await api.updateBot(bot.id, { public: value })).bot)
    } catch (err) {
      chat.toast({ title: 'Не сохранилось', text: errorText(err), error: true })
    }
    setPublicBusy(false)
  }

  const resetToken = async () => {
    if (!confirmReset) return setConfirmReset(true)
    setBusy('reset')
    try {
      const { token } = await api.resetBotToken(bot.id)
      onToken(token)
      setConfirmReset(false)
    } catch (err) {
      chat.toast({ title: 'Токен не сброшен', text: errorText(err), error: true })
    }
    setBusy(null)
  }

  const remove = async () => {
    if (!confirmDelete) return setConfirmDelete(true)
    setBusy('delete')
    try {
      await api.deleteBot(bot.id)
      chat.toast({ title: 'Бот удалён', text: bot.displayName })
      onDeleted()
    } catch (err) {
      chat.toast({ title: 'Не удалось удалить', text: errorText(err), error: true })
      setBusy(null)
    }
  }

  return (
    <div className="bot-editor">
      <div className="bot-editor__grid">
        <form className="bot-editor__form" onSubmit={save}>
          <label className="field-block">
            <span className="set-group__title">Имя</span>
            <input className="input" value={displayName} maxLength={NAME_MAX} onChange={(e) => setDisplayName(e.target.value)} />
          </label>
          <label className="field-block">
            <span className="set-group__title">
              Описание <span className="counter">{DESCRIPTION_MAX - description.length}</span>
            </span>
            <textarea
              className="input textarea"
              rows={3}
              value={description}
              maxLength={DESCRIPTION_MAX}
              placeholder="Что умеет бот — увидят те, кто будет добавлять его на сервер"
              onChange={(e) => setDescription(e.target.value)}
            />
          </label>
          {(dirty || error) && (
            <div className="bot-editor__save">
              {error && <span className="form-error">{error}</span>}
              <button
                type="button"
                className="btn btn--ghost btn--sm"
                onClick={() => {
                  setDisplayName(bot.displayName)
                  setDescription(bot.description ?? '')
                  setError(null)
                }}
                disabled={saving}
              >
                Сбросить
              </button>
              <button className="btn btn--primary btn--sm" disabled={saving || !dirty}>
                {saving && <LoaderCircle size={15} className="spin" />} Сохранить
              </button>
            </div>
          )}
        </form>
        <BotAvatarField bot={bot} onChange={onChange} />
      </div>

      <div className="bot-editor__public">
        <Toggle
          label="Другие могут добавлять бота на свои серверы"
          hint={bot.public ? 'Добавить может любой, у кого есть право «Управлять сервером», — по id или ссылке ниже.' : 'Сейчас добавить бота можешь только ты — на серверы, где у тебя есть право «Управлять сервером».'}
          checked={bot.public}
          disabled={publicBusy}
          onChange={(v) => void setPublic(v)}
        />
      </div>

      <div className="bot-editor__ids">
        <CopyField label="Ссылка-приглашение" value={botInviteLink(bot.id)} hint="Открой её (или отправь другу) — Nuntius предложит выбрать сервер для бота." />
        <CopyField label="ID бота" value={bot.id} />
      </div>

      <div className="bot-editor__block">
        <span className="set-group__title">Слэш-команды{bot.commands?.length ? ` — ${bot.commands.length}` : ''}</span>
        <CommandList commands={bot.commands ?? []} />
      </div>

      <div className="bot-editor__danger">
        <div className="bot-danger">
          <div className="bot-danger__text">
            <b>Токен</b>
            <span>{confirmReset ? 'Старый токен сразу перестанет работать, а запущенный бот отключится. Новый покажем один раз.' : 'Потерял или засветил токен — сбрось его.'}</span>
          </div>
          <div className="bot-danger__actions">
            {confirmReset && (
              <button className="btn btn--ghost btn--sm" onClick={() => setConfirmReset(false)} disabled={busy !== null}>
                Отмена
              </button>
            )}
            <button className={`btn btn--sm ${confirmReset ? 'btn--primary' : 'btn--outline'}`} onClick={() => void resetToken()} disabled={busy !== null}>
              {busy === 'reset' ? <LoaderCircle size={15} className="spin" /> : <KeyRound size={15} />} {confirmReset ? 'Да, сбросить' : 'Сбросить токен'}
            </button>
          </div>
        </div>
        <div className="bot-danger">
          <div className="bot-danger__text">
            <b>Удалить бота</b>
            <span>{confirmDelete ? 'Бот уйдёт со всех серверов вместе со своей ролью, токен пропадёт. Это нельзя отменить.' : 'Навсегда — со всех серверов.'}</span>
          </div>
          <div className="bot-danger__actions">
            {confirmDelete && (
              <button className="btn btn--ghost btn--sm" onClick={() => setConfirmDelete(false)} disabled={busy !== null}>
                Отмена
              </button>
            )}
            <button className={`btn btn--sm ${confirmDelete ? 'btn--primary' : 'btn--outline'} bot-danger__delete`} onClick={() => void remove()} disabled={busy !== null}>
              {busy === 'delete' ? <LoaderCircle size={15} className="spin" /> : <Trash2 size={15} />} {confirmDelete ? 'Да, удалить' : 'Удалить бота'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

/** Аватарка бота: та же рамка обрезки, что у своей */
function BotAvatarField({ bot, onChange }: { bot: MyBot; onChange: (bot: MyBot) => void }) {
  const input = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const pick = (f: File | undefined) => {
    if (!f) return
    setError(null)
    if (!isProfileImage(f)) return setError('Нужна картинка: PNG, JPEG, GIF или WebP')
    setFile(f)
  }

  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      onChange((await api.removeBotAvatar(bot.id)).bot)
    } catch (err) {
      setError(errorText(err))
    }
    setBusy(false)
  }

  return (
    <div className="field-block bot-avatar">
      <span className="set-group__title">Аватар</span>
      {file ? (
        <ImageCropper
          slot="avatar"
          file={file}
          onCancel={() => setFile(null)}
          onSave={async (f, img, crop) => onChange(await setBotAvatar(bot.id, f, img, crop))}
          onSaved={() => {
            setFile(null)
            chat.toast({ title: 'Аватар бота обновлён', text: bot.displayName })
          }}
        />
      ) : (
        <div className="pf-pick pf-pick--avatar">
          <span className="pf-pick__now">
            <Avatar user={bot} size={64} />
          </span>
          <span className="pf-pick__side">
            <span className="pf-pick__actions">
              <button type="button" className="btn btn--outline btn--sm" onClick={() => input.current?.click()} disabled={busy}>
                <ImagePlus size={15} /> {bot.avatar ? 'Сменить' : 'Загрузить'}
              </button>
              {bot.avatar && (
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => void remove()} disabled={busy}>
                  {busy ? <LoaderCircle size={15} className="spin" /> : <Trash2 size={15} />} Убрать
                </button>
              )}
            </span>
            <span className="pf-pick__hint">{error ? <span className="pf-pick__error">{error}</span> : 'PNG, JPEG, WebP или GIF.'}</span>
          </span>
          <input
            ref={input}
            type="file"
            accept={PROFILE_ACCEPT}
            hidden
            tabIndex={-1}
            onChange={(e) => {
              pick(e.target.files?.[0])
              e.target.value = ''
            }}
          />
        </div>
      )}
    </div>
  )
}
