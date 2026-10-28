import { useEffect, useState, type FormEvent } from 'react'
import { Check, LoaderCircle, Lock, Search } from 'lucide-react'
import { api, ApiError, type BotLookup, type Guild, type Permission } from '../../lib/api'
import { BOT_DEFAULT_PERMS, BOT_PERMISSION_GROUPS, botIdFrom, READ_ALL_HINT } from '../../lib/bots'
import { initials } from '../../lib/format'
import { can, canGrant, PERMISSION_INFO } from '../../lib/perms'
import { chat, useChat } from '../../lib/store'
import { ui, useUi } from '../../lib/ui'
import { Avatar } from '../Avatar'
import { Modal } from '../Modal'
import { BotTag } from '../UserTags'

const errorText = (err: unknown) => (err instanceof ApiError ? (err.status === 404 ? 'Бот не найден — или он не публичный' : err.message) : 'Что-то пошло не так')

/** Права, которые я могу выдать боту на этом сервере («Администратора» — никогда) */
const grantable = (guild: Guild | undefined) =>
  BOT_PERMISSION_GROUPS.map((g) => ({ ...g, perms: g.perms.filter((p) => p !== 'ADMINISTRATOR' && canGrant(guild, p)) })).filter((g) => g.perms.length)

const defaultsFor = (guild: Guild | undefined) => BOT_DEFAULT_PERMS.filter((p) => canGrant(guild, p))

/** Окно «Добавить бота»: найти по id или ссылке → кто это, куда, что разрешить → «Добавить» */
export function AddBotModal() {
  const modal = useUi((s) => s.botModal)
  if (!modal) return null
  return <AddBot key={`${modal.botId ?? ''}:${modal.guildId ?? ''}`} initialBotId={modal.botId} fixedGuildId={modal.guildId} />
}

function AddBot({ initialBotId, fixedGuildId }: { initialBotId?: string; fixedGuildId?: string }) {
  const guilds = useChat((s) => s.guilds)
  // по ссылке сервер выбирают: только те, где у меня есть «Управлять сервером»
  const manageable = guilds.filter((g) => can(g, 'MANAGE_SERVER'))
  const [query, setQuery] = useState(initialBotId ?? '')
  const [found, setFound] = useState<BotLookup | null>(null)
  const [searching, setSearching] = useState(Boolean(initialBotId))
  const [error, setError] = useState<string | null>(null)

  const lookup = async (raw: string) => {
    const id = botIdFrom(raw)
    if (!id) return
    setSearching(true)
    setError(null)
    try {
      setFound(await api.lookupBot(id))
    } catch (err) {
      setError(errorText(err))
    }
    setSearching(false)
  }

  // открыли по ссылке — ищем сразу
  useEffect(() => {
    if (initialBotId) void lookup(initialBotId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!searching) void lookup(query)
  }

  if (found) {
    return <Confirm lookup={found} fixedGuildId={fixedGuildId} manageable={manageable} onBack={initialBotId ? undefined : () => setFound(null)} />
  }

  return (
    <Modal title="Добавить бота" subtitle="Вставь id бота или ссылку-приглашение, которую дал его автор." onClose={ui.closeBotModal}>
      <form className="modal__form" onSubmit={submit}>
        <label className="modal__label">
          <span className="label">ID бота или ссылка</span>
          <input
            className="input"
            value={query}
            autoFocus
            spellCheck={false}
            placeholder={`${window.location.origin}/?addbot=…`}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        {error && <div className="modal__error">{error}</div>}
        <div className="modal__actions">
          <button type="button" className="btn btn--ghost" onClick={ui.closeBotModal}>
            Отмена
          </button>
          <button className="btn btn--primary" disabled={!query.trim() || searching}>
            {searching ? <LoaderCircle size={16} className="spin" /> : <Search size={16} />} Найти
          </button>
        </div>
      </form>
    </Modal>
  )
}

interface ConfirmProps {
  lookup: BotLookup
  fixedGuildId?: string
  manageable: Guild[]
  /** «Назад» к поиску (нет — открыли по ссылке) */
  onBack?: () => void
}

function Confirm({ lookup, fixedGuildId, manageable, onBack }: ConfirmProps) {
  const { bot, owner } = lookup
  const meId = useChat((s) => s.me?.id)
  const fixed = useChat((s) => (fixedGuildId ? s.guilds.find((g) => g.id === fixedGuildId) : undefined))
  const isOn = (g: Guild) => g.members.some((m) => m.id === bot.id) || Boolean(g.bots?.some((b) => b.id === bot.id))
  const choices = manageable
  const [guildId, setGuildId] = useState<string | null>(() => fixedGuildId ?? choices.find((g) => !isOn(g))?.id ?? null)
  const guild = fixed ?? choices.find((g) => g.id === guildId)
  const groups = grantable(guild)
  const [perms, setPerms] = useState<Permission[]>(() => defaultsFor(guild))
  const [readMessages, setReadMessages] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // сменили сервер — права на нём могут быть другими: оставляем только доступные
  useEffect(() => {
    setPerms((p) => {
      const allowed = p.filter((x) => canGrant(guild, x))
      return allowed.length ? allowed : defaultsFor(guild)
    })
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [guild?.id, guild?.perms])

  const already = guild ? isOn(guild) : false
  const flip = (p: Permission, on: boolean) => setPerms((list) => (on ? [...list.filter((x) => x !== p), p] : list.filter((x) => x !== p)))

  const add = async () => {
    if (!guild || busy || already) return
    setBusy(true)
    setError(null)
    try {
      const res = await api.addGuildBot(guild.id, bot.id, perms, readMessages)
      if (res.guild) chat.upsertGuild(res.guild)
      chat.toast({ title: `${bot.displayName} теперь на «${guild.name}»`, text: 'Набери «/» в канале, чтобы увидеть его команды' })
      ui.closeBotModal()
      // по ссылке — сразу на сервер, куда добавили
      if (!fixedGuildId) {
        ui.closeOverlays()
        chat.setView({ kind: 'guild', guildId: guild.id })
      }
    } catch (err) {
      setError(errorText(err))
      setBusy(false)
    }
  }

  const mine = owner?.id === meId

  return (
    <Modal title="Добавить бота" subtitle={guild && fixed ? `На сервер «${guild.name}»` : 'Выбери сервер и что бот сможет на нём делать.'} onClose={ui.closeBotModal}>
      <div className="addbot">
        <div className="addbot__bot">
          <Avatar user={bot} size={56} />
          <div className="addbot__who">
            <div className="addbot__name">
              <span className="truncate">{bot.displayName}</span>
              <BotTag size={15} />
            </div>
            <div className="addbot__login truncate">@{bot.username}</div>
            {owner && (
              <div className="addbot__owner">
                <Avatar user={owner} size={18} />
                <span className="truncate">
                  {mine ? 'Твой бот' : <>Автор: <b>{owner.displayName}</b> @{owner.username}</>}
                </span>
                {bot.public === false && (
                  <span className="addbot__private" data-tip="Не публичный: добавить его может только автор">
                    <Lock size={12} /> личный
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
        {(bot.description || bot.bio) && <p className="addbot__desc">{bot.description || bot.bio}</p>}

        {!fixed && (
          <div className="addbot__block">
            <span className="set-group__title">Сервер</span>
            {choices.length === 0 ? (
              <p className="muted">Нет серверов, где у тебя есть право «Управлять сервером», — добавить бота некуда.</p>
            ) : (
              <div className="addbot__guilds" role="radiogroup" aria-label="Сервер">
                {choices.map((g) => {
                  const on = isOn(g)
                  return (
                    <button
                      key={g.id}
                      type="button"
                      role="radio"
                      aria-checked={g.id === guildId}
                      className={`addbot__guild${g.id === guildId ? ' is-active' : ''}${on ? ' is-done' : ''}`}
                      onClick={() => setGuildId(g.id)}
                    >
                      <span className="addbot__guild-icon">{initials(g.name)}</span>
                      <span className="truncate">{g.name}</span>
                      {on ? <span className="addbot__guild-note">уже здесь</span> : g.id === guildId ? <Check size={15} className="addbot__guild-check" /> : null}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        )}

        {guild && !already && (
          <>
            <div className="addbot__block">
              <span className="set-group__title">Что бот сможет</span>
              <p className="addbot__note">У бота будет своя роль «{bot.displayName}» с этими правами. Выдать можно только то, что можешь сам; «Администратора» боту не дают.</p>
              {groups.length === 0 && <p className="muted">У тебя нет прав, которые можно передать боту.</p>}
              {groups.map((g) => (
                <div key={g.title} className="addbot__perms">
                  <span className="addbot__group">{g.title}</span>
                  {g.perms.map((p) => (
                    <Check2 key={p} label={PERMISSION_INFO[p].label} hint={PERMISSION_INFO[p].description} checked={perms.includes(p)} onChange={(on) => flip(p, on)} />
                  ))}
                </div>
              ))}
            </div>
            <div className="addbot__block addbot__block--read">
              <Check2 label="Читать все сообщения" hint={READ_ALL_HINT} checked={readMessages} onChange={setReadMessages} strong />
            </div>
          </>
        )}
        {guild && already && <p className="addbot__note addbot__note--done">Этот бот уже есть на «{guild.name}».</p>}
        {!guild && choices.length > 0 && choices.every(isOn) && <p className="addbot__note addbot__note--done">Бот уже есть на всех серверах, где ты управляешь.</p>}

        {error && <div className="modal__error">{error}</div>}
        <div className="modal__actions addbot__actions">
          {onBack ? (
            <button type="button" className="btn btn--ghost" onClick={onBack} disabled={busy}>
              Назад
            </button>
          ) : (
            <button type="button" className="btn btn--ghost" onClick={ui.closeBotModal} disabled={busy}>
              Отмена
            </button>
          )}
          <button className="btn btn--primary" onClick={() => void add()} disabled={!guild || already || busy}>
            {busy && <LoaderCircle size={16} className="spin" />} Добавить
          </button>
        </div>
      </div>
    </Modal>
  )
}

/** Галочка с подписью и пояснением — кликается целиком */
function Check2({ label, hint, checked, onChange, strong }: { label: string; hint?: string; checked: boolean; onChange: (on: boolean) => void; strong?: boolean }) {
  return (
    <label className={`check-row${checked ? ' is-on' : ''}${strong ? ' check-row--strong' : ''}`}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className="check-row__box" aria-hidden="true">
        <Check size={13} strokeWidth={3} />
      </span>
      <span className="check-row__text">
        <span className="check-row__label">{label}</span>
        {hint && <span className="check-row__hint">{hint}</span>}
      </span>
    </label>
  )
}
