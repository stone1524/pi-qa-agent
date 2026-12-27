@echo off
setlocal
if not "%~1"=="" (
  cd /d "%~1" || exit /b 2
)
set "QA_MODE="
if /i "%~2"=="--rpc" set "QA_MODE=--mode rpc"
call pi.cmd %QA_MODE% --no-session --no-extensions --no-builtin-tools --no-mcp --no-skills --no-prompt-templates --no-themes --no-context-files --no-approve -e "%~dp0extension.ts" --append-system-prompt "%~dp0agent.md"
exit /b %errorlevel%
