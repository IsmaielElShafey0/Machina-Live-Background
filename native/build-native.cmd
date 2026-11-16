@echo off
rem Builds Machina's two helper programs with the C# compiler that ships with Windows (.NET Framework 4):
rem   bin\machina-loopback.exe    what the speakers play, for the audio reaction
rem   bin\machina-nowplaying.exe  the track the PC is playing, for the HUD
setlocal
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" set CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe
if not exist "%~dp0..\bin" mkdir "%~dp0..\bin"
"%CSC%" /nologo /unsafe /optimize+ /platform:anycpu /target:exe /out:"%~dp0..\bin\machina-loopback.exe" "%~dp0loopback.cs"
if errorlevel 1 exit /b 1
"%CSC%" /nologo /optimize+ /platform:anycpu /target:exe /out:"%~dp0..\bin\machina-nowplaying.exe" "%~dp0nowplaying.cs"
