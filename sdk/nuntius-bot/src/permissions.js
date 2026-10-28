/**
 * Права участника по данным GET /guilds/:id — тот же расчёт, что на сервере:
 * @everyone + роли участника; владелец и «Администратор» — всё; потом исключения канала
 * (сначала для @everyone, затем запреты и разрешения ролей участника).
 *
 * Сервер всё равно проверяет права сам. Это — чтобы бот мог заранее решить, слушаться ли
 * человека (например, /clear только для тех, кто сам может удалять сообщения).
 */

export const PERMISSIONS = [
  'ADMINISTRATOR',
  'MANAGE_SERVER',
  'MANAGE_ROLES',
  'MANAGE_CHANNELS',
  'KICK_MEMBERS',
  'CREATE_INVITE',
  'VIEW_CHANNEL',
  'SEND_MESSAGES',
  'ATTACH_FILES',
  'MANAGE_MESSAGES',
  'MENTION_EVERYONE',
  'CONNECT',
  'SPEAK',
  'VIDEO',
  'MUTE_MEMBERS',
  'MOVE_MEMBERS',
]

/** Права, которые можно переопределить в канале */
export const CHANNEL_PERMISSIONS = ['VIEW_CHANNEL', 'SEND_MESSAGES', 'ATTACH_FILES', 'MANAGE_MESSAGES', 'MENTION_EVERYONE', 'CONNECT', 'SPEAK', 'VIDEO', 'MUTE_MEMBERS', 'MOVE_MEMBERS']

const memberIdOf = (m) => (typeof m === 'string' ? m : m?.id ?? m?.user?.id ?? m?.userId)

/** id ролей участника (без @everyone) */
function memberRoleIds(guild, userId) {
  const fromMap = guild.memberRoles?.[userId]
  if (Array.isArray(fromMap)) return fromMap
  const member = Array.isArray(guild.members) ? guild.members.find((m) => memberIdOf(m) === userId) : undefined
  return Array.isArray(member?.roles) ? member.roles.map((r) => (typeof r === 'string' ? r : r?.id)) : []
}

/**
 * Права участника на сервере или в канале.
 * @param {any} guild ответ bot.guild(id)
 * @param {string} userId
 * @param {string} [channelId] если указан, учитываются исключения этого канала
 * @returns {Set<string>}
 */
export function permissionsOf(guild, userId, channelId) {
  if (!guild || typeof guild !== 'object') return new Set()
  const all = () => new Set(PERMISSIONS)
  if (guild.ownerId === userId) return all()
  if (Array.isArray(guild.members) && guild.members.length && !guild.members.some((m) => memberIdOf(m) === userId)) return new Set()

  const roles = Array.isArray(guild.roles) ? guild.roles : []
  const everyone = roles.find((r) => r.id === guild.id)
  const mine = new Set(memberRoleIds(guild, userId))
  const own = roles.filter((r) => r.id !== guild.id && mine.has(r.id))

  const out = new Set(everyone?.permissions ?? [])
  for (const r of own) for (const p of r.permissions ?? []) out.add(p)
  if (out.has('ADMINISTRATOR')) return all()
  if (!channelId) return out

  const channel = Array.isArray(guild.channels) ? guild.channels.find((c) => c.id === channelId) : undefined
  const overrides = channel?.overrides ?? {}
  const apply = (deny, allow) => {
    for (const p of deny ?? []) if (CHANNEL_PERMISSIONS.includes(p)) out.delete(p)
    for (const p of allow ?? []) if (CHANNEL_PERMISSIONS.includes(p)) out.add(p)
  }
  const ev = overrides[guild.id]
  if (ev) apply(ev.deny, ev.allow)
  const deny = []
  const allow = []
  for (const r of own) {
    const o = overrides[r.id]
    if (!o) continue
    deny.push(...(o.deny ?? []))
    allow.push(...(o.allow ?? []))
  }
  apply(deny, allow)
  if (!out.has('VIEW_CHANNEL')) for (const p of CHANNEL_PERMISSIONS) out.delete(p)
  return out
}

/**
 * Есть ли у участника право (на сервере или в канале).
 * @param {any} guild ответ bot.guild(id)
 * @param {string} userId
 * @param {string} permission например 'MANAGE_MESSAGES'
 * @param {string} [channelId]
 */
export const hasPermission = (guild, userId, permission, channelId) => permissionsOf(guild, userId, channelId).has(permission)
