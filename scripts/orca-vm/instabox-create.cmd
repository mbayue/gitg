@echo off
where pwsh >nul 2>nul
if %errorlevel%==0 (
  pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0instabox-create.ps1" %*
) else (
  powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0instabox-create.ps1" %*
)
exit /b %errorlevel%
