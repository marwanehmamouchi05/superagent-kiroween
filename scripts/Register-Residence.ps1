<#
.SYNOPSIS
Registers an opt-in sign-in task for an approved SuperAgent resident.

.DESCRIPTION
Registers one task per resident Station. It runs at sign-in with the current user's
interactive, limited principal. The Station verifies the Passport, Residence,
Governor folder, model profile, checkpoint, and local execution authority.
The resident resumes its mission or continues its approved log or program job.
Use -WhatIf to preview the task. The model environment must be available at sign-in.

.PARAMETER StateDir
Existing Station state directory, outside the repository.

.PARAMETER Folder
Existing folder authorized by the resident's Governor grant.

.PARAMETER Model
Use the Fixture, Local, or Remote model configured for this resident.

.EXAMPLE
.\scripts\Register-Residence.ps1 -StateDir "$env:TEMP\superagent-station-a" `
    -Folder .\fixtures\project-notes -WhatIf
#>
[CmdletBinding(SupportsShouldProcess = $true, ConfirmImpact = 'Medium')]
param(
    [Parameter(Mandatory = $true)]
    [string]$StateDir,

    [Parameter(Mandatory = $true)]
    [string]$Folder,

    [ValidateSet('Fixture', 'Local', 'Remote')]
    [string]$Model = 'Fixture'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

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
$modelArgs = @()
if ($Model -eq 'Local') { $modelArgs = @('--local-model') }
if ($Model -eq 'Remote') { $modelArgs = @('--remote-model') }
$status = & $nodePath $cliPath resident-check --state-dir $stateFull --folder $folderFull @modelArgs
if ($LASTEXITCODE -ne 0) { throw 'The Station did not verify a current resident and its approved folder.' }
$stationIds = @($status | Where-Object { $_ -cmatch '^stationId: [0-9a-f]{16}$' })
$commands = @($status | Where-Object { $_ -cmatch '^resumeCommand: (resume|monitor|program)$' })
if ($stationIds.Count -ne 1 -or $commands.Count -ne 1) {
    throw 'The Station did not return a verified sign-in command.'
}
$TaskName = 'SuperAgent-Resume-' + $stationIds[0].Substring('stationId: '.Length)
$resumeCommand = $commands[0].Substring('resumeCommand: '.Length)

# --- preserve an existing task by default ---
$existing = Get-ScheduledTask -TaskName $TaskName -TaskPath $TaskPath -ErrorAction SilentlyContinue
if ($existing) {
    throw "A task named $TaskPath$TaskName already exists."
}

# --- build the task ---
$argumentParts = @(
    (ConvertTo-QuotedArgument $cliPath),
    $resumeCommand,
    '--state-dir', (ConvertTo-QuotedArgument $stateFull),
    '--folder', (ConvertTo-QuotedArgument $folderFull),
    '--wait'
)
$arguments = ($argumentParts + $modelArgs) -join ' '

$userId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name

$action = New-ScheduledTaskAction -Execute $nodePath -Argument $arguments -WorkingDirectory $repoRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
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
        Description = 'Resume the approved SuperAgent resident from its checkpoint at sign-in.'
    }
    Register-ScheduledTask @params | Out-Null
    Write-Output "Registered $TaskPath$TaskName"
}
