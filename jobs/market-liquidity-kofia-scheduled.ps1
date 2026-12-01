param(
  [Parameter(Mandatory)][string]$NodePath,
  [Parameter(Mandatory)][string]$NpmPath,
  [Parameter(Mandatory)][string]$GitPath
)

$ErrorActionPreference = 'Stop'
$runner = Split-Path -Parent $PSScriptRoot
$snapshot = 'data/market-liquidity/kofia.json'
$branch = 'cursor/personal-dashboard-readme'
$author = 'aksuit95 <338998390+aksuit95@users.noreply.github.com>'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'Never'

function Invoke-CollectorGit {
  & $GitPath @args
  if ($LASTEXITCODE -ne 0) { throw "Git $($args[0]) failed." }
}

Start-Transcript -LiteralPath 'C:\dashboard\tmp\market-liquidity-kofia-scheduled.log' -Append | Out-Null
Push-Location -LiteralPath $runner
try {
  $pending = Invoke-CollectorGit status --porcelain -- $snapshot
  if ($pending) {
    Invoke-CollectorGit -c 'user.name=Dashboard Collector' -c 'user.email=dashboard-collector@users.noreply.github.com' stash push --include-untracked -m 'Preserve interrupted FreeSIS export' -- $snapshot
  }
  if (Invoke-CollectorGit status --porcelain) { throw 'Collector checkout has other working changes.' }
  Invoke-CollectorGit fetch origin $branch
  Invoke-CollectorGit checkout --detach "origin/$branch"

  $lockHash = (Get-FileHash -LiteralPath 'package-lock.json' -Algorithm SHA256).Hash
  $stamp = 'node_modules/.dashboard-kofia-lock'
  if (!(Test-Path -LiteralPath $stamp) -or (Get-Content -LiteralPath $stamp -Raw).Trim() -ne $lockHash) {
    & $NpmPath ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw 'Cannot install collector dependencies.' }
    Set-Content -LiteralPath $stamp -Value $lockHash -Encoding Ascii
  }

  & $NodePath --import tsx jobs/market-liquidity-export.ts --kofia-only --retry-kofia
  $collectExit = $LASTEXITCODE
  if (!(Test-Path -LiteralPath $snapshot -PathType Leaf)) { throw 'No FreeSIS publication was produced.' }
  Invoke-CollectorGit add -- $snapshot
  & $GitPath diff --cached --quiet
  if ($LASTEXITCODE -eq 1) {
    Invoke-CollectorGit -c 'user.name=Dashboard Collector' -c 'user.email=dashboard-collector@users.noreply.github.com' commit "--author=$author" -m 'chore(data): publish FreeSIS statistics from Windows'
    for ($attempt = 1; $attempt -le 3; $attempt++) {
      Invoke-CollectorGit fetch origin $branch
      & $GitPath -c 'user.name=Dashboard Collector' -c 'user.email=dashboard-collector@users.noreply.github.com' rebase "origin/$branch"
      if ($LASTEXITCODE -ne 0) {
        Invoke-CollectorGit rebase --abort
        throw 'Remote FreeSIS snapshot changed concurrently; the next run will collect on the new version.'
      }
      & $GitPath push origin "HEAD:$branch"
      if ($LASTEXITCODE -eq 0) { break }
      if ($attempt -eq 3) { throw 'Cannot publish the FreeSIS snapshot.' }
      Start-Sleep -Seconds 5
    }
  } elseif ($LASTEXITCODE -ne 0) {
    throw 'Cannot inspect snapshot changes.'
  }
  if ($collectExit -ne 0) { throw 'Some FreeSIS series are pending; the next run will retry them.' }
} finally {
  Pop-Location
  Stop-Transcript | Out-Null
}
