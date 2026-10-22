param([string]$Cycle = '03')
New-Item -ItemType Directory -Force shots/oni/work | Out-Null
$jobs = @(
  @{ Name = 'full'; Flags = @() },
  @{ Name = 'open'; Flags = @('--view=close,open') },
  @{ Name = 'closed'; Flags = @('--view=close,closed') },
  @{ Name = 't1.1'; Flags = @('--at=1.1') },
  @{ Name = 't2.0'; Flags = @('--at=2.0') }
)
foreach ($job in $jobs) {
  $flags = $job.Flags
  & node scripts/request-snapshot.js --scene=oni @flags "--out=shots/oni/work/c$Cycle-$($job.Name).jpg" | Tee-Object -FilePath "shots/oni/work/c$Cycle-$($job.Name).log"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
