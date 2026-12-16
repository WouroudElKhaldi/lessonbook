@echo off
title My book
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node from nodejs.org first, then open this again.
  pause
  exit /b
)
node book/server.mjs --open
if errorlevel 1 pause
