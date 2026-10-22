; Extra steps for the Machina setup (electron-builder NSIS, see "build" in package.json).

!macro customInstall
  ; A second Start Menu entry that opens the settings window.
  CreateShortCut "$SMPROGRAMS\Machina Settings.lnk" "$INSTDIR\Machina.exe" "--settings" "$INSTDIR\Machina.exe" 0
!macroend

!macro customUnInstall
  Delete "$SMPROGRAMS\Machina Settings.lnk"
  ; Stop the wallpaper from starting with Windows ("Start with Windows" in the app).
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "com.machina.wallpaper"
  DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run" "com.machina.wallpaper"
!macroend
