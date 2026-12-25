# 中南学业助手 Android 离线版

## 环境

- Windows，JDK 21~23（Capacitor 7 要求），Android SDK 35（需配置 `ANDROID_HOME`）。
- 环境脚本按 `CSU_JDK21`、`JAVA_HOME` 同级的 `jdk-21`、`JAVA_HOME` 的顺序选择 JDK，并校验 `javac` 版本为 21~23。
- 可使用 Android Studio 打开 `android/` 目录，或使用命令行构建。

## 构建

在 `csu` 目录执行以下命令（dot-source 仅对当前 PowerShell 会话生效）：

```powershell
. .\android-env.ps1
cd frontend
npm ci
npm run apk:debug
```

`apk:debug` 会完成移动端构建并调用 `android/gradlew.bat assembleDebug`，无需单独执行 `build:mobile`。调试 APK 输出在 `android/app/build/outputs/apk/debug/app-debug.apk`。

## 使用

1. 在桌面端课表页导出 JSON 文件。
2. 将 JSON 传输到手机，在手机应用中导入该文件。
3. 应用完全离线，不申请网络权限，且已关闭系统备份。
4. 数据仅保存在本机应用存储中。请勿卸载应用或清除其存储，否则本地数据会丢失。
5. JSON 文件为明文，包含课表和任务信息，请妥善保管，避免泄露隐私。
