@echo off
setlocal DisableDelayedExpansion
set "GIDD_ENTRY_DIRECTORY=%~dp0"
set "GIDD_ENTRY_LOADER=import(require('node:url').pathToFileURL(process.env.GIDD_ENTRY_DIRECTORY+'scripts.js/entry.mjs').href).then(m=>m.start()).catch(()=>{console.error('GIDD: entry_unavailable. Check the skill installation.');process.exitCode=2})"
if exist "%USERPROFILE%\.agents\skills.tools\gidd\bun.link.cmd" goto :bun
if exist "%USERPROFILE%\.agents\skills.tools\gidd\node.link.cmd" goto :node
rem Only the missing-runtime message needs PowerShell to write Unicode paths.
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%GIDD_ENTRY_DIRECTORY%scripts.powershell\tool-runtime.ps1"
exit /b 2
:bun
rem Isolate GIDD itself. The tool command starts a separate Bun with the caller's arguments.
"%USERPROFILE%\.agents\skills.tools\gidd\bun.link.cmd" "--config=%GIDD_ENTRY_DIRECTORY%scripts.js\bun-runtime.toml" --no-env-file --no-install -e "%GIDD_ENTRY_LOADER%" -- %*
:node
"%USERPROFILE%\.agents\skills.tools\gidd\node.link.cmd" -e "%GIDD_ENTRY_LOADER%" -- %*
