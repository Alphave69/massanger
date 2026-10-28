@echo off
chcp 65001 >nul
rem Claude HUD: остановить фоновый сервер
cd /d "%~dp0"
node server.js --stop
timeout /t 3 >nul
