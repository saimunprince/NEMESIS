# Windows: start the development build once in the TEST profile and measure, on the processes this
# script started (the Electron main process and everything below it):
#   - time to the first window and to "[Main] First paint" (the home is up),
#   - CPU and memory per process over a 10 s sample taken 60 s after the start,
#   - the quit (the smoke harness quits by itself after AXE_SMOKE_MS), and
#   - any child still alive 3 s after the main process ended (an orphan).
# It never touches the real profile, never runs the packaged app and stops only the process it started.
# Other programs on the PC share the CPU: the whole-PC load is printed next to the numbers.
#
#   powershell -ExecutionPolicy Bypass -File tools/perf/win-startup-idle.ps1 [-Out <dir>] [-SmokeMs 100000]
param(
  [int]$SmokeMs = 100000,
  [int]$IdleAt = 60,
  [int]$SampleSec = 10,
  [string]$Out = (Join-Path $env:TEMP 'jarvis-perf')
)
$ErrorActionPreference = 'Continue'
$root = Resolve-Path (Join-Path $PSScriptRoot '..\..')
New-Item -ItemType Directory -Force $Out | Out-Null
$env:AXE_SMOKE = '1'; $env:AXE_PROFILE = 'jarvis-smoke'; $env:AXE_SMOKE_SKIP_ONBOARDING = '1'; $env:AXE_SMOKE_SKIP_SIGNIN = '1'; $env:AXE_SMOKE_MS = "$SmokeMs"
Remove-Item Env:AXE_SMOKE_STEPS -ErrorAction SilentlyContinue
$exe = Join-Path $root 'node_modules\electron\dist\electron.exe'
$result = Join-Path $Out 'result.txt'
$sw = [Diagnostics.Stopwatch]::StartNew()
$p = Start-Process -FilePath $exe -ArgumentList '.' -WorkingDirectory $root -PassThru -RedirectStandardOutput "$Out\stdout.log" -RedirectStandardError "$Out\stderr.log"
$mainPid = $p.Id
"main pid $mainPid" | Out-File $result

function Get-Tree([int]$rootPid) {
  $all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine
  $set = @{ $rootPid = $true }; $changed = $true
  while ($changed) { $changed = $false; foreach ($x in $all) { if (-not $set.ContainsKey([int]$x.ProcessId) -and $set.ContainsKey([int]$x.ParentProcessId)) { $set[[int]$x.ProcessId] = $true; $changed = $true } } }
  $all | Where-Object { $set.ContainsKey([int]$_.ProcessId) }
}
function Get-Kind($c) {
  if (-not $c) { return '?' }
  if ($c -match '--type=renderer') { return 'renderer' }
  if ($c -match '--type=gpu-process') { return 'gpu' }
  if ($c -match '--utility-sub-type=([\w.]+)') { return "utility:$($Matches[1])" }
  if ($c -match '--type=(\w+)') { return $Matches[1] }
  if ($c -match 'python') { return 'python' }
  return 'main/other'
}

$tWin = $null; $tReady = $null
while (-not $p.HasExited -and $sw.Elapsed.TotalSeconds -lt 60) {
  if (-not $tWin) { foreach ($x in (Get-Tree $mainPid)) { $gp = Get-Process -Id $x.ProcessId -ErrorAction SilentlyContinue; if ($gp -and $gp.MainWindowHandle -ne 0) { $tWin = $sw.ElapsedMilliseconds; break } } }
  if (-not $tReady -and (Test-Path "$Out\stdout.log")) { if (Select-String -Path "$Out\stdout.log" -Pattern 'First paint' -Quiet) { $tReady = $sw.ElapsedMilliseconds } }
  if ($tWin -and $tReady) { break }
  Start-Sleep -Milliseconds 100
}
"to window ms: $tWin" | Out-File -Append $result
"to ready (First paint) ms: $tReady" | Out-File -Append $result

while ($sw.Elapsed.TotalSeconds -lt $IdleAt) { Start-Sleep -Milliseconds 500 }
$cpu1 = @{}; foreach ($x in (Get-Tree $mainPid)) { $gp = Get-Process -Id $x.ProcessId -ErrorAction SilentlyContinue; if ($gp) { $cpu1[[int]$x.ProcessId] = $gp.TotalProcessorTime.TotalMilliseconds } }
$load1 = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
Start-Sleep -Seconds $SampleSec
$tree = Get-Tree $mainPid
$load2 = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average
$rows = foreach ($x in $tree) {
  $gp = Get-Process -Id $x.ProcessId -ErrorAction SilentlyContinue
  if (-not $gp) { continue }
  $d = if ($cpu1.ContainsKey([int]$x.ProcessId)) { $gp.TotalProcessorTime.TotalMilliseconds - $cpu1[[int]$x.ProcessId] } else { 0 }
  [pscustomobject]@{ pid = $x.ProcessId; kind = (Get-Kind $x.CommandLine); name = $x.Name; cpuPctOneThread = [math]::Round($d / ($SampleSec * 10), 1); wsMB = [math]::Round($gp.WorkingSet64 / 1MB); privMB = [math]::Round($gp.PrivateMemorySize64 / 1MB); handles = $gp.HandleCount }
}
$rows | Format-Table -AutoSize | Out-String | Out-File -Append $result
"whole-PC load % before/after the sample: $load1 / $load2 ($([Environment]::ProcessorCount) logical processors)" | Out-File -Append $result
$allPids = @($tree | ForEach-Object { [int]$_.ProcessId })

$p.WaitForExit($SmokeMs + 120000) | Out-Null
if (-not $p.HasExited) { "still running: stopping $mainPid" | Out-File -Append $result; Stop-Process -Id $mainPid -Force }
"main exited at (UTC): $([DateTime]::UtcNow.ToString('o')); compare with '[Shutdown] Started' in %APPDATA%\jarvis-smoke\logs\axe-main.log" | Out-File -Append $result
Start-Sleep -Seconds 3
$left = @($allPids | Where-Object { $_ -ne $mainPid -and (Get-CimInstance Win32_Process -Filter "ProcessId=$_" | Where-Object { $_.CommandLine }) })
"children alive 3 s after the main process ended: $($left.Count) $($left -join ',')" | Out-File -Append $result
Get-Content $result
