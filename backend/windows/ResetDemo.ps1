[CmdletBinding(SupportsShouldProcess)]
param([switch]$Confirmed)
$ErrorActionPreference = 'Stop'
$project = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
$launcher = Join-Path $project 'CSU Companion.exe'
$data = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'CSUCompanion'
if (!(Test-Path -LiteralPath $launcher -PathType Leaf)) { throw '请先运行 setup.cmd 生成启动器。' }

function Assert-LocalPath([string]$path) {
    $item = Get-Item -Force -LiteralPath $path
    if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        ![string]::Equals($item.FullName, $path, [StringComparison]::OrdinalIgnoreCase)) {
        throw "检测到链接或路径不一致，已停止。$path"
    }
}

$targets = @()
if (Test-Path -LiteralPath $data) {
    Assert-LocalPath $data
    foreach ($name in 'academic.sqlite3','csu.sqlite3') {
        foreach ($suffix in '','-wal','-shm','-journal') {
            $targets += Join-Path $data ($name + $suffix)
        }
    }
    $targets += Join-Path $data 'wechat_plugin'
}
Write-Host '将关闭本项目的桌面助手，永久清空已同步群聊、课表、成绩、待办、个人记忆、API Key 和首次引导状态。'
Write-Host '保留登录环境、原始文件、已导出文件和备份。请关闭旧网页，重置后将自动重新启动。'
if (!$PSCmdlet.ShouldProcess($data,'清空助手演示数据并重新启动')) { return }
if (!$Confirmed -and (Read-Host '输入 RESET 确认，直接回车取消') -cne 'RESET') { return }

# Closing only the matching tray process closes its pipe and asks the Python service to exit.
Get-Process -Name 'CSU Companion' -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -eq $launcher
} | Stop-Process
for ($i=0; $i -lt 20; $i++) {
    $active = Get-CimInstance Win32_Process -Filter "Name='python.exe' OR Name='pythonw.exe'" |
        Where-Object { $_.CommandLine -match 'backend[\\/]desktop\.py|frontend[\\/]launcher\.py|\slauncher\.py' }
    if (!$active) { break }
    Start-Sleep -Milliseconds 500
}
if ($active) { throw '桌面服务仍在运行，请在托盘退出助手后重试。' }

if (Test-Path -LiteralPath $data) { Assert-LocalPath $data }
foreach ($path in $targets) {
    if (!(Test-Path -LiteralPath $path)) { continue }
    Assert-LocalPath $path
    if (Test-Path -LiteralPath $path -PathType Container) {
        if ($path -ne (Join-Path $data 'wechat_plugin')) { throw "异常数据目录。$path" }
        Get-ChildItem -LiteralPath $path -Recurse -Force | ForEach-Object { Assert-LocalPath $_.FullName }
    }
}
foreach ($path in $targets) {
    if (Test-Path -LiteralPath $path) {
        Remove-Item -LiteralPath $path -Force -Recurse
        if (Test-Path -LiteralPath $path) { throw "未能清空。$path" }
    }
}
Write-Host '清空完成，正在启动首次引导。'
Start-Process -FilePath $launcher -WorkingDirectory $project
