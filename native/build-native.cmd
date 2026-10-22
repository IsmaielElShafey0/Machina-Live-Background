@echo off
rem Builds bin\machina-loopback.exe with the C# compiler that ships with Windows (.NET Framework 4).
setlocal
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe
if not exist "%CSC%" set CSC=%WINDIR%\Microsoft.NET\Framework\v4.0.30319\csc.exe
if not exist "%~dp0..\bin" mkdir "%~dp0..\bin"
"%CSC%" /nologo /unsafe /optimize+ /platform:anycpu /target:exe /out:"%~dp0..\bin\machina-loopback.exe" "%~dp0loopback.cs"
