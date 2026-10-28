@echo off
chcp 65001 >nul
rem Claude HUD: запускает сервер в фоне (если ещё не запущен) и открывает страницу в браузере
cd /d "%~dp0"
node server.js --background
if errorlevel 1 (
  echo.
  echo Не получилось. Установлен ли Node.js? Проверь в PowerShell: node -v
  pause
  exit /b 1
)
start "" http://localhost:4317
