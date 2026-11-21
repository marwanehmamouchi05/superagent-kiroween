<#
.SYNOPSIS
Registers an opt-in sign-in task that resumes the demo resident with `node src/cli.js resume`.

.DESCRIPTION
Fixture-only demo helper. Registers one scheduled task, \SuperAgent-Resume-Resident,
that runs once per sign-in of the current user with an Interactive principal at Limited
run level. No wake, no retries, no elevation.

Preflight checks (file existence only; no file contents are read):
  - -StateDir and -Folder are existing directories.
  - -StateDir is outside the repository; -Folder is inside <repo>\fixtures.
  - The state directory holds a passport, residence grant, and checkpoint.
  - The state directory has no departure.json fence.

Signature and identity checks stay in `resume`, which re-verifies the passport, grants,
and checkpoint on every run.

Use -WhatIf to preview the options. An existing task with the same name is preserved.

.PARAMETER StateDir
Existing Station state directory, outside the repository.

.PARAMETER Folder
Existing approved fixture folder under <repo>\fixtures.

.EXAMPLE
.\scripts\Register-Residence.ps1 -StateDir "$env:TEMP\superagent-station-a" `
    -Folder .\fixtures\project-notes -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [Parameter(Mandatory = $true)]
    [string]$StateDir,

    [Parameter(Mandatory = $true)]
    [string]$Folder
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$TaskName = 'SuperAgent-Resume-Resident'
$TaskPath = '\'

if ([Environment]::OSVersion.Platform -ne [PlatformID]::Win32NT) {
    throw 'This script supports Windows only.'
}
function Get-ExistingDirectory {
    param([string]$Path, [string]$Label)
    if (-not (Test-Path -LiteralPath $Path -PathType Container)) {
        throw "$Label must be an existing directory: $Path"
    }
    $full = (Resolve-Path -LiteralPath $Path).ProviderPath
    # A trailing separator could escape the final quote in a native argument.
    $root = [System.IO.Path]::GetPathRoot($full)
    if ($full.Length -le $root.Length) { throw "$Label must be a specific directory." }
    $full = $full.TrimEnd('\', '/')
    if ($full.Contains('"')) { throw "$Label contains a quote character, which is not supported." }
    return $full
}

function Test-InsideDirectory {
    param([string]$Parent, [string]$Child)
    $p = $Parent.TrimEnd('\') + '\'
    return ($Child + '\').StartsWith($p, [StringComparison]::OrdinalIgnoreCase)
}

function ConvertTo-QuotedArgument {
    param([string]$Value)
    return '"' + $Value + '"'
}

# --- resolve repo-local paths ---
$repoRoot = Get-ExistingDirectory -Path (Split-Path -Path $PSScriptRoot -Parent) -Label 'Repository root'
$cliPath = Join-Path -Path $repoRoot -ChildPath 'src\cli.js'
if (-not (Test-Path -LiteralPath $cliPath -PathType Leaf)) {
    throw "CLI not found: $cliPath"
}
if ($cliPath.Contains('"')) { throw 'CLI path contains a quote character, which is not supported.' }

$nodeCommand = Get-Command -Name 'node' -CommandType Application -ErrorAction SilentlyContinue |
    Select-Object -First 1
if (-not $nodeCommand) {
    throw 'node was not found on PATH. Install Node.js 24 and retry.'
}
$nodePath = $nodeCommand.Source
if ($nodePath.Contains('"')) { throw 'Node path contains a quote character, which is not supported.' }

# --- validate inputs ---
$stateFull = Get-ExistingDirectory -Path $StateDir -Label '-StateDir'
$folderFull = Get-ExistingDirectory -Path $Folder -Label '-Folder'

if (Test-InsideDirectory -Parent $repoRoot -Child $stateFull) {
    throw '-StateDir must be outside the repository.'
}
if (-not (Test-InsideDirectory -Parent (Join-Path $repoRoot 'fixtures') -Child $folderFull)) {
    throw '-Folder must be inside the repository fixtures directory (fixture-only mode).'
}

foreach ($required in @('passport.json', 'residence-grant.json', 'governor-grant.json', 'checkpoint.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $stateFull $required) -PathType Leaf)) {
        throw "Refusing to register: $required not found in the state directory. Start a mission first."
    }
}
if (Test-Path -LiteralPath (Join-Path $stateFull 'departure.json')) {
    $status = & $nodePath $cliPath inspect --state-dir $stateFull --folder $folderFull
    if ($LASTEXITCODE -ne 0 -or $status -contains 'status: departed') {
        throw 'Refusing to register: the Station does not have verified current authority.'
    }
}

# --- preserve an existing task by default ---
$existing = Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction SilentlyContinue
if ($existing) {
    throw "A task named $TaskPath$TaskName already exists."
}

# --- build the task ---
$arguments = @(
    (ConvertTo-QuotedArgument $cliPath),
    'resume',
    '--state-dir', (ConvertTo-QuotedArgument $stateFull),
    '--folder', (ConvertTo-QuotedArgument $folderFull)
) -join ' '

$userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

$action = New-ScheduledTaskAction -Execute $nodePath -Argument $arguments -WorkingDirectory $repoRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
$settings.WakeToRun = $false
$settings.RestartCount = 0

$target = "$TaskPath$TaskName"
$operation = "Register sign-in task: `"$nodePath`" $arguments"

if ($PSCmdlet.ShouldProcess($target, $operation)) {
    $params = @{
        TaskName    = $TaskName
        TaskPath    = $TaskPath
        Action      = $action
        Trigger     = $trigger
        Principal   = $principal
        Settings    = $settings
        Description = 'SuperAgent demo: resume the fixture-only resident from its local checkpoint at sign-in.'
    }
    Register-ScheduledTask @params | Out-Null
    Write-Output "Registered $TaskPath$TaskName"
}
