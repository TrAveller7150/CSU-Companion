using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using System.Text.RegularExpressions;
using System.Collections.Concurrent;

class Launcher
{
    const string Name = "CSU Companion";

    [STAThread]
    static int Main()
    {
        Application.EnableVisualStyles();
        string root = AppDomain.CurrentDomain.BaseDirectory;
        string python = Path.Combine(root, @"runtime\python.exe");
        bool installed = File.Exists(python);
        if (!installed) python = Path.Combine(root, @".venv\Scripts\python.exe");
        if (!File.Exists(python))
            python = Path.GetFullPath(Path.Combine(root, @"..\tools\nh-venv\Scripts\python.exe"));
        if (!File.Exists(python) || !File.Exists(Path.Combine(root, @"frontend\dist\index.html"))
            || !File.Exists(Path.Combine(root, @"backend\desktop.py")))
        {
            MessageBox.Show(installed ? "安装不完整，请重新安装学业助手。" : "请将启动器放在项目根目录，并先运行 setup.cmd 完成安装。", Name);
            return 1;
        }
        var info = new ProcessStartInfo(python, @"-u ..\backend\desktop.py --tray") {
            WorkingDirectory = Path.Combine(root, "frontend"),
            UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true
        };
        if (installed)
        {
            info.EnvironmentVariables.Remove("PYTHONHOME");
            info.EnvironmentVariables.Remove("PYTHONPATH");
            info.EnvironmentVariables["PYTHONNOUSERSITE"] = "1";
            info.EnvironmentVariables["PYTHONDONTWRITEBYTECODE"] = "1";
        }
        info.EnvironmentVariables["PYTHONUTF8"] = "1";
        info.EnvironmentVariables["CSU_TRAY_PIPE"] = "1";
        try
        {
            using (var service = Process.Start(info))
            using (var menu = new ContextMenuStrip())
            using (var icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
            using (var tray = new NotifyIcon { Icon = icon, Text = Name, ContextMenuStrip = menu })
            using (var timer = new Timer { Interval = 300 })
            {
                var pages = new ConcurrentQueue<string>();
                service.OutputDataReceived += (sender, line) => {
                    if (line.Data != null && Regex.IsMatch(line.Data,
                        @"\ACSU_OPEN http://127\.0\.0\.1:[0-9]{1,5}/#snapshot=[A-Za-z0-9_-]{32}\z"))
                        pages.Enqueue(line.Data.Substring(9));
                };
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
                    if (service.HasExited) { Application.ExitThread(); return; }
                    if (!tray.Visible) tray.Visible = true;
                    string url;
                    if (pages.TryDequeue(out url))
                    {
                        try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); }
                        catch (Exception) { MessageBox.Show("无法打开页面，请检查 Windows 默认浏览器。", Name); }
                    }
                };
                timer.Start();
                Application.Run();
                tray.Visible = false;
                if (service.HasExited && service.ExitCode == 0) return 0;
                if (service.HasExited && service.ExitCode == 2)
                {
                    MessageBox.Show("已有助手服务未响应。请从托盘退出助手，再重新打开。", Name);
                    return 2;
                }
            }
        }
        catch (Exception error)
        {
            MessageBox.Show("无法启动学业助手。\n" + error.Message, Name);
            return 1;
        }
        MessageBox.Show(installed ? "学业助手意外停止，请重新启动或修复安装。" : "学业助手意外停止。请先退出旧版本，再运行 setup.cmd 检查依赖。", Name);
        return 1;
    }
}
