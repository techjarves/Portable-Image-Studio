@echo off
rem Times every downloaded model. The result goes to data\speed-test\windows.
call "%~dp0..\windows.bat" --speed-test
rem windows.bat already waits when something went wrong.
if not errorlevel 1 pause
