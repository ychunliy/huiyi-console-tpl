@echo off
chcp 65001 >nul
setlocal
set "LX_NODE=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe"
if not exist "%LX_NODE%" set "LX_NODE=node.exe"
echo 正在检查领星授权，最多等待 36 秒，不会修改订单。
"%LX_NODE%" "%~dp0scripts\check-lingxing.cjs"
set "LX_CHECK_EXIT=%ERRORLEVEL%"
echo.
pause
exit /b %LX_CHECK_EXIT%
