@echo off
chcp 65001 >nul
setlocal
set "U9_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%U9_NODE%" (
  echo 未找到本机 Node 运行环境，请在聊天中告知。
  pause
  exit /b 1
)
"%U9_NODE%" --single-threaded --max-old-space-size=256 "%~dp0scripts\check-u9-connection.js"
set "U9_CHECK_EXIT=%ERRORLEVEL%"
echo.
pause
exit /b %U9_CHECK_EXIT%
