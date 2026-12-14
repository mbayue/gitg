@echo off
bun "%~dp0luxor-create.ts" %*
exit /b %errorlevel%
