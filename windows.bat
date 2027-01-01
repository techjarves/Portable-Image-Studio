@echo off
setlocal EnableExtensions DisableDelayedExpansion
title Portable Image Studio

pushd "%~dp0" 2>nul
if errorlevel 1 (
    echo.
    echo  Windows cannot open this folder. Copy it to a local or USB drive and try again.
    goto :failed
)
if not exist "setup\setup.ps1" goto :incomplete
if not exist "setup\versions.json" goto :incomplete
if not exist "app\server\main.mjs" goto :incomplete

rem Use the 64-bit Windows PowerShell even when started from a 32-bit program.
set "PS=%SystemRoot%\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS%" set "PS=%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe"
if not exist "%PS%" (
    echo.
    echo  Windows PowerShell was not found. Windows 10 or 11 is needed.
    goto :failed
)
rem A PowerShell 7 window passes on module paths that break Windows PowerShell.
set "PSModulePath="

rem Fast path: exit code 0 means setup is current and the graphics card has not changed.
if not exist "runtime\windows\setup.json" goto :setup
"%PS%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "setup\setup.ps1" -Check
if not errorlevel 1 if errorlevel 0 goto :launch

:setup
rem Progress is shown in the browser, except before a speed test.
set "PAGE=-Page"
if "%~1"=="--speed-test" set "PAGE="
"%PS%" -NoLogo -NoProfile -ExecutionPolicy Bypass -File "setup\setup.ps1" %PAGE%
if errorlevel 1 goto :setup_failed
if not errorlevel 0 goto :setup_failed

:launch
if not exist "runtime\windows\node\node.exe" goto :setup_failed
set "PIS_OS=windows"
"runtime\windows\node\node.exe" "app\server\main.mjs" %*
set "CODE=%ERRORLEVEL%"
rem -1073741510 is Ctrl+C, a normal way to stop.
if "%CODE%"=="0" goto :done
if "%CODE%"=="-1073741510" goto :done
echo.
echo  Portable Image Studio stopped with error %CODE%.
goto :failed

:incomplete
echo.
echo  Some files are missing. Extract the whole ZIP to a folder, then run windows.bat from there.
goto :failed

:setup_failed
echo.
echo  Setup did not finish. Read the message above, then run windows.bat again.

:failed
echo.
pause
exit /b 1

:done
popd
exit /b 0
