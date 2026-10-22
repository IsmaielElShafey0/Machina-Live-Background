param([string]$Cycle='02')
New-Item -ItemType Directory -Force shots/dragon/work | Out-Null
$variants = @(@('full',''),@('open','--view=close,open'),@('closed','--view=close,closed'),@('t1.2','--at=1.2'),@('t2.6','--at=2.6'))
foreach ($v in $variants) {
  $shotArgs = @('scripts/request-snapshot.js','--scene=dragon',"--out=shots/dragon/work/c$Cycle-$($v[0]).jpg")
  if ($v[1]) { $shotArgs += $v[1] }
  $shotLog = & node @shotArgs
  $shotLog | Set-Content "shots/dragon/work/c$Cycle-$($v[0]).log"
  $shotLog | Select-String 'snapshot-stats|renderer error|renderer rejection|FAILED:'
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
