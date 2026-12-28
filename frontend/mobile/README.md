# Android 构建与排错

使用 React、Capacitor 7 和 Java 原生插件。已验证 Windows x64、JDK 21、Android SDK 35、Gradle 8.11.1、Android 15 模拟器。项目的 minSdk 为 23，未对所有 Android 版本和厂商后台策略进行验证。

## 从源码构建

安装 Node.js 24、JDK 21 和 Android Studio。在 SDK Manager 安装 Android SDK Platform 35、Build Tools 35.0.0、Platform Tools。设置 `JAVA_HOME` 指向 JDK 21，`ANDROID_HOME` 指向 SDK 根目录。只构建手机应用时不需要 Python、NapCat 或教务登录。

从仓库根目录运行，已执行桌面安装可跳过第一行。

```powershell
npm.cmd ci --prefix frontend
npm.cmd --prefix frontend run apk:debug
```

脚本会执行类型检查、构建手机资源、同步 Capacitor 插件，然后使用 Gradle Wrapper 生成 `dist/CSU-Companion-v<版本号>.apk`。首次需联网下载 Gradle 与 Android 依赖。已有 Gradle 8.11.1 和完整依赖缓存时也可执行以下命令。

```powershell
npm.cmd --prefix frontend run build:mobile
gradle -p frontend/android --offline :app:packageCompanion
```

## 安装与验证

用数据线传输 APK 安装，或连接已授权调试的测试机后运行以下命令。调试包使用本机构建签名。换电脑签名可能不同，不能直接覆盖，卸载会清空手机个人数据。

```powershell
adb devices
$version = (Get-Content frontend/package.json -Raw | ConvertFrom-Json).version
adb install -r ".\dist\CSU-Companion-v$version.apk"
```

手机首次导入、对话和群通知见[使用说明](../../README.md#android-使用方法)。电脑导出的二维码可以离线扫码。扫码失败先确认相机权限，再尝试暂停轮播、调亮屏幕或改用 JSON 文件。

## 通知与手动补偿

- 打开「群通知」授权并选择群。看到“已授权，等待系统连接”时，先点重新连接。仍无效可在系统设置关闭通知使用权，稍等再开启。
- 「学业助手」中的自动分析需单独授权。暂停、重选群后请核对自动分析状态。关闭自动分析会清除待处理队列，已发出的请求无法撤回。
- 系统只提供实际发布的通知。群免打扰、打开聊天时收不到系统通知、锁屏隐藏详情或系统合并摘要，都可能导致缺失。授权监听无法补读过去的聊天。
- 只有系统明确提供独立会话渠道时才考虑按群调整静音。自动移除通知可能发生在响铃后，并可能移除该群的 @ 提醒。不要为单个群关闭整个应用提醒。
- 已确认的单次调整仅在手机生效。重新导入后若原记录变化或冲突，检查「学业助手」中的未应用提示。

## 验证集中实验调课

1. 在电脑端导出课表时勾选学业记忆，手机重新扫码导入。旧快照可能缺少群聊和课程的对应关系。
2. 选择一条涉及多周的真实通知，在「学业助手」中单独分析。若原课每周唯一、新旧课时相等、日期和节次与通知一致且没有冲突，核对替换后的实验和原课是否同时更新。通知只说“分两天上完”时，应保留原课并追问。
3. 若电脑已经排好了相同的实验，重复通知不应再要求核对。同样的时段但教室有变动时，仍要核实。手机端调整不会写回电脑。
