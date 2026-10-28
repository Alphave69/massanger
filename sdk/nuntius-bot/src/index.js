/**
 * nuntius-bot — библиотека для ботов Nuntius.
 *
 * ```js
 * import { Bot } from 'nuntius-bot'
 * const bot = new Bot({ token: process.env.NUNTIUS_TOKEN, url: process.env.NUNTIUS_URL })
 * bot.command({ name: 'ping', description: 'Проверка связи' }, (ctx) => ctx.reply('pong'))
 * await bot.start()
 * ```
 *
 * Договор с сервером — docs/BOTS.md. Типы — index.d.ts.
 */
export { Bot, VERSION, MAX_MESSAGE_LENGTH } from './bot.js'
export { NuntiusApiError } from './errors.js'
export { Message, CommandContext, MAX_REPLIES } from './structures.js'
export { OPTION_TYPES, MAX_COMMANDS, MAX_OPTIONS, normalizeCommand, normalizeOptions, coerceOption, parseText } from './commands.js'
export { LIMITS, routeKey, parseRetryAfter, RestClient } from './rest.js'
export { mention, roleMention, channelMention, parseToken } from './util.js'
export { hasPermission, permissionsOf } from './permissions.js'
