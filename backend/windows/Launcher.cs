using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows.Forms;

class Launcher
{
    const string Name = "CSU Companion";

    [STAThread]
    static int Main()
    {
        Application.EnableVisualStyles();
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string python = Path.Combine(root, @".venv\Scripts\python.exe");
        if (!File.Exists(python))
            python = Path.GetFullPath(Path.Combine(root, @"..\tools\nh-venv\Scripts\python.exe"));
        if (!File.Exists(python) || !File.Exists(Path.Combine(root, @"frontend\dist\index.html"))
            || !File.Exists(Path.Combine(root, @"backend\desktop.py")))
        {
            MessageBox.Show("请将启动器放在项目根目录，并先运行 setup.cmd 完成安装。", Name);
            return 1;
        }
        var info = new ProcessStartInfo(python, @"-u ..\backend\desktop.py --tray") {
            WorkingDirectory = Path.Combine(root, "frontend"),
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        info.EnvironmentVariables["PYTHONUTF8"] = "1";
        try
        {
            using (var service = Process.Start(info))
            using (var menu = new ContextMenuStrip())
            using (var icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
            using (var tray = new NotifyIcon { Icon = icon, Text = Name, ContextMenuStrip = menu })
            using (var timer = new Timer { Interval = 300 })
            {
                service.BeginOutputReadLine();
                service.BeginErrorReadLine();
                Action<string> send = command => {
                    if (service.HasExited) return;
                    try { service.StandardInput.WriteLine(command); }
                    catch (IOException) { /* Service already closing. */ }
                };
                menu.Items.Add("打开学业助手", null, delegate { send("open"); });
                menu.Items.Add("退出并停止提醒", null, delegate {
                    menu.Enabled = false;
                    tray.Text = Name + " 正在退出";
                    send("exit");
                });
                tray.DoubleClick += delegate { send("open"); };
                timer.Tick += delegate {
                    if (service.HasExited) Application.ExitThread();
                    else if (!tray.Visible) tray.Visible = true;
                };
                timer.Start();
                Application.Run();
                tray.Visible = false;
                if (service.HasExited && service.ExitCode == 0) return 0;
            }
        }
        catch (Exception error)
        {
            MessageBox.Show("无法启动学业助手。\n" + error.Message, Name);
            return 1;
        }
        MessageBox.Show("学业助手意外停止。请先退出旧版本，再运行 setup.cmd 检查依赖。", Name);
        return 1;
    }
}
