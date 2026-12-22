param(
    [ValidateSet('Weixin','QQ')] [string]$Client = 'Weixin',
    [string]$Group,
    [ValidateRange(1,300)] [int]$Samples = 1
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class WindowState {
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
}
'@
$previous = $null
for ($i=0; $i -lt $Samples; $i++) {
    if ($i) { Start-Sleep -Seconds 3 }
    $windows = @(Get-Process -Name $Client -ErrorAction SilentlyContinue |
        Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })
    if (!$windows) { Write-Output "$Client no-main-window"; continue }
    foreach ($window in $windows) {
        $handle = $window.MainWindowHandle
        $before = [WindowState]::GetForegroundWindow()
        $root = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
        $nodes = $root.FindAll([System.Windows.Automation.TreeScope]::Descendants,
            [System.Windows.Automation.Condition]::TrueCondition)
        $rows = 0
        $matched = 0
        $candidate = $null
        foreach ($node in $nodes) {
            if ($node.Current.ControlType.ProgrammaticName -notin 'ControlType.ListItem','ControlType.DataItem','ControlType.TreeItem') { continue }
            $rows++
            if (!$Group) { continue }
            $label = $node.Current.Name
            if (!$label -or !$label.StartsWith($Group,[StringComparison]::Ordinal)) { continue }
            if ($label.Length -gt $Group.Length -and $label[$Group.Length] -notmatch '\s') { continue }
            $matched++
            $candidate = $label.Substring($Group.Length).Trim()
        }
        if ($matched -eq 1 -and $candidate) {
            if ($null -eq $previous) { Write-Output "$Client row-baseline" }
            elseif ($previous -cne $candidate) { Write-Output "$(Get-Date -Format HH:mm:ss) $Client row-changed" }
            $previous = $candidate
        }
        $same = $before -eq [WindowState]::GetForegroundWindow()
        $min = [WindowState]::IsIconic($handle)
        Write-Output "$Client nodes=$($nodes.Count) rows=$rows matched=$matched minimized=$min focusUnchanged=$same"
        if (!$rows -and !$i) {
            $nodes | ForEach-Object { $_.Current.ControlType.ProgrammaticName } |
                Group-Object | Select-Object -First 12 Name,Count
        }
    }
}
