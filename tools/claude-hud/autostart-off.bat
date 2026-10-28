@echo off
chcp 65001 >nul
rem Claude HUD: убрать из автозагрузки и остановить сервер
cd /d "%~dp0"
node autostart.js off
echo.
pause
