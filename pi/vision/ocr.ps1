param(
    [Parameter(Mandatory = $true)][string]$ImagePath,
    [string]$Language
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)

# Windows PowerShell 5.1 cannot directly await IAsyncOperation<T>.
function Get-WinRtResult($Operation, [Type]$ResultType) {
    $task = $asTask.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
    return $task.GetAwaiter().GetResult()
}

function Get-LineBox($Line) {
    $left = $top = [int]::MaxValue
    $right = $bottom = 0
    foreach ($word in $Line.Words) {
        $r = $word.BoundingRect
        $left = [Math]::Min($left, [int][Math]::Floor($r.X))
        $top = [Math]::Min($top, [int][Math]::Floor($r.Y))
        $right = [Math]::Max($right, [int][Math]::Ceiling($r.X + $r.Width))
        $bottom = [Math]::Max($bottom, [int][Math]::Ceiling($r.Y + $r.Height))
    }
    if ($right -gt $left -and $bottom -gt $top) {
        return @{ text = $Line.Text; x = $left; y = $top; width = $right - $left; height = $bottom - $top }
    }
}

$stage = 'engine'
try {
    Add-Type -AssemblyName System.Runtime.WindowsRuntime
    [Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
    [Windows.Globalization.Language, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
    [Windows.Graphics.Imaging.BitmapDecoder, Windows.Foundation, ContentType=WindowsRuntime] | Out-Null
    $asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
        $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
    } | Select-Object -First 1

    if ($Language) {
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($Language))
    } else {
        $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
    }
    if (!$engine) {
        $tags = @([Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | ForEach-Object { $_.LanguageTag })
        @{ error = 'language'; available = $tags } | ConvertTo-Json -Compress
        return
    }

    $stage = 'image'
    $drive = [System.IO.DriveInfo]::new([System.IO.Path]::GetPathRoot($ImagePath))
    if ($drive.DriveType -eq 'Network') { throw 'Not a local file' }
    $file = [System.IO.File]::OpenRead($ImagePath)
    $stream = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($file)
    $png = [Windows.Graphics.Imaging.BitmapDecoder]::PngDecoderId
    $decoder = Get-WinRtResult ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($png, $stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $limit = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    if ($decoder.PixelWidth -gt $limit -or $decoder.PixelHeight -gt $limit) {
        @{ error = 'size'; limit = $limit } | ConvertTo-Json -Compress
        return
    }

    $format = [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8
    $alpha = [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore
    $bitmap = Get-WinRtResult ($decoder.GetSoftwareBitmapAsync($format, $alpha)) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $stage = 'recognize'
    $result = Get-WinRtResult ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    $lines = @(foreach ($line in $result.Lines) { Get-LineBox $line })
    @{ language = $engine.RecognizerLanguage.LanguageTag; lines = $lines } | ConvertTo-Json -Depth 4 -Compress
} catch {
    @{ error = $stage } | ConvertTo-Json -Compress
} finally {
    if ($bitmap) { $bitmap.Dispose() }
    if ($stream) { $stream.Dispose() }
    if ($file) { $file.Dispose() }
}
