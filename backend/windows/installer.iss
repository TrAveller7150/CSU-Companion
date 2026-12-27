#define Version "1.6.2"

[Setup]
AppId=CSUCompanion
AppName=CSU Companion
AppVersion={#Version}
AppPublisher=CSU Companion
DefaultDirName={localappdata}\Programs\CSU Companion
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
OutputDir=..\..\dist
OutputBaseFilename=CSU-Companion-Windows-v{#Version}-Setup
SetupIconFile=icon.ico
UninstallDisplayIcon={app}\CSU Companion.exe
DisableProgramGroupPage=yes
DisableDirPage=yes
WizardStyle=modern
Compression=lzma2/fast
SolidCompression=yes
CloseApplications=no
RestartApplications=no

[Languages]
Name: "zh"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"

[Files]
Source: "{#Payload}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\CSU Companion"; Filename: "{app}\CSU Companion.exe"
Name: "{userdesktop}\CSU Companion"; Filename: "{app}\CSU Companion.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\CSU Companion.exe"; Description: "打开 CSU Companion"; Flags: nowait postinstall skipifsilent
