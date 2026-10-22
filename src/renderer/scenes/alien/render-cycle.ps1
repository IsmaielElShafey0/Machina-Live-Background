param([string]$Cycle = '01', [switch]$SkipFull)
# Uses the existing snapshot service. Never launches Electron.
$alienOutput = 'shots/alien/work'
New-Item -ItemType Directory -Force -Path $alienOutput | Out-Null
$alienShots = @(
    @{Name='full'; Args=@()},
    @{Name='mouth-open'; Args=@('--view=close,open')},
    @{Name='mouth-closed'; Args=@('--view=close,closed')},
    @{Name='t1.4'; Args=@('--at=1.4')},
    @{Name='t2.7'; Args=@('--at=2.7')},
    @{Name='t4.6'; Args=@('--at=4.6')}
)
foreach ($alienShot in $alienShots) {
    if ($SkipFull -and $alienShot.Name -eq 'full') { continue }
    $alienPng = Join-Path $alienOutput ('c' + $Cycle + '-' + $alienShot.Name + '.jpg')
    $alienArgs = @('scripts/request-snapshot.js', '--scene=alien') + $alienShot.Args + @('--out=' + $alienPng)
    $alienLog = & node @alienArgs 2>&1
    $alienLog | Set-Content -LiteralPath (Join-Path $alienOutput ('c' + $Cycle + '-' + $alienShot.Name + '.log'))
    $alienLog | Select-String -Pattern 'snapshot-stats|renderer:error|rejection|FAILED:|started:'
    if ($LASTEXITCODE -ne 0) { throw ('Snapshot failed: ' + $alienShot.Name) }
}
