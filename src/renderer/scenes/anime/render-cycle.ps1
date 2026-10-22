param([ValidatePattern('^c\d\d$')][string]$Cycle = 'c02')
# The existing snapshot service performs every render. Save raw logs with each image.
$AnimeChecks = @(
  @{ Name = 'full'; Flags = @('--at=1.5') },
  @{ Name = 'open'; Flags = @('--view=close,open') },
  @{ Name = 'closed'; Flags = @('--view=close,closed') },
  @{ Name = 'ee'; Flags = @('--at=3.75') },
  @{ Name = 'oo'; Flags = @('--at=5.00') }
)
foreach ($AnimeCheck in $AnimeChecks) {
  $AnimeDest = "shots/anime/work/$Cycle-$($AnimeCheck.Name)"
  $AnimeArgs = @('scripts/request-snapshot.js', '--scene=anime') + $AnimeCheck.Flags + @("--out=$AnimeDest.jpg")
  $AnimeLog = & node @AnimeArgs 2>&1
  $AnimeLog | Set-Content -LiteralPath "$AnimeDest.log"
  $AnimeLog | Select-String 'snapshot-stats|renderer error|renderer rejection|^FAILED|scene.*failed to load'
  if ($LASTEXITCODE -ne 0) { throw "Snapshot failed: $AnimeDest" }
}
