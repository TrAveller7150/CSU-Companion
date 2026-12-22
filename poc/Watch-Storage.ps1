param([ValidateRange(1,180)][int]$Samples=45)
$ErrorActionPreference='Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class StorageWindow {
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
}
'@
$docs=[Environment]::GetFolderPath('MyDocuments')
$paths=@{
    QQ=@("$docs\Tencent Files\*\nt_qq\nt_db\nt_msg.db*")
    Weixin=@("$HOME\xwechat_files","$docs\xwechat_files","$HOME\OneDrive\Documents\xwechat_files","D:\xwechat_files") |
        Select-Object -Unique | ForEach-Object { "$_\*\db_storage\message\message_*.db*" }
}
$previous=@{}
$states=@{}
for ($i=0;$i -lt $Samples;$i++) {
    if ($i) { Start-Sleep -Seconds 2 }
    foreach ($client in $paths.Keys) {
        $windows=@(Get-Process -Name $client -ErrorAction SilentlyContinue |
            Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })
        $state=if (!$windows) {'hidden-or-offline'} elseif ($windows.Count -ne 1) {'unknown'}
            elseif ([StorageWindow]::IsIconic($windows[0].MainWindowHandle)) {'minimized'} else {'normal'}
        $files=@(Get-ChildItem -Path $paths[$client] -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Name -match '^(nt_msg|message_[0-9]+)\.db(-wal)?$' })
        $changes=0
        foreach ($file in $files) {
            $key=$file.FullName
            $stamp="$($file.LastWriteTimeUtc.Ticks):$($file.Length)"
            if ($i -and $previous[$key] -ne $stamp) { $changes++ }
            $previous[$key]=$stamp
        }
        if ($changes -or $states[$client] -ne $state -or $i -eq $Samples-1) {
            Write-Output "$(Get-Date -Format HH:mm:ss) $client $state files=$($files.Count) changes=$changes"
        }
        $states[$client]=$state
    }
}
