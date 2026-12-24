# Dot-source in a PowerShell session. No system-wide PATH changes.
$jdkBin = Join-Path $env:JAVA_HOME 'bin'
$sdk = $env:ANDROID_HOME
$androidBins = @($jdkBin, "$sdk\platform-tools", "$sdk\emulator", "$sdk\cmdline-tools\latest\bin", "$sdk\build-tools\35.0.0")
foreach ($tool in @("$jdkBin\javac.exe", "$sdk\platforms\android-35\android.jar", "$sdk\platform-tools\adb.exe", "$sdk\build-tools\35.0.0\d8.bat")) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) { throw "Missing Android build dependency: $tool" }
}
$env:Path = ($androidBins + ($env:Path.Split(';') | Where-Object { $_ -notin $androidBins })) -join ';'
