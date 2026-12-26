#!/usr/bin/env bash
# Общие функции установки, обновления и восстановления. Никогда не выполняем .env как shell-код.

# Как в server/src/env.ts: первое значение, пробелы вокруг =, кавычки, BOM и CRLF.
env_get() {
  [ -f "$ENV_FILE" ] || return 0
  local line value
  while IFS= read -r line || [ -n "$line" ]; do
    line=${line#$'\xef\xbb\xbf'}
    if [[ $line =~ ^[[:space:]]*$1[[:space:]]*=(.*)$ ]]; then
      value=${BASH_REMATCH[1]}
      value=${value#"${value%%[![:space:]]*}"}
      value=${value%"${value##*[![:space:]]}"}
      if [[ $value == \"*\" || $value == \'*\' ]]; then value=${value:1:${#value}-2}; fi
      printf '%s' "$value"
      return 0
    fi
  done <"$ENV_FILE"
}

# Строки с настройками приходят из setup через stdin. Секреты не попадают в аргументы процесса.
write_settings() (
  set -euo pipefail
  umask 077
  local tmp backup
  tmp=$(mktemp "$ENV_FILE.tmp.XXXXXXXX")
  trap 'rm -f -- "$tmp"' EXIT
  node "$APP/deploy/merge-settings.mjs" "$ENV_FILE" >"$tmp"
  if [ -f "$ENV_FILE" ] && ! cmp -s "$ENV_FILE" "$tmp"; then
    backup=$(mktemp "$ENV_FILE.backup.XXXXXXXX")
    cp -- "$ENV_FILE" "$backup"
    echo "  Предыдущие настройки сохранены в $backup"
  fi
  chmod 600 "$tmp"
  chown nuntius:nuntius "$tmp"
  mv -f -- "$tmp" "$ENV_FILE"
)

# active сразу после старта ещё не означает, что приложение прочитало базу и отвечает.
check_service() {
  local port attempt
  port=$(env_get PORT)
  for attempt in {1..30}; do
    if systemctl is-active --quiet nuntius &&
       [ "$(curl --noproxy '*' -fs --max-time 2 "http://127.0.0.1:${port:-3001}/api/health")" = 'nuntius:ok' ]; then
      return 0
    fi
    sleep 1
  done
  echo '✖ Nuntius не отвечает. Проверь journalctl -u nuntius -n 50 --no-pager' >&2
  return 1
}
