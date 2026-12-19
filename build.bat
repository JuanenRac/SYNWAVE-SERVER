@echo off
REM SYNWAVE-SERVER - written by SYNWAVE-DOCS/tools/sync_ci_tools.py
cd /d "%~dp0"
call npm ci
if errorlevel 1 exit /b 1
call npm run typecheck
if errorlevel 1 exit /b 1
call npm run build
if errorlevel 1 exit /b 1
