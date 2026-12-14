@echo off
bun "%~dp0luxor-resume.ts" %*
exit /b %errorlevel%
