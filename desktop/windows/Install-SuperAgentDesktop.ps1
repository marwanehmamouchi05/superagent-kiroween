[CmdletBinding()]
param(
    [string]$InstallDirectory = (Join-Path $env:LOCALAPPDATA 'SuperAgent/Desktop'),
    [string]$StateDirectory = (Join-Path $env:LOCALAPPDATA 'SuperAgent/DesktopState'),
    [string]$WorkspaceCodeProfile,
    [switch]$SkipShortcut
)

$ErrorActionPreference = 'Stop'
$release = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'desktop-release.json') -Raw | ConvertFrom-Json
if ($release.version -notmatch '^\d+\.\d+\.\d+(-[a-z0-9.]+)?$') { throw 'Use an intact SuperAgent desktop package.' }
$runtime = Join-Path $PSScriptRoot 'superagent-station.tgz'
if ((Get-FileHash -LiteralPath $runtime -Algorithm SHA256).Hash -ne $release.runtimeSha256) { throw 'The Station archive did not match the package manifest.' }
$node = (Get-Command node.exe).Source
$major = & $node -p 'process.versions.node.split(".")[0]'
if ([int]$major -lt 24) { throw 'Install Node.js 24 or later to start the Station.' }
$destination = Join-Path ([IO.Path]::GetFullPath($InstallDirectory)) $release.version
$state = [IO.Path]::GetFullPath($StateDirectory)
$code = if ($WorkspaceCodeProfile) { (Resolve-Path -LiteralPath $WorkspaceCodeProfile).Path } else { $null }
$prefix = Join-Path $destination 'runtime'
[IO.Directory]::CreateDirectory($destination) | Out-Null

& npm.cmd install --offline --ignore-scripts --no-audit --no-fund --prefix $prefix $runtime
if ($LASTEXITCODE -ne 0) { throw 'The Station runtime installation failed.' }
$station = Join-Path $prefix 'node_modules/superagent-station'
$cli = Join-Path $station 'src/operator-cli.js'
if ((Get-Content -LiteralPath (Join-Path $station 'package.json') -Raw | ConvertFrom-Json).version -ne $release.version) {
    throw 'The installed Station did not match this release.'
}
& $node $cli init --state-dir $state --name 'SuperAgent Desktop' | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'The Station state could not be opened.' }
foreach ($name in @('SuperAgent.exe','WebView2Loader.dll','Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll','WebView2.LICENSE.txt','WebView2.NOTICE.txt')) {
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination $destination
}
$configuration = @{ Node=$node; Runtime=$station; State=$state; CodeProfile=$code } | ConvertTo-Json
[IO.File]::WriteAllText((Join-Path $destination 'desktop-settings.json'), $configuration, [Text.UTF8Encoding]::new($false))
$application = Join-Path $destination 'SuperAgent.exe'
if (-not $SkipShortcut) {
    $programs = [Environment]::GetFolderPath('Programs')
    $shortcutFile = Join-Path $programs 'SuperAgent Environment.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutFile)
    $shortcut.TargetPath = $application
    $shortcut.WorkingDirectory = $destination
    $shortcut.Description = 'Open your SuperAgent workspace'
    $shortcut.Save()
}
[pscustomobject]@{ application=$application; version=$release.version; state=$state } | ConvertTo-Json -Compress
