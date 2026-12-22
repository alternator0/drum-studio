@echo off
setlocal
cd /d "%~dp0"

set "PORT=%DRUM_STUDIO_PORT%"
if "%PORT%"=="" set "PORT=8770"

if exist ".venv\Scripts\python.exe" (
    set "PY=.venv\Scripts\python.exe"
) else (
    where uv >nul 2>nul
    if %errorlevel%==0 (
        echo Tworzenie srodowiska Python przez uv...
        uv sync
        set "PY=.venv\Scripts\python.exe"
    ) else (
        set "PY=python"
    )
)

start "" "http://127.0.0.1:%PORT%"
"%PY%" -m backend.server %* --port "%PORT%"
