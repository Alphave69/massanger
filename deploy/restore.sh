#!/usr/bin/env bash
# sudo bash deploy/restore.sh /var/backups/nuntius/db-ГГГГ-ММ-ДД.json /var/backups/nuntius/uploads-ГГГГ-ММ-ДД
set -euo pipefail
umask 077
APP="$(cd "$(dirname "$0")/.." && pwd)"
ENV_FILE="$APP/server/.env"
. "$APP/deploy/settings.sh"
DATA="$APP/server/data"
[ "$(id -u)" -eq 0 ] || { echo "Запусти через sudo" >&2; exit 1; }
[ "$#" -eq 2 ] || { echo "Укажи путь к JSON и папке вложений той же даты" >&2; exit 1; }
[ -d "$DATA" ] && [ ! -L "$DATA" ] || { echo "Не нашёл каталог данных" >&2; exit 1; }

# Замена каталогов на одном диске. Старое состояние остаётся рядом, вне доступа службы.
work=$(mktemp -d "$APP/server/.restore-XXXXXXXX")
mkdir "$work/next"
if ! node "$APP/deploy/prepare-restore.mjs" "$1" "$2" "$work/next"; then
  echo "Копия не прошла проверку. Служба не остановлена. Черновик в $work" >&2
  exit 1
fi
chown -R nuntius:nuntius "$work/next"

stop_service() {
  systemctl stop nuntius && [ "$(systemctl show -p ActiveState --value nuntius)" = inactive ]
}
echo "→ Останавливаю Nuntius. Прежние данные останутся в $work/previous"
stop_service || { echo 'Не удалось подтвердить остановку. Данные не заменены.' >&2; exit 1; }

# Последняя запись при остановке уже завершена. При сбое старта возвращаем предыдущую папку.
rollback() {
  echo "✖ Восстановление не завершено. Проверяю откат в $work" >&2
  if [ -d "$work/previous" ]; then
    stop_service || { echo "Служба не остановлена. Для ручного отката используй $work/previous" >&2; exit 1; }
    if [ -d "$DATA" ]; then mv -- "$DATA" "$work/failed"; fi
    mv -- "$work/previous" "$DATA"
  fi
  systemctl start nuntius
  check_service
}
trap rollback EXIT
mv -- "$DATA" "$work/previous"
mv -- "$work/next" "$DATA"
systemctl start nuntius
check_service
trap - EXIT
echo "✓ Nuntius отвечает. Проверь вход, старые сообщения и вложения. Копия для отката в $work/previous"
