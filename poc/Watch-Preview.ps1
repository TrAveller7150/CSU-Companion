param([string]$WeixinGroup,[string]$QQGroup,
      [ValidateRange(1,60)][int]$Samples=1)
$ErrorActionPreference='Stop'
if (!$WeixinGroup -and !$QQGroup) { throw "Specify a session title" }
Add-Type -AssemblyName System.Drawing,System.Runtime.WindowsRuntime
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Capture {
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr h,out System.Drawing.Rectangle rect);
 [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
}
"@ -ReferencedAssemblies System.Drawing
$null=[Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null=[Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics,ContentType=WindowsRuntime]
$null=[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null=[Windows.Globalization.Language,Windows.Globalization,ContentType=WindowsRuntime]
$engine=[Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new('zh-Hans-CN'))
if (!$engine) { throw 'Chinese OCR unavailable' }
$asTask=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1
} | Select-Object -First 1
function Wait-OcrOperation($op,$type) {
    $task=$asTask.MakeGenericMethod($type).Invoke($null,@($op))
    $task.GetAwaiter().GetResult()
}
function Read-SessionList($handle) {
    $rect=New-Object Drawing.Rectangle
    $dpi=[Capture]::SetThreadDpiAwarenessContext([IntPtr](-4))
    try { $ok=[Capture]::GetClientRect($handle,[ref]$rect) }
    finally { [void][Capture]::SetThreadDpiAwarenessContext($dpi) }
    if (!$ok) { return }
    $bitmap=[Drawing.Bitmap]::new([Math]::Min(540,$rect.Width),$rect.Height)
    $graphics=[Drawing.Graphics]::FromImage($bitmap)
    $stream=[Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
    $output=[System.IO.WindowsRuntimeStreamExtensions]::AsStreamForWrite($stream)
    $software=$null
    try {
        $dc=$graphics.GetHdc()
        try { $ok=[Capture]::PrintWindow($handle,$dc,3) }
        finally { $graphics.ReleaseHdc($dc) }
        if (!$ok) { return }
        $bitmap.Save($output,[Drawing.Imaging.ImageFormat]::Png)
        $output.Flush()
        $stream.Seek(0)
        $decoder=Wait-OcrOperation ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
        $software=Wait-OcrOperation ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
        $result=Wait-OcrOperation ($engine.RecognizeAsync($software)) ([Windows.Media.Ocr.OcrResult])
        foreach ($line in $result.Lines) {
            $box=@($line.Words)[0].BoundingRect
            [pscustomobject]@{X=[double]$box.X;Y=[double]$box.Y;H=[double]$box.Height;Text=($line.Text -replace '\s','')}
        }
    } finally {
        if ($software) { $software.Dispose() }
        $output.Dispose()
        $stream.Dispose()
        $graphics.Dispose()
        $bitmap.Dispose()
    }
}
$groups=@{Weixin=$WeixinGroup;QQ=$QQGroup}
$last=@{}
for ($i=0;$i -lt $Samples;$i++) {
    if ($i) { Start-Sleep -Seconds 5 }
    foreach ($client in $groups.Keys) {
        if (!$groups[$client]) { continue }
        $windows=@(Get-Process -Name $client -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })
        if ($windows.Count -ne 1) { Write-Output "$client unavailable"; continue }
        $handle=$windows[0].MainWindowHandle
        if ([Capture]::IsIconic($handle)) { Write-Output "$client minimized"; continue }
        $focus=[Capture]::GetForegroundWindow()
        $lines=@(Read-SessionList $handle)
        $hits=@($lines | Where-Object { $_.Text -match ('^'+[regex]::Escape($groups[$client])+'(?:$|[（(\u201c]|\d{1,2}[:：])') })
        $status='no-preview'
        if ($hits.Count -eq 1) {
            $title=$hits[0]
            $next=@($lines | Where-Object {
                [Math]::Abs($_.X-$title.X) -lt 12 -and $_.Y -gt ($title.Y+0.6*$title.H) -and $_.Y -lt ($title.Y+2.6*$title.H)
            })
            if ($next.Count -eq 1) {
                $value=$next[0].Text
                $status=if (!$last.ContainsKey($client)) {'baseline'} elseif ($last[$client] -ceq $value) {'same'} else {'preview-changed'}
                $last[$client]=$value
                if ($value -match 'CSU(7319|8426)') { $status+=" test=$($Matches[1])" }
            }
        }
        $after=[Capture]::GetForegroundWindow()
        $stable=$focus -eq $after
        $activated=$after -eq $handle -and !$stable
        $background=$focus -ne $handle -and $after -ne $handle
        Write-Output "$(Get-Date -Format HH:mm:ss) $client lines=$($lines.Count) hits=$($hits.Count) $status focusUnchanged=$stable background=$background activated=$activated"
    }
}
