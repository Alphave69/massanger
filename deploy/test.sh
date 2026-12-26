#!/usr/bin/env bash
# Проверяем на одноразовых данных, без sudo, systemd, интернета или реальной базы.
set -euo pipefail
src="$(cd "$(dirname "$0")" && pwd)"
APP=$(mktemp -d "${TMPDIR:-/tmp}/nuntius-deploy.XXXXXXXX")
trap 'if [[ $APP == "${TMPDIR:-/tmp}"/nuntius-deploy.???????? ]]; then rm -rf -- "$APP"; fi' EXIT
mkdir -p "$APP/deploy" "$APP/server/data" "$APP/backup" "$APP/client"
cp "$src"/{merge-settings.mjs,prepare-restore.mjs,settings.sh,restore.sh,update.sh} "$APP/deploy/"
. "$APP/deploy/settings.sh"
ENV_FILE="$APP/server/.env"
cd "$APP"

# Заглушки в дочерних сценариях. systemctl stop имитирует финальную запись старой базы.
id() { echo 0; }
chown() { :; }
git() { echo "$*" >>"$APP/git.log"; }
npm() { :; }
npx() { if [ "$1" = vite ]; then mkdir dist.next; fi; }
sleep() { :; }
curl() {
  [[ $* == *:4040/api/health ]] || return 1
  if [ -e "$APP/unhealthy" ]; then return 1; fi
  echo 'nuntius:ok'
}
systemctl() {
  echo "$1" >>"$APP/service.log"
  case "$1" in
    stop)
      if [ -e "$APP/stop-failed" ]; then return 1; fi
      if [ -e "$APP/pending" ]; then mv "$APP/pending" "$APP/server/data/db.json"; fi ;;
    show) echo inactive ;;
    start) if [ -e "$APP/start-failed" ]; then rm "$APP/start-failed"; return 1; fi ;;
  esac
}
export APP
export -f id chown git npm npx sleep systemctl curl
printf '\xef\xbb\xbf  JWT_SECRET = "keep-me" \r\nPORT=4040\r\nSMTP_HOST=mail.local\r\n# особая настройка\r\nMUSIC_PROXY=http://fake:a=b@localhost\r\nYANDEX_MUSIC_TOKEN=local\r\nRELEASES_TOKEN=local\r\nUPLOAD_DAILY_MB=42\r\nNUNTIUS_OWNER=alice' >"$ENV_FILE"
[ "$(env_get JWT_SECRET)" = keep-me ]
cp "$ENV_FILE" before
defaults=$'# установка\nJWT_SECRET=new\nPORT=3001\nSMTP_HOST=smtp.yandex.ru\nNUNTIUS_OWNER=bob\nNUNTIUS_DOMAIN=example.org'
write_settings <<<"$defaults"
cmp before "$ENV_FILE".backup.*
[ "$(env_get JWT_SECRET)" = keep-me ]
[ "$(env_get PORT)" = 4040 ]
[ "$(env_get NUNTIUS_OWNER)" = bob ]
[ "$(env_get SMTP_HOST)" = mail.local ]
[ "$(env_get MUSIC_PROXY)" = 'http://fake:a=b@localhost' ]
[ "$(env_get YANDEX_MUSIC_TOKEN)" = local ] && [ "$(env_get RELEASES_TOKEN)" = local ]
[ "$(env_get UPLOAD_DAILY_MB)" = 42 ]
grep -q '# особая' "$ENV_FILE"
cp "$ENV_FILE" after
write_settings <<<"$defaults"
cmp after "$ENV_FILE"

file=0123456789abcdef0123456789abcdef
echo '{"users":[],"guilds":[],"messages":[{"id":"old"}]}' >server/data/db.json
echo '{"users":[],"guilds":[],"messages":[{"id":"saved-at-stop"}]}' >pending
echo '{"users":[],"guilds":[],"messages":[{"id":"new"}],"uploads":[{"id":"0123456789abcdef0123456789abcdef","ext":"txt","size":2}]}' >db.json
restore() { bash deploy/restore.sh db.json backup; }
if restore 2>/dev/null; then exit 1; fi
[ ! -e service.log ] # нет вложения — служба даже не остановлена
printf 'ok' >"backup/$file.txt"
touch stop-failed
if restore 2>/dev/null; then exit 1; fi
grep -q '"old"' server/data/db.json
rm stop-failed
touch start-failed
if restore 2>/dev/null; then exit 1; fi
grep -q 'saved-at-stop' server/data/db.json
restore
cmp server/data/db.json db.json
cmp "backup/$file.txt" "server/data/uploads/$file.txt"
grep -q 'saved-at-stop' server/.restore-*/previous/db.json

# Запуск из deploy по относительному пути. При сбое статуса успех не печатаем.
cd deploy
echo 'exit 0' > music-tools.sh
bash ./update.sh > ../update.log
grep -q 'Готово' ../update.log
[ "$(wc -l < ../git.log)" -eq 1 ]
touch ../unhealthy
if bash ./update.sh >../update.log 2>&1; then exit 1; fi
if grep -q 'Готово' ../update.log; then exit 1; fi
echo '✓ Настройки, остановка, восстановление, откат, обновление и недоступность проверены'
