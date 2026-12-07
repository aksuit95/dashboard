param([switch] $CheckOnly)

$ErrorActionPreference = 'Stop'
$branch = 'cursor/personal-dashboard-readme'
$workflow = 'https://api.github.com/repos/aksuit95/dashboard/actions/workflows/stock-changes-daily.yml'
$log = Join-Path (Split-Path -Parent $PSScriptRoot) 'tmp\stock-changes-scheduled.log'
$env:GIT_TERMINAL_PROMPT = '0'
$env:GCM_INTERACTIVE = 'Never'

try {
  $request = @('protocol=https', 'host=github.com', 'path=aksuit95/dashboard.git', '', '') -join "`n"
  $authLine = ($request | git credential fill) | Where-Object { $_ -like 'password=*' } | Select-Object -First 1
  if ($LASTEXITCODE -ne 0 -or !$authLine) { throw 'GitHub credentials unavailable.' }
  $headers = @{
    Authorization = 'Bearer ' + $authLine.Substring(9)
    Accept = 'application/vnd.github+json'
    'X-GitHub-Api-Version' = '2022-11-28'
  }
  $definition = Invoke-RestMethod -Uri $workflow -Headers $headers -TimeoutSec 20
  if ($definition.state -ne 'active') { throw 'Stock changes workflow is inactive.' }
  if ($CheckOnly) { Write-Output 'Stock changes workflow is active and readable.'; exit 0 }

  $recent = Invoke-RestMethod -Uri "$workflow/runs?per_page=8" -Headers $headers -TimeoutSec 20
  $cutoff = [DateTimeOffset]::UtcNow.AddMinutes(-15)
  $running = $recent.workflow_runs | Where-Object {
    $_.head_branch -eq $branch -and [DateTimeOffset]$_.created_at -ge $cutoff -and
      ($_.status -ne 'completed' -or $_.conclusion -eq 'success')
  } | Select-Object -First 1
  if ($running) {
    Add-Content -LiteralPath $log -Value "[$(Get-Date -Format o)] Existing workflow run $($running.id)."
    exit 0
  }
  $body = @{ ref = $branch } | ConvertTo-Json -Compress
  Invoke-RestMethod -Method Post -Uri "$workflow/dispatches" -Headers $headers -ContentType 'application/json' -Body $body -TimeoutSec 20 | Out-Null
  Add-Content -LiteralPath $log -Value "[$(Get-Date -Format o)] Dispatched stock changes workflow."
} catch {
  Add-Content -LiteralPath $log -Value "[$(Get-Date -Format o)] Stock changes dispatch failed: $($_.Exception.Message)"
  throw
}
