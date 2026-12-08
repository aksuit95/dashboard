$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$project = Split-Path -Parent $PSScriptRoot
$runner = Join-Path $project 'tmp\stock-changes-morning-runner'
$log = Join-Path $project 'tmp\stock-changes-morning.log'
$git = 'C:\Program Files\Git\cmd\git.exe'
$node = 'C:\Program Files\nodejs\node.exe'
$branch = 'cursor/personal-dashboard-readme'
$repository = 'https://github.com/aksuit95/dashboard.git'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'Never'
$env:NO_COLOR = '1'

function Write-MorningLog([string] $message) {
  "[$(Get-Date -Format o)] $message" | Out-File -LiteralPath $log -Append -Encoding utf8
}

function Invoke-RunnerGit([string[]] $arguments) {
  & $git -c "safe.directory=$runner" -C $runner @arguments
  if ($LASTEXITCODE -ne 0) { throw "Git $($arguments[0]) failed ($LASTEXITCODE)." }
}

function Invoke-Radar([string[]] $arguments) {
  & $node --use-system-ca "--env-file-if-exists=$project/.env" "--env-file-if-exists=$project/.env.local" `
    --import tsx jobs/stock-changes-export.ts @arguments
  if ($LASTEXITCODE -ne 0) { throw "Stock radar exporter failed ($LASTEXITCODE)." }
}

function Wait-ForDeployment([string] $sha) {
  $request = @('protocol=https', 'host=github.com', 'path=aksuit95/dashboard.git', '', '') -join "`n"
  $auth = ($request | & $git credential fill) | Where-Object { $_ -like 'password=*' } | Select-Object -First 1
  if ($LASTEXITCODE -ne 0 -or !$auth) { throw 'GitHub credentials unavailable.' }
  $headers = @{
    Authorization = 'Bearer ' + $auth.Substring(9)
    Accept = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
  }
  for ($attempt = 1; $attempt -le 15; $attempt++) {
    $status = Invoke-RestMethod -Uri "https://api.github.com/repos/aksuit95/dashboard/commits/$sha/status" -Headers $headers -TimeoutSec 12
    $vercel = $status.statuses | Where-Object { $_.context -eq 'Vercel' } | Select-Object -First 1
    if ($vercel.state -eq 'success') { return }
    if ($vercel.state -in @('failure', 'error')) { throw "Vercel deployment failed for $sha." }
    if ($attempt -lt 15) { Start-Sleep -Seconds 8 }
  }
  throw "Vercel deployment is still pending for $sha."
}

try {
  Write-MorningLog 'Starting independent premarket stock radar check.'
  if (!(Test-Path -LiteralPath $runner)) {
    & $git clone --depth 1 --single-branch --branch $branch -- $repository $runner
    if ($LASTEXITCODE -ne 0) { throw 'Could not create the isolated stock radar checkout.' }
  }
  $remote = Invoke-RunnerGit @('remote', 'get-url', 'origin')
  if ($remote -ne $repository) { throw 'The checkout points to an unexpected repository.' }

  Push-Location -LiteralPath $runner
  try {
    $paths = @('data/stock-changes/scores.json', 'data/stock-changes/history')
    for ($attempt = 1; $attempt -le 3; $attempt++) {
      # Preserve any partial output from an interrupted run inside this checkout.
      if (Invoke-RunnerGit (@('status', '--short', '--') + $paths)) {
        Invoke-RunnerGit (@('-c', 'user.name=Dashboard Collector', '-c', 'user.email=dashboard-collector@users.noreply.github.com',
          'stash', 'push', '--include-untracked', '-m', 'interrupted premarket stock radar', '--') + $paths) | Out-Null
      }
      Invoke-RunnerGit @('fetch', '--depth=1', 'origin', $branch) | Out-Null
      Invoke-RunnerGit @('switch', '--detach', 'FETCH_HEAD') | Out-Null

      Invoke-Radar @('--positioning-only') | ForEach-Object { Write-MorningLog $_ }
      $state = Invoke-Radar @('--check-before-open') | ConvertFrom-Json
      if (!$state.ready) {
        Write-MorningLog "Running full refresh for $($state.date). Pending: $($state.missing -join ', ')."
        Invoke-Radar @() | ForEach-Object { Write-MorningLog $_ }
        $state = Invoke-Radar @('--check-before-open') | ConvertFrom-Json
      }

      Invoke-RunnerGit (@('add', '--') + $paths) | Out-Null
      $changed = Invoke-RunnerGit @('diff', '--cached', '--name-only')
      if (!$changed) { break }
      Invoke-RunnerGit @('-c', 'user.name=Dashboard Collector', '-c', 'user.email=dashboard-collector@users.noreply.github.com',
        'commit', '--author=aksuit95 <338998390+aksuit95@users.noreply.github.com>', '-m', 'chore(data): publish premarket KRX radar backup') | Out-Null
      & $git -c "safe.directory=$runner" push origin "HEAD:$branch"
      if ($LASTEXITCODE -eq 0) { break }
      if ($attempt -eq 3) { throw 'The branch changed repeatedly while publishing the premarket radar.' }
      Start-Sleep -Seconds 5
    }
    Write-MorningLog ($state | ConvertTo-Json -Depth 5 -Compress)
    if (!$state.ready) { throw "Premarket data still missing for $($state.date): $($state.missing -join ', ')." }
    $sha = Invoke-RunnerGit @('rev-parse', 'HEAD')
    Wait-ForDeployment $sha
    Write-MorningLog "Premarket radar ready and deployed for $($state.date) at $sha."
  } finally { Pop-Location }
} catch {
  Write-MorningLog $_.Exception.Message
  throw
}
