# Samples CPU (as % of the whole machine) and memory for a process and its
# child processes, once a second.
#   powershell -File scripts\measure.ps1 -ProcessId 1234 -Seconds 60
#   powershell -File scripts\measure.ps1 -Name obs-browser-page -Seconds 60
param(
  [int]$ProcessId = 0,
  [string]$Name = "",
  [int]$Seconds = 60
)

$cores = [Environment]::ProcessorCount

function Get-Targets {
  if ($Name) { return @(Get-Process -Name $Name -ErrorAction SilentlyContinue) }
  $ids = @($ProcessId)
  $kids = Get-CimInstance Win32_Process -Filter "ParentProcessId = $ProcessId" -ErrorAction SilentlyContinue
  foreach ($k in $kids) { $ids += [int]$k.ProcessId }
  return @($ids | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue })
}

$first = Get-Targets
if (-not $first) { Write-Output "no matching process"; exit 1 }
$cpu0 = ($first | ForEach-Object { $_.TotalProcessorTime.TotalMilliseconds } | Measure-Object -Sum).Sum
$t0 = Get-Date
$peakWs = 0; $wsSum = 0; $peakPriv = 0; $n = 0; $maxProcs = 0
for ($i = 0; $i -lt $Seconds; $i++) {
  Start-Sleep -Seconds 1
  $p = Get-Targets
  if (-not $p) { break }
  $ws = ($p | Measure-Object -Property WorkingSet64 -Sum).Sum
  $priv = ($p | Measure-Object -Property PrivateMemorySize64 -Sum).Sum
  $peakWs = [Math]::Max($peakWs, $ws); $peakPriv = [Math]::Max($peakPriv, $priv)
  $wsSum += $ws; $n++
  $maxProcs = [Math]::Max($maxProcs, @($p).Count)
}
$last = Get-Targets
$cpu1 = ($last | ForEach-Object { $_.TotalProcessorTime.TotalMilliseconds } | Measure-Object -Sum).Sum
$wall = ((Get-Date) - $t0).TotalMilliseconds
$pct = ($cpu1 - $cpu0) / $wall / $cores * 100
$prio = ($last | Select-Object -First 1).PriorityClass
"processes: {0} (max seen)  priority of the first: {1}" -f $maxProcs, $prio
foreach ($q in $last) { "  {0} (pid {1}): working set {2:N1} MB, CPU time {3:N0} ms total" -f $q.ProcessName, $q.Id, ($q.WorkingSet64 / 1MB), $q.TotalProcessorTime.TotalMilliseconds }
"CPU: {0:N3} % of all {1} logical CPUs over {2:N0} s ({3:N0} ms CPU time)" -f $pct, $cores, ($wall / 1000), ($cpu1 - $cpu0)
"memory: working set avg {0:N1} MB, peak {1:N1} MB; private peak {2:N1} MB" -f ($wsSum / [Math]::Max($n, 1) / 1MB), ($peakWs / 1MB), ($peakPriv / 1MB)
