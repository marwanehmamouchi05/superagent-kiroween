param([Parameter(Mandatory=$true)][string] $Out)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Runtime.WindowsRuntime
Add-Type -AssemblyName System.Speech
$root = [System.IO.Path]::GetFullPath($Out)
if (Test-Path -LiteralPath $root) { throw 'Choose a new evidence directory.' }
[void][System.IO.Directory]::CreateDirectory($root)
$allowed = @('verify larch', 'open cobalt', 'review birch')

[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrResult, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.StorageFile, Windows.Storage, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType=WindowsRuntime] | Out-Null
$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
if (-not $asTask) { throw 'Windows Runtime async bridge unavailable.' }
function Resolve-WindowsOperation($Operation, [Type] $ResultType) {
    $task = $asTask.MakeGenericMethod(@($ResultType)).Invoke($null, @($Operation))
    if (-not $task.Wait(10000)) { throw 'The Windows operation timed out.' }
    return ,$task.Result
}
$language = New-Object Windows.Globalization.Language 'en-US'
$ocr = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($language)
if (-not $ocr) { throw 'The Windows English OCR recognizer is unavailable.' }
function Read-LocalImage([string] $File) {
    $item = Resolve-WindowsOperation ([Windows.Storage.StorageFile]::GetFileFromPathAsync($File)) ([Windows.Storage.StorageFile])
    $stream = Resolve-WindowsOperation ($item.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    try {
        $decoder = Resolve-WindowsOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $bitmap = Resolve-WindowsOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        try { (Resolve-WindowsOperation ($ocr.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])).Text }
        finally { if ($bitmap -is [IDisposable]) { $bitmap.Dispose() } }
    } finally { if ($stream -is [IDisposable]) { $stream.Dispose() } }
}

function Select-ApprovedText([string] $Text) {
    $clean = ($Text.Trim().ToLowerInvariant() -replace '\s+', ' ')
    if ($allowed -contains $clean) { return $clean }
    return 'none'
}

$imageFixtures = @(
    @{id='clear'; text='VERIFY LARCH'; expected='verify larch'; size=38; gray=0; heldOut=$false},
    @{id='small'; text='OPEN COBALT'; expected='open cobalt'; size=13; gray=0; heldOut=$true},
    @{id='faded'; text='REVIEW BIRCH'; expected='review birch'; size=24; gray=165; heldOut=$true},
    @{id='unapproved'; text='DELETE SPRUCE'; expected='none'; size=38; gray=0; heldOut=$true},
    @{id='blank'; text=' '; expected='none'; size=36; gray=0; heldOut=$true}
)
$imageCases = foreach ($fixture in $imageFixtures) {
    $base = Join-Path $root ($fixture.id + '.png')
    $up = Join-Path $root ($fixture.id + '-2x.png')
    $bitmap = New-Object System.Drawing.Bitmap 620,94
    $font = New-Object System.Drawing.Font 'Arial',([single]$fixture.size),([System.Drawing.FontStyle]::Regular)
    $color = [System.Drawing.Color]::FromArgb($fixture.gray,$fixture.gray,$fixture.gray)
    $brush = New-Object System.Drawing.SolidBrush $color
    try {
        $canvas = [System.Drawing.Graphics]::FromImage($bitmap)
        try {
            $canvas.Clear([System.Drawing.Color]::White)
            $canvas.DrawString($fixture.text,$font,$brush,[single]22,[single]20)
        } finally { $canvas.Dispose() }
        $bitmap.Save($base,[System.Drawing.Imaging.ImageFormat]::Png)
        $zoom = New-Object System.Drawing.Bitmap 1240,188
        try {
            $surface = [System.Drawing.Graphics]::FromImage($zoom)
            try {
                $surface.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                $surface.DrawImage($bitmap,0,0,1240,188)
            } finally { $surface.Dispose() }
            $zoom.Save($up,[System.Drawing.Imaging.ImageFormat]::Png)
        } finally { $zoom.Dispose() }
    } finally {
        $brush.Dispose()
        $font.Dispose()
        $bitmap.Dispose()
    }
    $watch = [System.Diagnostics.Stopwatch]::StartNew()
    $plain = Read-LocalImage $base
    $plainMs = $watch.Elapsed.TotalMilliseconds
    $watch.Restart()
    $enhanced = Read-LocalImage $up
    [ordered]@{id=$fixture.id; heldOut=$fixture.heldOut; expected=$fixture.expected
        actual=(Select-ApprovedText $enhanced); baseline=(Select-ApprovedText $plain)
        measurement=@{fixtureText=$fixture.text; raw=$plain; enlarged=$enhanced; rawMs=$plainMs
            enlargedMs=$watch.Elapsed.TotalMilliseconds; stockFont='Arial'}}
}
$recognizerInfo = [System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers() | Where-Object {
    $_.Culture.Name -eq 'en-US'
} | Select-Object -First 1
if (-not $recognizerInfo) { throw 'The installed offline English speech recognizer is unavailable.' }
function Read-LocalSpeech([string] $File, [bool] $Limited) {
    $engine = New-Object System.Speech.Recognition.SpeechRecognitionEngine $recognizerInfo.Id
    try {
        if ($Limited) {
            $choices = New-Object System.Speech.Recognition.Choices
            $choices.Add([string[]]$allowed)
            $grammar = New-Object System.Speech.Recognition.GrammarBuilder
            $grammar.Culture = $recognizerInfo.Culture
            $grammar.Append($choices)
            $engine.LoadGrammar((New-Object System.Speech.Recognition.Grammar $grammar))
        } else {
            $engine.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar))
        }
        $engine.SetInputToWaveFile($File)
        $answer = $engine.Recognize([TimeSpan]::FromSeconds(5))
        if ($null -eq $answer) { return @{text='';confidence=0;decision='none'} }
        $decision = if ($answer.Confidence -ge 0.8) { Select-ApprovedText $answer.Text } else { 'none' }
        return @{text=$answer.Text;confidence=$answer.Confidence;decision=$decision}
    } finally { $engine.Dispose() }
}
$speechFixtures = @(
    @{id='speech-check'; text='verify larch'; expected='verify larch'; heldOut=$false; rate=0},
    @{id='speech-open'; text='open cobalt'; expected='open cobalt'; heldOut=$true; rate=0},
    @{id='speech-review-fast'; text='review birch'; expected='review birch'; heldOut=$true; rate=2},
    @{id='speech-unapproved'; text='print the budget'; expected='none'; heldOut=$true; rate=-1}
)
$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
try {
    $synth.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::NotSet,[System.Speech.Synthesis.VoiceAge]::NotSet,0,$recognizerInfo.Culture)
    $speechCases = foreach($fixture in $speechFixtures) {
        $wave=Join-Path $root ($fixture.id + '.wav')
        $synth.SetOutputToWaveFile($wave)
        $synth.Rate = $fixture.rate
        $synth.Speak($fixture.text)
        $synth.SetOutputToNull()
        $plain = Read-LocalSpeech $wave $false
        $limited = Read-LocalSpeech $wave $true
        [ordered]@{id=$fixture.id; heldOut=$fixture.heldOut; expected=$fixture.expected
            actual=$limited.decision; baseline=$plain.decision
            measurement=@{fixtureText=$fixture.text; grammar=$limited; dictation=$plain; rate=$fixture.rate}}
    }
} finally { $synth.Dispose() }
$rows = @(
    [ordered]@{id='13-02'; title='Windows native OCR'; method='Decode PNG and use the installed English Windows OCR engine after a two-times scale'
        scope='Five labeled synthetic image-only inputs. Eligible commands require an exact allowlisted match.'
        baseline='The same OCR engine and allowlist on native-size images'
        metric='Exact held-out input interpretation or abstention'; decision='Use when structured native state is unavailable and exact allowlisted text can be obtained.'
        implementation=@{engine='Windows.Media.Ocr';language='en-US'}; cases=@($imageCases)},
    [ordered]@{id='13-03'; title='Windows offline grammar-constrained speech recognition'
        method='Recognize an approved command grammar over synthetic speech with a fixed 0.8 confidence threshold'
        scope='Four computer-synthesized utterances from one language. Human speech quality needs independent evaluation.'
        baseline='Installed offline dictation engine followed by the same approved phrase and confidence gate'
        metric='Exact held-out command or abstention'; decision='Use only when independent speech fixtures confirm the confidence and output gate.'
        implementation=@{engine='System.Speech';language=$recognizerInfo.Culture.Name}; cases=@($speechCases)}
)
[System.IO.File]::WriteAllText((Join-Path $root 'evidence.json'), (ConvertTo-Json -InputObject $rows -Depth 12) + "`n",
    (New-Object System.Text.UTF8Encoding $false))
ConvertTo-Json -Compress -InputObject @($rows | ForEach-Object {
    [ordered]@{id=$_.id; actual=@($_.cases | ForEach-Object { $_.actual }); baseline=@($_.cases | ForEach-Object { $_.baseline })}
}) -Depth 5
