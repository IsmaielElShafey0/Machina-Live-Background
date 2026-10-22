# Creates "Machina.lnk" and "Stop Machina.lnk" next to the project, launching Electron without a console.
$root = Split-Path -Parent $PSScriptRoot
$electron = Join-Path $root 'node_modules\electron\dist\electron.exe'
$icon = Join-Path $root 'assets\icon.ico'
$shell = New-Object -ComObject WScript.Shell

$start = $shell.CreateShortcut((Join-Path $root 'Machina.lnk'))
$start.TargetPath = $electron
$start.Arguments = "`"$root`""
$start.WorkingDirectory = $root
$start.IconLocation = $icon
$start.Description = 'Machina live wallpaper'
$start.Save()

$stop = $shell.CreateShortcut((Join-Path $root 'Stop Machina.lnk'))
$stop.TargetPath = $electron
$stop.Arguments = "`"$root`" --quit"
$stop.WorkingDirectory = $root
$stop.IconLocation = $icon
$stop.Description = 'Stop the Machina live wallpaper'
$stop.Save()

Write-Output "Shortcuts created in $root"
