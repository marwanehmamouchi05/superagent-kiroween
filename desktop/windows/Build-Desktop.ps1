[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$RuntimeArchive,
    [Parameter(Mandatory = $true)][string]$OutputDirectory,
    [string]$WebViewSdk
)

$ErrorActionPreference = 'Stop'
if (-not [Environment]::Is64BitOperatingSystem) { throw 'Build the x64 desktop package on 64-bit Windows.' }
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '../..')).Path
$version = (Get-Content -LiteralPath (Join-Path $repo 'package.json') -Raw | ConvertFrom-Json).version
$runtime = (Resolve-Path -LiteralPath $RuntimeArchive).Path
if ((Split-Path -Leaf $runtime) -ne "superagent-station-$version.tgz") { throw 'Build the matching Station archive first.' }
$output = [IO.Path]::GetFullPath($OutputDirectory)
[IO.Directory]::CreateDirectory($output) | Out-Null
$artifact = Join-Path $output "SuperAgent-$version-win-x64.zip"
if (Test-Path -LiteralPath $artifact) { throw 'Choose a fresh output folder or preserve the existing package first.' }

$sdkVersion = '1.0.4314.35'
$sdkHash = '90778DEB1B77E36292828B4B5833C9255C27533F40E0DDD55891AE718944EDC4'
$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
$stage = Join-Path $tempRoot ('superagent-desktop-build-' + [Guid]::NewGuid().ToString('N'))
$payload = Join-Path $stage 'package'
[IO.Directory]::CreateDirectory($payload) | Out-Null

try {
    if ($WebViewSdk) {
        $sdk = (Resolve-Path -LiteralPath $WebViewSdk).Path
    } else {
        $sdk = Join-Path $stage 'webview2.nupkg'
        $feed = 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2'
        Invoke-WebRequest -Uri "$feed/$sdkVersion/microsoft.web.webview2.$sdkVersion.nupkg" -UseBasicParsing -OutFile $sdk -TimeoutSec 45
    }
    if ((Get-FileHash -LiteralPath $sdk -Algorithm SHA256).Hash -ne $sdkHash) { throw 'The WebView2 SDK did not match its pinned SHA-256.' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $package = [IO.Compression.ZipFile]::OpenRead($sdk)
    try {
        $entries = @{
            'Microsoft.Web.WebView2.Core.dll' = 'lib/net462/Microsoft.Web.WebView2.Core.dll'
            'Microsoft.Web.WebView2.WinForms.dll' = 'lib/net462/Microsoft.Web.WebView2.WinForms.dll'
            'WebView2Loader.dll' = 'runtimes/win-x64/native/WebView2Loader.dll'
            'WebView2.LICENSE.txt' = 'LICENSE.txt'
            'WebView2.NOTICE.txt' = 'NOTICE.txt'
        }
        foreach ($name in $entries.Keys) {
            $entry = $package.GetEntry($entries[$name])
            if (-not $entry) { throw "The pinned SDK is missing $name." }
            [IO.Compression.ZipFileExtensions]::ExtractToFile($entry, (Join-Path $payload $name))
        }
    } finally { $package.Dispose() }

    Add-Type -AssemblyName System.Drawing
    $iconPath = Join-Path $stage 'SuperAgent.ico'
    $bitmap = [Drawing.Bitmap]::new(64, 64)
    $graphics = [Drawing.Graphics]::FromImage($bitmap)
    $amber = [Drawing.Color]::FromArgb(224, 173, 100)
    $pen = [Drawing.Pen]::new($amber, 4)
    $brush = [Drawing.SolidBrush]::new($amber)
    try {
        $graphics.SmoothingMode = [Drawing.Drawing2D.SmoothingMode]::AntiAlias
        $graphics.Clear([Drawing.Color]::FromArgb(28, 26, 23))
        $graphics.DrawLine($pen, 20, 43, 44, 21)
        $graphics.FillEllipse($brush, 14, 37, 12, 12)
        $graphics.FillEllipse($brush, 38, 15, 12, 12)
        $icon = [Drawing.Icon]::FromHandle($bitmap.GetHicon())
        $stream = [IO.File]::Create($iconPath)
        try { $icon.Save($stream) }
        finally { $stream.Dispose(); $icon.Dispose() }
    } finally { $brush.Dispose(); $pen.Dispose(); $graphics.Dispose(); $bitmap.Dispose() }

    $framework = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319'
    $compiler = Join-Path $framework 'csc.exe'
    $binary = Join-Path $payload 'SuperAgent.exe'
    $references = @('System.dll','System.Drawing.dll','System.Windows.Forms.dll','System.Net.Http.dll','System.Web.Extensions.dll') |
        ForEach-Object { '/reference:' + (Join-Path $framework $_) }
    $references += @('Microsoft.Web.WebView2.Core.dll','Microsoft.Web.WebView2.WinForms.dll') |
        ForEach-Object { '/reference:' + (Join-Path $payload $_) }
    & $compiler /nologo /langversion:5 /codepage:65001 /target:winexe /platform:x64 /optimize+ ("/out:$binary") ("/win32icon:$iconPath") $references (Join-Path $PSScriptRoot 'Program.cs') (Join-Path $PSScriptRoot 'StationLink.cs')
    if ($LASTEXITCODE -ne 0 -or -not (Test-Path -LiteralPath $binary -PathType Leaf)) { throw 'The desktop executable failed to compile.' }

    Copy-Item -LiteralPath $runtime -Destination (Join-Path $payload 'superagent-station.tgz')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Install-SuperAgentDesktop.ps1') -Destination $payload
    $manifest = @{ version=$version; runtimeSha256=(Get-FileHash -LiteralPath $runtime -Algorithm SHA256).Hash; webViewSdk=$sdkVersion } | ConvertTo-Json
    [IO.File]::WriteAllText((Join-Path $payload 'desktop-release.json'), $manifest, [Text.UTF8Encoding]::new($false))
    [IO.Compression.ZipFile]::CreateFromDirectory($payload, $artifact)
    $hash = (Get-FileHash -LiteralPath $artifact -Algorithm SHA256).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText($artifact + '.sha256', $hash + '  ' + (Split-Path -Leaf $artifact) + [Environment]::NewLine)
    [pscustomobject]@{ archive=$artifact; sha256=$hash; runtime=$version; webViewSdk=$sdkVersion } | ConvertTo-Json -Compress
} finally {
    $resolvedStage = (Resolve-Path -LiteralPath $stage).Path
    if ((Split-Path $resolvedStage -Parent).TrimEnd('\') -eq $tempRoot.TrimEnd('\') -and
        (Split-Path -Leaf $resolvedStage) -match '^superagent-desktop-build-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $resolvedStage -Recurse -Force
    }
}
