@echo off
chcp 65001 >nul
cd /d "%~dp0"
start "" http://localhost:8123/
python -m http.server 8123 --directory site
