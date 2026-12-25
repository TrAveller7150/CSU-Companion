# Dot-source in a PowerShell session. No system-wide PATH changes.
$jdkHome = $null
if (-not [string]::IsNullOrWhiteSpace($env:CSU_JDK21)) {
    $jdkHome = $env:CSU_JDK21.Trim()
} elseif (-not [string]::IsNullOrWhiteSpace($env:JAVA_HOME)) {
    $siblingJdk = Join-Path (Split-Path -Parent $env:JAVA_HOME.Trim()) 'jdk-21'
    if (Test-Path -LiteralPath (Join-Path $siblingJdk 'bin\javac.exe') -PathType Leaf) {
        $jdkHome = $siblingJdk
    } else {
        $jdkHome = $env:JAVA_HOME.Trim()
    }
}
if ([string]::IsNullOrWhiteSpace($jdkHome)) {
    throw "JDK 21-23 is required: set CSU_JDK21 or JAVA_HOME to a compatible JDK installation."
}
$jdkBin = Join-Path $jdkHome 'bin'
$javac = Join-Path $jdkBin 'javac.exe'
if (-not (Test-Path -LiteralPath $javac -PathType Leaf)) {
    throw "Missing JDK dependency: $javac (JDK home: $jdkHome)"
}
$versionText = (& $javac -version 2>&1 | Out-String).Trim()
if ($versionText -notmatch 'javac\s+(\d+)') {
    throw "Cannot determine javac version from '$versionText' ($javac). JDK 21-23 is required."
}
$jdkMajor = [int]$Matches[1]
if ($jdkMajor -lt 21 -or $jdkMajor -gt 23) {
    throw "Unsupported JDK major version $jdkMajor ($versionText). Capacitor 7 requires JDK 21-23; point CSU_JDK21 or JAVA_HOME to JDK 21-23."
}
$env:JAVA_HOME = $jdkHome
$sdk = $env:ANDROID_HOME
$androidBins = @($jdkBin, "$sdk\platform-tools", "$sdk\emulator", "$sdk\cmdline-tools\latest\bin", "$sdk\build-tools\35.0.0")
foreach ($tool in @($javac, "$sdk\platforms\android-35\android.jar", "$sdk\platform-tools\adb.exe", "$sdk\build-tools\35.0.0\d8.bat")) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) { throw "Missing Android build dependency: $tool" }
}
$env:Path = ($androidBins + ($env:Path.Split(';') | Where-Object { $_ -notin $androidBins })) -join ';'
