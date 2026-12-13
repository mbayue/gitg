@echo off
bun "%~dp0luxor-destroy.ts" %*
exit /b %errorlevel%
