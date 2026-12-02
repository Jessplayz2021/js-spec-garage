# JS SPEC // GARAGE - read the text in one screenshot with Windows' built-in OCR (Windows.Media.Ocr).
#
#   powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File scripts\ocr.ps1 <image>
#
# Prints one JSON object per line:
#   {"type":"image","width":1920,"height":1080,"language":"en-GB"}
#   {"type":"line","text":"Race Intake","x":182,"y":640,"w":160,"h":28}
# and {"type":"error","message":"..."} with exit code 1 if anything goes wrong.
#
# It only opens the image it is given, read-only. It never touches the game, its files or memory,
# and it never changes, moves or deletes the screenshot.

param([Parameter(Mandatory = $true)][string]$ImagePath)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8

function Write-JsonLine($obj) {
  [Console]::Out.WriteLine(($obj | ConvertTo-Json -Compress -Depth 3))
}

try {
  $full = [System.IO.Path]::GetFullPath($ImagePath)
  if (-not [System.IO.File]::Exists($full)) { throw "No such file: $full" }

  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $asTaskGeneric = [System.WindowsRuntimeSystemExtensions].GetMethods() |
    Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } |
    Select-Object -First 1

  function Wait-WinRt($operation, [Type]$resultType) {
    $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($operation))
    if (-not $task.Wait(20000)) { throw 'Windows OCR took too long.' }
    $task.Result
  }

  $null = [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.FileAccessMode, Windows.Storage, ContentType = WindowsRuntime]
  $null = [Windows.Storage.Streams.IRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
  $null = [Windows.Graphics.Imaging.SoftwareBitmap, Windows.Graphics.Imaging, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime]
  $null = [Windows.Media.Ocr.OcrResult, Windows.Media.Ocr, ContentType = WindowsRuntime]

  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if ($null -eq $engine) { throw 'Windows OCR has no language installed for your user profile (Settings > Time & language > Language).' }

  $file = Wait-WinRt ([Windows.Storage.StorageFile]::GetFileFromPathAsync($full)) ([Windows.Storage.StorageFile])
  $stream = Wait-WinRt ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
  try {
    $decoder = Wait-WinRt ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Wait-WinRt ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $width = $bitmap.PixelWidth
    $height = $bitmap.PixelHeight
    $max = [Windows.Media.Ocr.OcrEngine]::MaxImageDimension
    if ($width -gt $max -or $height -gt $max) { throw "The image is bigger than Windows OCR can read ($max pixels a side)." }
    $result = Wait-WinRt ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
  } finally {
    $stream.Dispose()
  }

  Write-JsonLine ([ordered]@{ type = 'image'; width = $width; height = $height; language = $engine.RecognizerLanguage.LanguageTag })
  foreach ($line in $result.Lines) {
    $x1 = [double]::MaxValue; $y1 = [double]::MaxValue; $x2 = 0.0; $y2 = 0.0
    foreach ($word in $line.Words) {
      $r = $word.BoundingRect
      if ($r.X -lt $x1) { $x1 = $r.X }
      if ($r.Y -lt $y1) { $y1 = $r.Y }
      if ($r.X + $r.Width -gt $x2) { $x2 = $r.X + $r.Width }
      if ($r.Y + $r.Height -gt $y2) { $y2 = $r.Y + $r.Height }
    }
    if ($x1 -eq [double]::MaxValue) { continue }
    Write-JsonLine ([ordered]@{ type = 'line'; text = $line.Text; x = [math]::Round($x1); y = [math]::Round($y1); w = [math]::Round($x2 - $x1); h = [math]::Round($y2 - $y1) })
  }
  exit 0
} catch {
  Write-JsonLine ([ordered]@{ type = 'error'; message = $_.Exception.Message })
  exit 1
}
