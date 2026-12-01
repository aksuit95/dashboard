$ErrorActionPreference = 'Stop'
$root = 'C:\dashboard\tmp'
$runner = Join-Path $root 'market-liquidity-kofia-runner'
$taskName = 'Dashboard FreeSIS Market Liquidity'
$description = 'Collects published FreeSIS market liquidity and fund data from Windows.'
$repository = 'https://github.com/aksuit95/dashboard.git'
$branch = 'cursor/personal-dashboard-readme'

if ((Get-TimeZone).Id -ne 'Korea Standard Time') { throw 'Korea Standard Time is required for this schedule.' }
$existing = Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
if ($existing -and $existing.Description -ne $description) { throw "A different task is already named '$taskName'." }

$git = (Get-Command git.exe -CommandType Application | Select-Object -First 1).Source
$node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
$npm = (Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source
$powershell = (Get-Command powershell.exe -CommandType Application | Select-Object -First 1).Source
if (!(Test-Path -LiteralPath $runner)) {
  & $git clone --depth 1 --single-branch --branch $branch $repository $runner
  if ($LASTEXITCODE -ne 0) { throw 'Cannot clone the FreeSIS collector.' }
}
$remote = & $git -C $runner remote get-url origin
if ($LASTEXITCODE -ne 0 -or $remote -ne $repository) { throw 'Unexpected FreeSIS collector checkout.' }
$wrapper = Join-Path $runner 'jobs\market-liquidity-kofia-scheduled.ps1'
if (!(Test-Path -LiteralPath $wrapper -PathType Leaf)) { throw 'Deploy the collector code before installing the task.' }

$arguments = "-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$wrapper`" -NodePath `"$node`" -NpmPath `"$npm`" -GitPath `"$git`""
$action = New-ScheduledTaskAction -Execute $powershell -Argument $arguments -WorkingDirectory $runner
$weekdays = @('Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday')
$triggers = @('18:30', '19:30', '20:30') | ForEach-Object {
  New-ScheduledTaskTrigger -Weekly -DaysOfWeek $weekdays -At ([DateTime]::Today.Add([TimeSpan]::Parse($_)))
}
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 15)
Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Description $description -Action $action -Trigger $triggers -Principal $principal -Settings $settings -Force |
  Select-Object TaskName, State
