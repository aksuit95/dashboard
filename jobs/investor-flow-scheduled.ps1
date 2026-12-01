param([switch]$RecoverPreviousSession)

$ErrorActionPreference = 'Stop'
$projectRoot = 'C:\dashboard'
$runnerRoot = 'C:\dashboard\tmp\investor-flow-runner'
$git = 'C:\Program Files\Git\cmd\git.exe'
$node = 'C:\Program Files\nodejs\node.exe'
$snapshot = 'data/investor-flow/board.json'
$logPath = 'C:\dashboard\tmp\investor-flow-scheduled.log'
Start-Transcript -LiteralPath $logPath -Append | Out-Null
$taskMutex = [System.Threading.Mutex]::new($false, 'Local\DashboardInvestorFlowCollector')
$locked = $false
try {
  try { $locked = $taskMutex.WaitOne(0) }
  catch [System.Threading.AbandonedMutexException] { $locked = $true }
  if (-not $locked) { Write-Output 'Another collector is running.'; exit 0 }
  foreach ($line in [System.IO.File]::ReadLines((Join-Path $projectRoot '.env'))) {
    if ($line -match '^\s*(KRX_ID|KRX_PW|TOSS_CLIENT_ID|TOSS_CLIENT_SECRET|toss_API_KEY|toss_API_SECRET)\s*=(.*)$') {
      [System.Environment]::SetEnvironmentVariable($Matches[1], $Matches[2].Trim(), 'Process')
    }
  }
  if (-not (Test-Path -LiteralPath (Join-Path $runnerRoot '.git'))) { throw 'Isolated collector checkout not installed.' }
  Push-Location -LiteralPath $runnerRoot
  try {
    $pending = & $git status --porcelain -- $snapshot
    if ($LASTEXITCODE -ne 0) { throw 'Cannot inspect pending snapshot.' }
    if ($pending) {
      # The collector database keeps the results for export after Git is synchronized.
      & $git -c user.name='Dashboard Collector' -c user.email='dashboard-collector@users.noreply.github.com' stash push --message 'Preserve interrupted investor flow export' -- $snapshot
      if ($LASTEXITCODE -ne 0) { throw 'Cannot preserve pending snapshot.' }
    }
    & $git pull --rebase origin cursor/personal-dashboard-readme
    if ($LASTEXITCODE -ne 0) { throw 'Cannot update collector checkout.' }

    $collectArgs = @('--retry-failed')
    if ($RecoverPreviousSession) { $collectArgs += '--recover-previous-session' }
    & $node --import tsx jobs/investor-flow-export.ts @collectArgs
    $collectExit = $LASTEXITCODE
    if (Test-Path -LiteralPath $snapshot) {
      & $git add -- $snapshot
      if ($LASTEXITCODE -ne 0) { throw 'Cannot stage snapshot.' }
      & $git diff --cached --quiet
      if ($LASTEXITCODE -eq 1) {
        & $git -c user.name='Dashboard Collector' -c user.email='dashboard-collector@users.noreply.github.com' commit -m 'chore(data): publish investor flow snapshots'
        if ($LASTEXITCODE -ne 0) { throw 'Cannot commit snapshot.' }
      } elseif ($LASTEXITCODE -ne 0) { throw 'Cannot inspect snapshot changes.' }
    }
    & $git pull --rebase origin cursor/personal-dashboard-readme
    if ($LASTEXITCODE -ne 0) { throw 'Cannot reconcile remote changes.' }
    & $git push origin HEAD:cursor/personal-dashboard-readme
    if ($LASTEXITCODE -ne 0) { throw 'Cannot publish snapshot.' }
    if ($collectExit -ne 0) { throw 'Collection incomplete; next scheduled attempt will retry failed tabs.' }
  } finally { Pop-Location }
} catch {
  Write-Error $_
  exit 1
} finally {
  if ($locked) { $taskMutex.ReleaseMutex() }
  $taskMutex.Dispose()
  Stop-Transcript | Out-Null
}
