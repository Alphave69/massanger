#!/usr/bin/env bash
# Музыка в голосе: ffmpeg (перекодирует звук) и yt-dlp (достаёт звук с YouTube и других сайтов).
# Зовут deploy/setup.sh и deploy/update.sh. Что-то не поставилось — не ошибка: Nuntius работает и без музыки.
set -uo pipefail
[ "$(id -u)" -eq 0 ] || { echo "Запусти через sudo: sudo bash deploy/music-tools.sh"; exit 1; }
export DEBIAN_FRONTEND=noninteractive

if ! command -v ffmpeg >/dev/null; then
  echo "  ffmpeg не установлен — ставлю (≈ 400 МБ на диске)…"
  (apt-get update -y && apt-get install -y --no-install-recommends ffmpeg) >/dev/null || echo "  ⚠ ffmpeg не поставился — музыка в голосе работать не будет"
fi

# yt-dlp — каждый раз свежий: YouTube часто меняется, и старые версии перестают его открывать
if curl -fsSL --max-time 120 -o /usr/local/bin/yt-dlp.new https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp; then
  chmod 755 /usr/local/bin/yt-dlp.new && mv /usr/local/bin/yt-dlp.new /usr/local/bin/yt-dlp
else
  rm -f /usr/local/bin/yt-dlp.new
  echo "  ⚠ yt-dlp не скачался — ссылки на YouTube и поиск по названию могут не работать (прямые ссылки и файлы — будут)"
fi
command -v python3 >/dev/null || echo "  ⚠ нет python3 — yt-dlp без него не запустится: sudo apt-get install -y python3"

echo "  ffmpeg: $(command -v ffmpeg >/dev/null && ffmpeg -version | head -1 | cut -d' ' -f3 || echo нет) · yt-dlp: $(yt-dlp --version 2>/dev/null || echo нет)"
