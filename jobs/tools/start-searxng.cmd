@echo off
rem Starts the local SearXNG used by Asterick for free web search (http://127.0.0.1:8888)
set SEARXNG_SETTINGS_PATH=%~dp0searxng-settings.yml
set PYTHONPATH=%~dp0searxng
"%~dp0searxng-venv\Scripts\python.exe" -m searx.webapp
