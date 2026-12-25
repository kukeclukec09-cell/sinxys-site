@echo off
title sinxy worker
cd /d "%~dp0"
:again
node sinxy-worker.mjs
echo.
echo The worker stopped. Press any key to start it again, or close this window.
pause >nul
goto again
