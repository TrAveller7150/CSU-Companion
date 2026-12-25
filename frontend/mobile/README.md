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

1. 首次初始化时，打开电脑端「课表与待办」，点击「导出到手机」。
2. 点击手机端「扫码导入」并允许使用相机。让整个二维码连同白边保持在画面中。多张码会循环显示，漏扫会在下一轮补齐。换了一批码时，请关闭扫码页再打开。
3. 核对预览中的学期、课次和待办数量，再点「确认导入」。之后可以关闭电脑。需要补录时可再次扫码，同学期会替换课表和待办，保留同一任务在手机上修改的完成状态。
4. 如无相机、扫码不清晰或数据过大，可在电脑端选择「改用 JSON 文件」，将文件传到手机后选择文件导入。

二维码和 JSON 都包含可读取的个人信息，请勿分享或公开投屏。二维码直接承载数据，手机不需要热点、同一 Wi-Fi 或网络权限。扫码结束后相机会关闭。数据保存在本机，已关闭系统备份。卸载应用或清除应用存储会丢失本机数据。
