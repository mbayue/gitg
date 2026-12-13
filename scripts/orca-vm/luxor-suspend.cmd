@echo off
bun "%~dp0luxor-suspend.ts" %*
exit /b %errorlevel%
