@echo off
REM SYNWAVE-SERVER - written by SYNWAVE-DOCS/tools/sync_ci_tools.py
cd /d "%~dp0"
call npm start
if errorlevel 1 exit /b 1
