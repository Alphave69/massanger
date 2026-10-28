# nuntius-bot

Библиотека для ботов [Nuntius](https://nuntius.site): слэш-команды, события и все методы Bot API — в духе
маленького discord.js. Без сборки, одна зависимость (`socket.io-client`), Node.js 18+.

```js
import { Bot } from 'nuntius-bot'

const bot = new Bot({ token: process.env.NUNTIUS_TOKEN, url: 'https://nuntius.site' })

bot.command({ name: 'roll', description: 'Бросить кубик', options: [{ name: 'sides', type: 'integer', description: 'Граней' }] }, async (ctx) => {
  await ctx.reply(`🎲 ${1 + Math.floor(Math.random() * (ctx.options.sides ?? 6))}`)
})

bot.on('message', async (msg) => {
  if (msg.content === 'ping') await msg.reply('pong')
})

bot.on('memberAdd', async ({ guildId, user }) => {
  console.log(`${user.displayName} пришёл на сервер ${guildId}`)
})

await bot.start() // проверяет токен, регистрирует команды, подключается и ждёт ready
```

Договор с сервером (все пути, события, лимиты) — [docs/BOTS.md](../../docs/BOTS.md).

## Установка

1. Поставь [Node.js](https://nodejs.org) 18 или новее (`node -v`).
2. Создай бота: Nuntius → Настройки → **Боты** → «Создать бота». Скопируй токен — его покажут один раз.
3. Добавь бота на свой сервер: настройки сервера → **Боты** → «Добавить бота».
4. Подключи библиотеку к своему проекту — любым способом:
   - `npm i --install-links /путь/к/massanger/sdk/nuntius-bot` — npm положит копию библиотеки в `node_modules`
     вместе с её зависимостью;
   - или скопируй папку `nuntius-bot` к себе и выполни `npm i --install-links ./nuntius-bot`.

   Без `--install-links` npm делает только ссылку на папку и не ставит `socket.io-client` — тогда один раз
   выполни `npm install` в самой папке библиотеки.

Проекту нужен `"type": "module"` в `package.json` (или файлы `.mjs`): библиотека — ES-модуль.

## Примеры

В папке `examples/`:

| Файл | Что делает |
| ---- | ---------- |
| `dice.js` | `/roll [граней] [сколько]` и `/flip` |
| `welcome.js` | здоровается с новичками в канале `WELCOME_CHANNEL` и выдаёт роль `AUTO_ROLE` |
| `poll.js` | `/poll "Вопрос" "Вариант 1" "Вариант 2"` — опрос с реакциями |
| `moderation.js` | `/clear N` — удаляет последние сообщения (только по просьбе тех, у кого есть «Управлять сообщениями») |
| `echo-mention.js` | отвечает, когда его упоминают; показывает, что без «Читать все сообщения» бот видит только обращения к себе |

Каждый пример берёт токен из `NUNTIUS_TOKEN`, адрес — из `NUNTIUS_URL` (по умолчанию `https://nuntius.site`).

```bash
cd sdk/nuntius-bot
npm install                       # один раз: поставит socket.io-client
NUNTIUS_TOKEN=nbt_… node examples/dice.js
```

PowerShell:

```powershell
$env:NUNTIUS_TOKEN = "nbt_…"; node examples/dice.js
```

cmd.exe:

```bat
set NUNTIUS_TOKEN=nbt_… && node examples\dice.js
```

Удобнее всего — файл `.env` рядом (Node 20.6+), и токен не останется в истории терминала:

```bash
echo "NUNTIUS_TOKEN=nbt_…" > .env
node --env-file=.env examples/dice.js
```

`.env` не клади в git.

## new Bot(options)

| Опция | Что это |
| ----- | ------- |
| `token` | токен бота `nbt_<id>.<секрет>`; формат проверяется сразу, в тексте ошибки токена нет |
| `url` | адрес сайта: `https://nuntius.site` (или `http://localhost:3001` для своего сервера) |
| `logger` | свой логгер `{ debug, info, warn, error }`; `false` — молчать. По умолчанию — console с пометкой `[nuntius-bot]` |
| `debug` | `true` — печатать каждый запрос |
| `syncCommands` | `false` — не отправлять список команд в `start()` (по умолчанию отправляет) |
| `readyTimeout` | сколько ждать `ready` в `start()`, мс (60000; `0` — без ограничения) |
| `rest` | `{ maxRetries: 3, maxRetryAfter: 60, timeout: 15000, rateLimit: true }` — см. «Лимиты» |
| `socketOptions` | доп. настройки socket.io-client (`transports`, `reconnectionDelayMax`, …) |

Свойства: `bot.id` (из токена, сразу), `bot.user` и `bot.guilds` (после `start()`), `bot.connected`, `bot.commands`.

`await bot.start()` — `GET /me` (проверка токена и адреса) → `PUT /commands` → подключение к gateway; промис
выполняется на `ready`. Неверный токен — промис отклоняется с `NuntiusApiError` (`status: 401`).
`await bot.stop()` — отключиться.

## Слэш-команды

```js
bot.command(
  {
    name: 'warn',                      // 1–32: a–z, 0–9, «-», «_»
    description: 'Предупредить',       // до 100 символов
    options: [                         // до 10; по порядку, как их пишет человек
      { name: 'who', type: 'user', required: true, description: 'Кого' },
      { name: 'reason', type: 'string', description: 'За что' }, // последняя string забирает весь остаток
    ],
  },
  async (ctx) => {
    await ctx.reply(`⚠️ <@${ctx.options.who}>: ${ctx.options.reason ?? 'без причины'}`)
  },
)
```

Типы опций: `string`, `integer`, `number`, `boolean`, `user`, `channel`, `role`. Сервер сам разбирает текст
(значения с пробелами — в кавычках) и присылает уже нужные типы: `integer`/`number` — число, `boolean` — `true`/`false`,
`user`/`channel`/`role` — id. Не указанная опция — `undefined` (удобно `ctx.options.sides ?? 6`).
Ошибки в описании команды (имя, длина, тип, больше 25 команд) — сразу в `bot.command()`, до запроса.

Команда, объявленная после `start()`, уходит на сервер сама (одним запросом через 200 мс).

### ctx

| Что | |
| --- | --- |
| `ctx.reply(text)` | ответ в канал (сообщение бота с пометкой «… использовал /команда»); возвращает `Message` |
| `ctx.reply({ content, ephemeral: true })` | скрытый ответ — увидит только вызвавший; возвращает `null` |
| `ctx.followUp(...)` | ещё ответ; всего до 6 ответов за 15 минут |
| `ctx.ephemeral(text)` | короче для скрытого ответа |
| `ctx.options` | опции по имени |
| `ctx.text` | всё, что написали после `/команда`, как есть |
| `ctx.user` | кто вызвал (`{ id, username, displayName, … }`) |
| `ctx.member` | `{ roles: [id ролей] }` |
| `ctx.channelId`, `ctx.guildId`, `ctx.command`, `ctx.id` | |
| `ctx.replied`, `ctx.replyCount` | отвечали ли уже |

**Команда упала.** Если обработчик бросил ошибку (или промис отклонён), библиотека пишет её в лог, передаёт в событие
`error` и, если ответа ещё не было, отвечает вызвавшему скрытым «Команда упала: <первая строка ошибки>».
Бот при этом продолжает работать.

Если пришла команда без обработчика (осталась на сервере от старой версии бота) и никто не слушает `interaction`,
вызвавший получит скрытое «Эта команда у бота больше не работает».

## События

```js
bot.on('message', async (msg) => { … })
```

| Событие | Аргумент | Когда |
| ------- | -------- | ----- |
| `ready` | `{ user, guilds, reconnected }` | подключились (и после каждого переподключения — `reconnected: true`) |
| `message` | `Message` | новое сообщение: упоминание бота, ответ на его сообщение — или любое, если включено «Читать все сообщения». Свои не приходят |
| `messageUpdate` | `Message` | изменили текст или реакции (только с «Читать все сообщения»; свои сообщения — тоже, например реакции на опрос) |
| `messageDelete` | `{ id, channelId, guildId }` | удалили (только с «Читать все сообщения») |
| `interaction` | `ctx` | любая команда (до обработчика из `bot.command`) |
| `memberAdd` | `{ guildId, user }` | на сервер пришёл человек |
| `memberRemove` | `{ guildId, userId }` | человек ушёл или его выгнали |
| `guildJoin` | `{ guild: { id, name } }` | бота добавили на сервер |
| `guildLeave` | `{ guildId }` | бота убрали с сервера |
| `error` | `(err, { where })` | ошибка в обработчике или в работе библиотеки |
| `disconnect` | `{ reason, reconnecting }` | связь с gateway пропала |
| `reconnecting` | `{ attempt }` | очередная попытка переподключиться |

Обработчики могут быть `async`: брошенная ошибка не роняет процесс — она уходит в лог и в `error`
(встроенный лог выключается `logger: false`).

## Message

Все поля с сервера (`id`, `channelId`, `guildId`, `authorId`, `content`, `createdAt`, `editedAt`, `reactions`,
`replyTo`, `mentions`, `attachments`, `interaction`) и:

| | |
| --- | --- |
| `msg.reply(text)` | ответить с цитатой |
| `msg.react(emoji)` / `msg.unreact(emoji)` | реакция |
| `msg.edit(text)` | изменить (только своё) |
| `msg.delete()` | удалить (своё; чужое — с `MANAGE_MESSAGES`) |
| `msg.mentionsMe` | бота упомянули |
| `msg.isReplyToMe` | это ответ на сообщение бота |
| `msg.isMine` | сообщение бота |
| `msg.cleanContent` | текст без упоминания бота |

## Методы

| Метод | Bot API |
| ----- | ------- |
| `bot.send(channelId, text, { replyTo })` → `Message` | `POST /channels/:id/messages` |
| `bot.edit(channelId, messageId, text)` → `Message` | `PATCH …/messages/:id` |
| `bot.delete(channelId, messageId)` | `DELETE …/messages/:id` |
| `bot.react(channelId, messageId, emoji)` / `bot.unreact(…)` | `PUT` / `DELETE …/reactions/:emoji` |
| `bot.typing(channelId)` | `POST /channels/:id/typing` |
| `bot.addRole(guildId, userId, roleId)` / `bot.removeRole(…)` | `PUT` / `DELETE /guilds/:id/members/:id/roles/:id` |
| `bot.kick(guildId, userId)` | `DELETE /guilds/:id/members/:id` |
| `bot.guild(guildId)` → `{ id, name, ownerId, channels, roles, members, memberRoles }` | `GET /guilds/:id` |
| `bot.history(channelId, { limit, before })` → `Message[]` (новые в конце) | `GET /channels/:id/messages` |
| `bot.me()` → `{ user, guilds }` | `GET /me` |
| `bot.syncCommands()` | `PUT /commands` |
| `bot.api(method, path, body?, query?)` | любой запрос — для того, чего ещё нет в библиотеке |

Помощники: `mention(userId)` → `<@id>`, `roleMention(id)`, `channelMention(id)`,
`hasPermission(guild, userId, 'MANAGE_MESSAGES', channelId?)` и `permissionsOf(…)` — права участника по данным
`bot.guild()` (тот же расчёт, что на сервере: роли, владелец, исключения канала). Сервер всё равно проверяет права
сам; это — чтобы бот мог решить, слушаться ли человека.

## Ошибки

Ошибка Bot API — `NuntiusApiError`:

```js
import { NuntiusApiError } from 'nuntius-bot'

try {
  await bot.addRole(guildId, userId, roleId)
} catch (err) {
  if (err instanceof NuntiusApiError && err.status === 403) console.warn('Нет прав:', err.message)
  else throw err
}
```

`err.status` — HTTP-код (`0` — нет связи или сервер не ответил), `err.message` — текст от сервера,
`err.method`, `err.path`, `err.body`, `err.retryAfter` (для 429). Токена в ошибке нет.
Пустой текст, больше 4000 символов, кривой id — `TypeError`/`RangeError` ещё до запроса.

## Лимиты и надёжность

- **Не долбим сервер.** Запросы идут очередями по маршрутам (в один канал — по одному, по порядку), а лимиты из
  договора — 60 запросов за 10 с, 5 сообщений за 5 с в канал (ответы на команды — тоже), 10 реакций за 5 с —
  библиотека соблюдает сама: лишние запросы просто подождут. Отключить — `rest: { rateLimit: false }`.
- **429.** Если сервер всё же ответил `429`, ждём `Retry-After` и повторяем (до `maxRetries` = 3 раз; дольше
  `maxRetryAfter` = 60 с не ждём — сразу `NuntiusApiError` со `status: 429`). Пока маршрут ждёт, следующие
  запросы по нему тоже ждут.
- **Сеть.** `GET` и `PUT` при обрыве или ответе 502–504 повторяются дважды; `POST`/`PATCH`/`DELETE` — нет
  (сообщение могло дойти). Ожидание ответа — 15 с.
- **Gateway.** Обрыв связи или перезапуск сервера — socket.io переподключается сам с нарастающей паузой
  (1 → 30 с), события `disconnect` (`reconnecting: true`), `reconnecting` и снова `ready` (`reconnected: true`).
  Если сервер просит подключаться реже (`rate_limited`), библиотека ждёт 20–60 с и пробует снова.
- **Вторая копия.** У бота одно подключение: запустил вторую копию — первую сервер отключит
  (`disconnect` с `reason: 'io server disconnect'`, `reconnecting: false`), и она не будет переподключаться,
  чтобы копии не выбивали друг друга. То же после сброса токена.

## Токен

- Токен — это пароль бота. Не вставляй его в код и не коммить; бери из переменной окружения или `.env`.
- Библиотека проверяет формат сразу и никогда не пишет токен в лог: он не виден в `console.log(bot)`, в ошибках
  и в логе (даже с `debug: true`). Не включай `DEBUG=socket.io*` на чужих глазах — там socket.io печатает пакеты сам.
- Засветил — Настройки → Боты → «Сбросить токен». Старый сразу перестаёт работать.

## TypeScript

Типы — в `index.d.ts` (подхватываются сами):

```ts
bot.command<{ sides?: number }>({ name: 'roll', options: [{ name: 'sides', type: 'integer' }] }, (ctx) => ctx.reply(String(ctx.options.sides ?? 6)))
```

## Разработка

```bash
npm test   # node:test: разбор опций, проверки, очереди и повторы на поддельном HTTP- и Socket.IO-сервере
```
