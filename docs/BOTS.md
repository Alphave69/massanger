# Боты в Nuntius

Пока идёт закрытое тестирование, создавать ботов и управлять ими могут только администраторы
приложения. Для добавления и настройки также нужно право «Управлять сервером». При снятии
прав администратора боты этого человека отключаются. Обычные участники могут вызывать команды.
Для получения вложений отправляй заголовок `Authorization: Bot <токен>` только на адрес своего
Nuntius. Для бота действуют те же ограничения, что для получения сообщений через gateway.

Бот — отдельная программа. Она работает у своего автора (на компьютере, на своём VPS) и подключается к Nuntius
по **токену бота**: через HTTP-запросы (Bot API) и поток событий (gateway). Код бота никогда не исполняется на
сервере Nuntius и не видит ни базу, ни файлы сервера — только то, что разрешено правами его роли.

Этот документ — справочник для тех, кто пишет ботов, и договор между сервером, приложением и библиотекой.

## Быстрый старт

Бот за пять минут — на готовой библиотеке [`nuntius-bot`](../sdk/nuntius-bot) (JavaScript, Node.js):

1. **Создай бота.** Nuntius → Настройки → **Боты** → «Создать бота». Скопируй токен (`nbt_…`) — его покажут
   один раз.
2. **Добавь его на свой сервер.** Настройки сервера → **Боты** → «Добавить бота». Для примеров хватит
   «Отправлять сообщения»; приветствию с ролью нужно «Управлять ролями», а `/clear` — «Управлять сообщениями»
   и галочка «Читать все сообщения».
3. **Поставь Node.js** 18 или новее: <https://nodejs.org> (проверка — `node -v`).
4. **Возьми библиотеку** — папку `sdk/nuntius-bot` из репозитория. Либо скопируй её к себе, либо подключи
   к своему проекту: `npm i --install-links ./sdk/nuntius-bot` (путь — к этой папке; без `--install-links` npm
   только сошлётся на папку, и тогда в ней самой нужно один раз выполнить `npm install`).
5. **Запусти пример:**

   ```bash
   cd sdk/nuntius-bot
   npm install
   NUNTIUS_TOKEN=nbt_… NUNTIUS_URL=https://nuntius.site node examples/dice.js
   ```

   В Windows (PowerShell): `$env:NUNTIUS_TOKEN="nbt_…"; node examples/dice.js`. Ещё удобнее — файл `.env`
   со строкой `NUNTIUS_TOKEN=nbt_…` и `node --env-file=.env examples/dice.js` (Node 20.6+).
6. Бот появится «в сети». Напиши в канале `/roll 20`.

Свой бот — один файл (`bot.js`, в `package.json` проекта — `"type": "module"`):

```js
import { Bot } from 'nuntius-bot'

const bot = new Bot({ token: process.env.NUNTIUS_TOKEN, url: 'https://nuntius.site' })
bot.command({ name: 'ping', description: 'Проверка связи' }, (ctx) => ctx.reply('pong'))
bot.on('message', (msg) => msg.mentionsMe && msg.reply('Я тут 👋'))
await bot.start()
```

Остальные примеры — `welcome.js`, `poll.js`, `moderation.js`, `echo-mention.js` — и вся библиотека описаны ниже,
в разделе [SDK](#sdk-библиотека-nuntius-bot), и в [README библиотеки](../sdk/nuntius-bot/README.md). Писать можно
и на любом другом языке: ниже — весь договор (HTTP и Socket.IO).

## Как появляется бот

1. Настройки → **Боты** → «Создать бота». Задаёшь имя (и, если хочешь, аватарку и описание).
2. Nuntius показывает **токен** — один раз. Сохрани его: это пароль бота. Потерял или засветил — «Сбросить токен»,
   старый сразу перестаёт работать, а подключённый бот отключается.
3. Бота добавляют на сервер: в настройках сервера → **Боты** → «Добавить бота» (по id или по ссылке
   `https://<сайт>/?addbot=<id бота>`). Добавить может только тот, у кого есть право «Управлять сервером»,
   и только если бот публичный или это его собственный бот. При добавлении выбирают, что бот может.
4. Запускаешь программу бота с токеном — бот появляется «в сети».

## Безопасность (как это устроено и почему боту не сломать ядро)

- Бот — участник сервера со **своей ролью** (она создаётся при добавлении, называется как бот, её нельзя
  удалить или выдать кому-то ещё). Все действия бота проходят **те же проверки прав**, что и у человека.
- **«Администратор» боту не выдаётся** никак: ни при добавлении, ни через роли.
- Бот выдаёт роли и выгоняет участников, только если у него есть на это право и человек/роль **ниже** его роли.
- По умолчанию бот **не читает переписку**: ему приходят только команды ему (`/команда`), сообщения с его
  упоминанием (`<@id бота>`) и ответы на его сообщения. Читать всё (и историю) — отдельная галочка
  «Читать все сообщения», её ставит админ сервера.
- Бот видит только каналы, которые его роль может видеть.
- Токен хранится на сервере только в виде отпечатка (SHA-256). У бота нет пароля и почты — войти в приложение
  как человек он не может, а токеном человека нельзя пользоваться в Bot API.
- Лимиты частоты на каждого бота (ответ `429` и заголовок `Retry-After`), ограничения длины и количества.
- Боту нельзя написать в личку и нельзя добавить его в друзья; в голосовые каналы боты пока не заходят.
- Админ сервера выгоняет бота; админ приложения может заблокировать бота везде (как пользователя).
- Сервер никуда не ходит по просьбе бота (нет «загрузи вот эту ссылку») — через бота нельзя добраться до
  внутренней сети сервера.

## Токен

Вид: `nbt_<id бота>.<секрет>`. В запросах — заголовок:

```
Authorization: Bot nbt_8f3c….Qm9…
```

## Bot API (HTTP)

Адрес: `https://<сайт>/api/bot/v1`. Тело — JSON. Ошибка — код HTTP и `{ "error": "понятный текст" }`.
Лимит — `429` с `Retry-After` (секунды).

| Метод и путь | Что делает | Нужно |
| ------------ | ---------- | ----- |
| `GET /me` | бот и список серверов, где он есть | — |
| `GET /guilds/:guildId` | сервер: каналы (только видимые боту), роли, участники | бот на сервере |
| `GET /channels/:channelId/messages?limit=50&before=<id>` | история канала (до 100 за раз, новые в конце) | видит канал + «Читать все сообщения» |
| `POST /channels/:channelId/messages` | написать: `{ content, replyTo? }` → сообщение | `SEND_MESSAGES` |
| `PATCH /channels/:channelId/messages/:messageId` | изменить своё: `{ content }` | автор — бот |
| `DELETE /channels/:channelId/messages/:messageId` | удалить своё или чужое | своё; чужое — `MANAGE_MESSAGES` |
| `PUT /channels/:channelId/messages/:messageId/reactions/:emoji` | поставить реакцию | видит сообщение |
| `DELETE /channels/:channelId/messages/:messageId/reactions/:emoji` | убрать свою реакцию | — |
| `POST /channels/:channelId/typing` | «печатает…» на несколько секунд | `SEND_MESSAGES` |
| `PUT /guilds/:guildId/members/:userId/roles/:roleId` | выдать роль | `MANAGE_ROLES`, роль ниже роли бота |
| `DELETE /guilds/:guildId/members/:userId/roles/:roleId` | забрать роль | то же |
| `DELETE /guilds/:guildId/members/:userId` | выгнать с сервера | `KICK_MEMBERS`, человек ниже бота |
| `PUT /commands` | задать список слэш-команд бота (заменяет прежний) | — |
| `POST /interactions/:id/reply` | ответить на команду: `{ content, ephemeral? }` | команда пришла этому боту |

`emoji` в пути — через `encodeURIComponent`.

### Слэш-команды

Бот сам регистрирует свои команды (`PUT /commands`), и они появляются в подсказках `/` у всех на серверах,
где есть бот:

```json
[
  {
    "name": "roll",
    "description": "Бросить кубик",
    "options": [{ "name": "sides", "description": "Сколько граней", "type": "integer", "required": false }]
  }
]
```

- `name` — 1–32 символа: латиница в нижнем регистре, цифры, `-`, `_`; не больше 25 команд.
- `description` — до 100 символов; у опций те же правила, не больше 10 опций.
- `type` опции: `string`, `integer`, `number`, `boolean`, `user`, `channel`, `role`.
  Последняя опция типа `string` забирает весь оставшийся текст. `user` — упоминание или `@логин`.

Человек пишет `/roll 20` → боту приходит событие `interaction:create`. Ответ — `POST /interactions/:id/reply`:

- первый ответ — в течение 15 минут, дальше ещё до 5 ответов по той же команде (тоже в течение 15 минут);
- обычный ответ — сообщение от бота с пометкой «… использовал /roll»;
- `ephemeral: true` — ответ увидит только тот, кто вызвал команду (он не сохраняется в истории).

Если бот не в сети, человек сразу получает «Бот сейчас не в сети».

### Лимиты

| Что | Сколько |
| --- | ------- |
| Все запросы одного бота | 60 за 10 секунд |
| Сообщения одного бота в один канал | 5 за 5 секунд |
| Реакции | 10 за 5 секунд |
| Длина сообщения | 4000 символов |
| Ботов у одного владельца | 5 |
| Ботов на одном сервере | 10 |
| Одновременных подключений к gateway | 1 на бота (новое отключает старое) |

## Поток событий (gateway)

Socket.IO, пространство `/bot`:

```js
import { io } from 'socket.io-client'
const socket = io('https://<сайт>/bot', { auth: { token: process.env.NUNTIUS_TOKEN } })
socket.on('ready', ({ user, guilds }) => console.log('я', user.displayName, 'на', guilds.length, 'серверах'))
```

| Событие | Данные | Когда |
| ------- | ------ | ----- |
| `ready` | `{ user, guilds: [{ id, name }] }` | сразу после подключения |
| `message:create` | сообщение + `guildId` | новое сообщение (с учётом «Читать все сообщения», см. выше; свои — не приходят) |
| `message:update` | сообщение + `guildId` | изменили текст или реакции (только с «Читать все сообщения») |
| `message:delete` | `{ id, channelId, guildId }` | удалили (только с «Читать все сообщения») |
| `interaction:create` | `{ id, command, options, text, guildId, channelId, user, member: { roles } }` | вызвали команду бота |
| `member:add` | `{ guildId, user }` | на сервер пришёл человек |
| `member:remove` | `{ guildId, userId }` | человек ушёл или его выгнали |
| `guild:join` | `{ guild: { id, name } }` | бота добавили на сервер |
| `guild:leave` | `{ guildId }` | бота убрали с сервера |

`options` — объект `имя → значение` уже нужного типа (`integer` — число, `user` — id человека).
`text` — всё, что написали после имени команды, как есть.

Ошибка входа (неверный или сброшенный токен, бот заблокирован) — `connect_error` с текстом `unauthorized`.

## SDK: библиотека nuntius-bot

Папка `sdk/nuntius-bot`: ES-модуль для Node.js 18+, без сборки, зависимость — `socket.io-client`. Типы —
`index.d.ts`. Подробно, с примерами — [README библиотеки](../sdk/nuntius-bot/README.md).

### Бот

```js
import { Bot, NuntiusApiError, mention, hasPermission } from 'nuntius-bot'
const bot = new Bot({ token, url, logger?, debug?, syncCommands?, readyTimeout?, rest?, socketOptions? })
```

- `token` проверяется сразу (вид `nbt_<id>.<секрет>`); в логах, ошибках и `console.log(bot)` его нет.
- `url` — адрес сайта (`https://nuntius.site`), без `/api`.
- `bot.start()` — `GET /me` → `PUT /commands` (список из `bot.command`; `syncCommands: false` — не трогать) →
  gateway `/bot`; промис выполняется на `ready`. Неверный токен — отклоняется с `NuntiusApiError` 401.
- `bot.stop()` — отключиться. `bot.id` (из токена), `bot.user`, `bot.guilds`, `bot.connected`.

### Команды

`bot.command({ name, description, options }, handler)` — описание проверяется по правилам из «Слэш-команды»
ещё до запроса. Обработчик получает `ctx`:

| `ctx` | |
| --- | --- |
| `reply(text \| { content, ephemeral })` | `POST /interactions/:id/reply`; обычный ответ возвращает сообщение, скрытый — `null` |
| `followUp(…)`, `ephemeral(text)` | ещё ответ (всего до 6), скрытый ответ |
| `options`, `text` | опции из `interaction:create` (типы — как прислал сервер), сырой текст |
| `user`, `member`, `channelId`, `guildId`, `command`, `id` | из `interaction:create` |
| `replied`, `replyCount` | отвечали ли уже |

Обработчик бросил ошибку → она в логе и в событии `error`, а если ответа ещё не было — вызвавшему уходит скрытое
«Команда упала: …». Команда без обработчика (и без подписки на `interaction`) → скрытое «Эта команда у бота
больше не работает».

### События

| Событие библиотеки | Событие gateway | Аргумент |
| ------------------ | --------------- | -------- |
| `ready` | `ready` | `{ user, guilds, reconnected }` — после каждого (пере)подключения |
| `message` | `message:create` | `Message` |
| `messageUpdate` | `message:update` | `Message` |
| `messageDelete` | `message:delete` | `{ id, channelId, guildId }` |
| `interaction` | `interaction:create` | `ctx` |
| `memberAdd` / `memberRemove` | `member:add` / `member:remove` | `{ guildId, user }` / `{ guildId, userId }` |
| `guildJoin` / `guildLeave` | `guild:join` / `guild:leave` | `{ guild }` / `{ guildId }` |
| `error` | — | `(err, { where })`: ошибка в обработчике или библиотеке |
| `disconnect` | — | `{ reason, reconnecting }` |
| `reconnecting` | — | `{ attempt }` |

Обработчики могут быть `async`; их ошибки не роняют процесс (лог + `error`).

`Message` — поля сообщения с сервера и `reply(text)`, `react(emoji)`, `unreact(emoji)`, `edit(text)`, `delete()`,
`mentionsMe`, `isReplyToMe`, `isMine`, `cleanContent`.

### Методы

| Метод | Запрос |
| ----- | ------ |
| `send(channelId, text, { replyTo })` | `POST /channels/:channelId/messages` |
| `edit(channelId, messageId, text)` / `delete(channelId, messageId)` | `PATCH` / `DELETE /channels/:channelId/messages/:messageId` |
| `react(channelId, messageId, emoji)` / `unreact(…)` | `PUT` / `DELETE …/reactions/:emoji` |
| `typing(channelId)` | `POST /channels/:channelId/typing` |
| `addRole(guildId, userId, roleId)` / `removeRole(…)` | `PUT` / `DELETE /guilds/:guildId/members/:userId/roles/:roleId` |
| `kick(guildId, userId)` | `DELETE /guilds/:guildId/members/:userId` |
| `guild(guildId)` | `GET /guilds/:guildId` |
| `history(channelId, { limit, before })` | `GET /channels/:channelId/messages` |
| `me()` | `GET /me` |
| `syncCommands()` | `PUT /commands` |
| `api(method, path, body?, query?)` | любой путь внутри `/api/bot/v1` |

Ошибка ответа — `NuntiusApiError { status, message, method, path, body, retryAfter }` (`status: 0` — нет связи).
Помощники: `mention(id)` → `<@id>`, `roleMention`, `channelMention`; `hasPermission(guild, userId, perm, channelId?)`
и `permissionsOf(…)` — права по данным `guild()` тем же расчётом, что на сервере.

### Надёжность

- Очередь на каждый маршрут (метод + путь; id канала, сервера и команды учитываются, id сообщений и эмодзи — нет):
  запросы по одному маршруту идут строго по одному.
- Лимиты из таблицы «Лимиты» библиотека соблюдает сама (лишнее ждёт): 60 запросов за 10 с, 5 сообщений за 5 с в
  канал (обычные ответы на команды — тоже), 10 реакций за 5 с. `rest: { rateLimit: false }` — выключить.
- `429` → ждём `Retry-After` и повторяем, до 3 раз (`rest.maxRetries`); `Retry-After` больше 60 с
  (`rest.maxRetryAfter`) — сразу ошибка 429.
- Сетевой сбой и 502–504 — повтор (дважды) только для `GET` и `PUT`.
- Gateway: обрыв — переподключение с паузой 1 → 30 с; `connect_error` `unauthorized` — без повторов
  (`NuntiusApiError` 401); сервер отключил сам (`io server disconnect`: вторая копия, сброс токена) — без повторов;
  `connect_error` `rate_limited` — повтор через 20–60 с.

## Для сервера и приложения (как устроено внутри)

- Бот хранится как пользователь с полем `bot` (`ownerId`, `tokenHash`, `description`, `public`, `commands`,
  `createdAt`). Его не добавляют на общий сервер, ему не считают значки, у него нет пароля и почты.
  `publicUser` отдаёт `bot: true` — приложение рисует значок «БОТ».
- Сервер (`Guild`) хранит `bots: { [botId]: { roleId, readMessages, addedBy, addedAt } }`; роль бота —
  `Role.managed = <id бота>`: её нельзя удалить (только вместе с ботом), выдать другим, дать ей «Администратора».
- Сообщение-ответ на команду: `Message.interaction = { userId, command }`.
- Человек вызывает команду событием сокета `command:run` `{ channelId, botId, command, text }` → ack
  `{ ok: true }` или `{ error }`. Скрытый ответ приходит ему событием `command:ephemeral`
  `{ channelId, botId, interactionId, content }`.
- Управление своими ботами (токен человека):
  - `GET /api/bots` — мои боты; `POST /api/bots { name }` → `{ bot, token }`;
  - `PATCH /api/bots/:id { displayName?, description?, public? }`; `POST /api/bots/:id/token` → `{ token }`;
  - `POST /api/bots/:id/avatar { uploadId }` / `DELETE /api/bots/:id/avatar`; `DELETE /api/bots/:id`;
  - `GET /api/bots/lookup/:id` — что показать в окне «Добавить бота» (чужой непубличный — 404).
- Боты на сервере (токен человека): `GET /api/guilds/:id/bots`;
  `POST /api/guilds/:id/bots { botId, permissions, readMessages }` (право `MANAGE_SERVER`, выдать можно только
  те права, что есть у самого добавляющего, без `ADMINISTRATOR`); `PATCH /api/guilds/:id/bots/:botId
  { readMessages }`; `DELETE /api/guilds/:id/bots/:botId` (`MANAGE_SERVER` или `KICK_MEMBERS`).
- В данных сервера, которые получает приложение (`serializeGuild`), есть `bots: [{ id, commands, readMessages }]` —
  по ним композер показывает команды ботов в подсказках `/`.
