@echo off
chcp 65001 >nul
rem Claude HUD: запускать сервер при входе в Windows (в фоне, без окна) и запустить прямо сейчас
cd /d "%~dp0"
node autostart.js on
echo.
pause
