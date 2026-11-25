# Nuntius

Свой мессенджер для себя и друзей. Монохромный дизайн: чистый чёрный и белый, свечение, сфера из точек на фоне.

## Что уже есть

- **Почта:** регистрация с кодом из письма, вход по логину или почте, «Забыл пароль?», привязка почты в настройках.
- **Вход и регистрация.** Большая сфера из ~1600 точек: точки разлетаются от курсора и возвращаются, клик даёт ударную волну. После входа сфера укатывается вправо и остаётся на фоне приглушённой. От новых сообщений она вздрагивает.
- **Серверы и каналы.** Общий сервер для всех, свои серверы, приглашения по коду.
- **Друзья.** Заявки по логину, принять, отклонить, удалить. Уведомления о заявках.
- **Личные сообщения** с друзьями и людьми с общих серверов, непрочитанные и всплывающие уведомления со звуком.
- **Статусы:** в сети ● · не активен ◐ (ставится сам через 5 минут бездействия) · спит ☾ · не беспокоить ⊖ (без звуков и уведомлений) · невидимка ○. Плюс свой текстовый статус.
- **Профили:** карточка по клику на любого человека, профиль собеседника справа в личке.
- **Чат:** пузыри сообщений, группировка, разделители по дням, «печатает…», анимации появления.
- **Фото, видео и файлы:** скрепка, перетаскивание и вставка из буфера; фото — сеткой с просмотром на весь экран, видео и аудио — плеером, остальное — карточкой «скачать».
- **Свой профиль:** аватарка (в том числе живая GIF), баннер и неброский цвет профиля.
- **Голос и видео:** голосовые каналы и звонки в личке (WebRTC «каждый с каждым», при плохой сети — через наш TURN-сервер), выбор микрофона и камеры, шумоподавление (встроенное или нейросетевое RNNoise), проверка микрофона, камера, демонстрация экрана со звуком (несколько демонстраций рядом, «крупно», во весь экран), громкость каждого человека и его демонстрации отдельно, меню участника (заглушить, модерация).
- **Музыка в голосе:** кнопка «Музыка» в звонке или `/play ссылка или название` в чате — играет у всех в канале: Яндекс Музыка (через аккаунт владельца сервера), YouTube и другие сайты (yt-dlp), прямые ссылки и аудио, загруженное в Nuntius. Альбомы и плейлисты Яндекса целиком, очередь, пауза, `/pause`, `/skip`, `/stop`, своя громкость музыки; на сцене звонка музыка видна отдельной плиткой, как участник. Сервер перекодирует звук один раз (ffmpeg) и раздаёт всем одним потоком.
- **Роли и права** как в Discord: роли с цветами и правами, исключения по каналам, упоминания @ник / @роль / @everyone, модерация.
- **Темы:** 16 тем, свой акцентный цвет, компактный режим; телефон — отдельная раскладка со свайпами, можно установить как приложение (PWA).
- **Значки и пасхалки** за активность.
- **Приложение для Windows** (Electron): своя рамка окна, трей, уведомления, само обновляется с сайта.
- **Боты:** платформа для ботов (Bot API, токены, слэш-команды) — сервер готов, интерфейс обкатывается, см. [docs/BOTS.md](docs/BOTS.md).

## Стек

| Часть  | Технологии                                                         |
| ------ | ------------------------------------------------------------------ |
| client | React 19, TypeScript, Vite, zustand, lucide-react, шрифты локально |
| server | Node.js, Express 5, Socket.IO, JWT, bcrypt                         |
| голос  | WebRTC (mesh) + coturn (TURN) на том же VPS                        |
| desktop| Electron 44, electron-updater (обновления с сайта)                 |
| данные | JSON-файл `server/data/db.json` + `server/data/uploads/` (файлы)   |

## Почта (коды подтверждения)

Регистрация подтверждается кодом из письма, по почте можно войти и восстановить пароль.

1. Скопируй `server/.env.example` в `server/.env` и впиши пароль приложения Яндекса в `SMTP_PASS`.
   Файл `server/.env` в git не попадает — пароль остаётся только у тебя.
2. Проверь: `npm run check-mail` — должно быть «✅ вход … успешен» и прийти тестовое письмо.

Без `server/.env` всё тоже работает: коды печатаются в окне сервера.

## Запуск

**Windows, проще всего:** дважды кликнуть `start.bat` в папке проекта. Он сам скачает обновления, поставит зависимости, запустит сервер и откроет браузер. Окно не закрывать, пока пользуешься.

**Вручную (любая ОС):**

```bash
npm install
npm run dev
```

Браузер откроется сам на http://localhost:5173. Если включён VPN, добавь `localhost` в его исключения.

Продакшен (один порт):

```bash
npm run build
JWT_SECRET=какой-то-длинный-секрет npm start   # http://localhost:3001
```

## Структура

```
client/src/
  components/            интерфейс: Shell (каркас), Dock, GuildSidebar, HomeSidebar, ChatView,
                         MemberList, ProfileCard/ProfileView, UserBar, AuthPage, landing/ (сайт и «Скачать»),
                         chat/ (сообщения, вложения, меню, просмотр фото), voice/ (сцена звонка, плитки, меню),
                         guild/ (настройки сервера, роли, каналы, участники), settings/ (настройки),
                         badges/, eggs/, bots/
  lib/
    api.ts               REST-клиент и типы
    store.ts             состояние чата (zustand), realtime.ts — Socket.IO и переподключение
    voice.ts             голос, камера, демонстрация экрана (WebRTC)
    settings.ts          настройки «под себя», themes.ts — темы и подбор акцента
    uploads.ts           загрузка файлов, mentions.ts / linkify.ts — упоминания и ссылки
    swipe.ts, mobile.ts  телефон
  styles/                CSS: global (токены), app, messages, voice, settings, themes, media, mobile …
server/src/
  index.ts               REST + Socket.IO: вход, профили, друзья, лички, присутствие
  store.ts               хранилище (JSON), миграции
  auth.ts                пароли, JWT; codes.ts, mail.ts — коды и письма
  guilds.ts, roles.ts, permissions.ts, groups.ts, admin.ts   серверы, роли и права, группы, админка
  messages.ts, mentions.ts, spam.ts   сообщения, упоминания, анти-спам
  voice.ts               сигналинг голоса/видео/экрана, TURN
  uploads.ts, metadata.ts, downloads.ts   файлы (лимиты, EXIF/GPS), раздача приложения для Windows
  bots.ts, botApi.ts, botGateway.ts, interactions.ts   платформа ботов
desktop/                 приложение для Windows (Electron): main.js, picker.html (выбор экрана), titlebar
deploy/                  setup.sh, update.sh, backup.sh, Caddy, coturn, systemd
docs/BOTS.md             как писать ботов; sdk/nuntius-bot — библиотека для ботов
tools/claude-hud         отдельная утилита для разработки (дашборд Claude Code)
```

## Чтобы работало без твоего ПК

- **Сервер 24/7** — пошагово в [DEPLOY.md](DEPLOY.md): арендуешь VPS, запускаешь `deploy/setup.sh`, готово.
- **Приложение для Windows** (установщик, который можно просто скинуть друзьям) — в [desktop/README.md](desktop/README.md).

## Security

Nuntius is a small self-hosted messenger used by a group of friends. This section describes what the server protects against, how, and what it does not cover yet.

### Authentication

- Passwords are hashed with bcrypt (cost 10). Plain passwords are never stored or logged.
- Login sessions use JWTs signed with `JWT_SECRET` (HS256, valid for 30 days). Each token carries the user's `tokenVersion`. Changing the password or using "log out everywhere" increments it, which invalidates every older token. Banned users are rejected even with a valid token.
- There is no built-in fallback secret. If `JWT_SECRET` is shorter than 32 characters, or missing with `NODE_ENV=production`, the server refuses to start. In local development a random secret is generated on first start and saved to `server/.env`.
- E-mail confirmation codes (registration, password reset, e-mail change) have 6 digits. Only their SHA-256 hash is kept in memory. Each code expires after 10 minutes, allows at most 5 attempts, and can be resent at most once a minute. If the mail server is unreachable, the code is written to the server log so the owner can pass it on by hand.

### Abuse limits

All limits are in-memory sliding windows and reset when the server restarts.

| What | Limit |
| ---- | ----- |
| Failed logins per login/e-mail **from one IP** | 5 per 15 min |
| Failed logins per login/e-mail from all IPs together | 30 per hour |
| Failed logins per IP (any logins) | 20 per 15 min |
| Code e-mails per IP (register, reset, e-mail change) | 10 per hour |
| Messages per user (`message:send`) | 5 per 4 s, then a 2 s pause; repeated within 30 s — 3, 5, 8, up to 10 s |
| Reactions / edits / forwards per user | 12 per 4 s / 6 per 5 s / 5 per 5 s, then a short pause |
| File uploads per user | 60 per 10 min, 1000 MB per day (`UPLOAD_DAILY_MB`); at most 3 at the same time (8 for the whole server) |
| Size of one file | 100 MB (`UPLOAD_MAX_MB`); avatar 2 MB and 1024×1024 px, banner 5 MB and 1920×640 px |

Requests over a limit get HTTP 429 with `Retry-After` (for the daily upload quota: when the oldest upload of the last 24 hours stops counting). Messages over the limit are not delivered: the socket ack is `{ error, code: "slow_down", retryAfter }` (seconds; `retryAfterMs` is exact), and the client shows a warning with a countdown above the composer.

The app runs behind Caddy on the same machine. Express uses `trust proxy = loopback`, so `req.ip` is the real client address from `X-Forwarded-For`, and only the local proxy is trusted to set that header.

### Origins (CORS)

- The REST API (`/api`) and Socket.IO accept browser requests only from the site's own origin and from the origins in `CORS_ORIGINS` (comma-separated). `deploy/setup.sh` sets it to `https://<domain>`. In development it defaults to `http://localhost:5173`.
- Requests with any other `Origin` get 403.
- Socket.IO checks the `Origin` header in `allowRequest` before the handshake, because browsers do not apply CORS to WebSockets.

### Authorization

- Every socket event and REST route checks server permissions with role hierarchy and per-channel overrides on the server (`server/src/permissions.ts`), not only in the UI.
- Message, typing and voice events are sent only to users who can see the channel. Presence (online status) and public profile updates (name, status, badges, avatar/banner URLs) are broadcast to all signed-in users.
- A role can be mentioned (`<@&role>`) by any member only if the role is marked mentionable («Можно упоминать»). Otherwise only members with `MENTION_EVERYONE` in the channel or `MANAGE_ROLES` on the server can ping it.
- Links with a user name or password in the URL (`https://site@other.host`) are not turned into links. Shortened links always keep the host visible, and hosts that mix alphabets (e.g. a Cyrillic «а» in `apple.com`) are shown in punycode (`xn--…`).

### Files (photos, videos, attachments)

- Uploads go to `POST /api/uploads` (login required) and are stored in `server/data/uploads/` under a random 128-bit id. The file name the user picked is kept only as metadata.
- The body is streamed to a temporary file on disk (never buffered whole in memory). The daily quota is reserved from `Content-Length` before reading, so parallel uploads cannot exceed it.
- Images are read into memory once to strip metadata; images over 25 MB are processed one at a time, so a 1 GB server is not overrun by several large ones at once.
- Uploads are refused with 507 when less than 1 GB of disk would be left, so the database can always be saved. Node waits up to 60 minutes for a request body (instead of the default 5), so a 100 MB file gets through a slow connection.
- The type is detected from the file's first bytes (magic numbers), not from its name or `Content-Type`. A text file renamed to `.png` is stored and served as a generic file. MP3 needs a valid MPEG frame header (and a second frame where the file is long enough), so UTF-16 text with a BOM is not mistaken for audio.
- Images larger than 8192 px on a side or 16.7 MP (4096×4096) are served only as downloads, because every viewer's browser would have to decode them.
- Metadata is removed on the server, for every client: JPEG loses EXIF/XMP (APP1), IPTC (APP13), comments and anything after the image (MPF secondary images, «motion photo» videos); only the EXIF orientation is written back. PNG loses `eXIf`, `tEXt`, `iTXt`, `zTXt`, `tIME`. WebP loses its `EXIF` and `XMP ` chunks. In MP4/MOV/M4A the `udta` and `meta` boxes inside `moov` and each track (Android `©xyz`, iPhone `com.apple.quicktime.location.ISO6709`, camera model) and the top-level XMP `uuid` box are renamed to `free` and zeroed in place, so sample offsets stay valid. **Not stripped:** GIF comments, MP3 ID3 tags, WebM/Ogg/WAV tags and files served only as downloads (HEIC, PDF, ZIP, etc.).
- File names are cleaned (no paths, control or direction characters, no broken emoji halves) and sent in `Content-Disposition` as an ASCII fallback plus RFC 5987 `filename*`. A `Range` past the end of a file gets 416.
- Only PNG, JPEG, GIF, WebP images and MP4/MOV/WebM video and MP3/OGG/WAV/M4A audio are served inline with their real type. Everything else (PDF, ZIP, HTML, SVG, unknown) is served as `application/octet-stream` with `Content-Disposition: attachment`, so the browser downloads it instead of rendering it. Every file response also has `X-Content-Type-Options: nosniff` and a sandboxing `Content-Security-Policy`.
- A message may reference only the sender's own uploads that are not attached to anything yet. Attaching files to messages in server channels needs the `ATTACH_FILES` permission (in addition to `SEND_MESSAGES`).
- Deleting a message deletes its files once nothing else (a forwarded copy, an avatar) references them. Replacing an avatar or banner deletes the old image. Uploads that were never attached are removed after 24 hours.
- `deploy/backup.sh` keeps 14 daily snapshots of the uploads folder next to the database copies (hard links, so unchanged files take no extra space).

### Deployment hardening (`deploy/`)

- **HTTPS.** Caddy obtains TLS certificates automatically.
- **Firewall.** ufw allows only SSH, HTTP/HTTPS, and the TURN ports.
- **systemd sandbox.** The service runs as a dedicated `nuntius` user with `NoNewPrivileges`, `PrivateTmp`, `ProtectSystem=full` and `ProtectHome=read-only`. It can write only to `server/data`.
- **TURN.** coturn uses long-term credentials and denies relaying to private and loopback networks (`denied-peer-ip`), so it can't be used to reach the server's internal network.
- **Secrets.** `server/.env` holds the JWT secret, SMTP app password and TURN credentials. It is created by `setup.sh` with restrictive permissions and is git-ignored.

### Known limitations

- Messages are stored unencrypted in `server/data/db.json`, so whoever controls the server can read them. Voice and video are peer-to-peer WebRTC (DTLS-SRTP) unless relayed through TURN.
- Rate-limit counters live in memory and are lost on restart.
- The TURN credentials are static, not short-lived TURN REST credentials.
- There is no 2FA yet.
- **Files use capability URLs.** `GET /files/<id>.<ext>` needs no login, so `<img>` and `<video>` tags work without auth headers. The 128-bit random id is the only protection: anyone who gets the link (for example, someone forwards it outside Nuntius, or it ends up in a browser history or a proxy log) can open the file until it is deleted. Responses are marked `Cache-Control: private` and `Referrer-Policy: no-referrer` to limit leaks, but a leaked link can't be revoked except by deleting the message. Files are stored unencrypted on the server.

### Security fixes

- **Hard-coded JWT secret.** The server used to sign tokens with a hard-coded development secret whenever `JWT_SECRET` was not set. That string is visible in this public repository, so on such a deployment anyone could forge a login token for any user id. The production server was configured with a random secret by `setup.sh`. The fallback has now been removed, and the server refuses to start without a strong secret.
- **Missing limits.** Login and e-mail endpoints, and message sending, had no rate limits. Limits were added as described above.
- **Account lockout by strangers.** The first version of the login limit counted failures per login regardless of IP: 5 wrong passwords from anywhere locked the real owner out for 15 minutes, so anyone who knew a login could block that account. The strict limit is now per login + IP pair, so wrong passwords from an attacker's address don't block the owner's address. A softer per-login limit across all IPs (30 per hour) still slows down password guessing from many addresses. A successful login clears only that pair's counter, not the per-login one, so the owner signing in doesn't give a distributed attacker a fresh budget. Remaining trade-off: an attacker with many IP addresses can still exhaust the per-login limit and block that login for up to an hour.
- **Permissive CORS.** The API and Socket.IO accepted any origin. They are now restricted to the configured origins.

### Reporting a vulnerability

Please do not open a public issue for security problems. Contact the repository owner privately on GitHub, describe the issue, and give us time to fix it before disclosing.
