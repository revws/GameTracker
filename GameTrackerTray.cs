using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("GameTracker Tray Monitor")]
[assembly: AssemblyDescription("Open-source automatic PC gameplay monitor and local web dashboard")]
[assembly: AssemblyCompany("revws Open Source")]
[assembly: AssemblyProduct("GameTracker")]
[assembly: AssemblyCopyright("MIT License - https://github.com/revws/GameTracker")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]
[assembly: ComVisible(false)]

namespace GameTrackerTray
{
    static class Program
    {
        [DllImport("user32.dll")]
        private static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        private static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint lpdwProcessId);

        private static readonly string BaseDir = ResolveBaseDir();
        private static readonly string NodeExe = ResolveNodeExe();

        private static string ResolveBaseDir()
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            if (File.Exists(Path.Combine(exeDir, "server.mjs"))) return exeDir;
            string appDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "GameTracker");
            if (File.Exists(Path.Combine(appDir, "server.mjs"))) return appDir;
            return exeDir;
        }
        private const string ServerUrl = "http://127.0.0.1:3847";
        private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunValueName = "GameTracker";

        private static Process _nodeProcess;
        private static NotifyIcon _tray;
        private static ToolStripMenuItem _statusItem;
        private static ToolStripMenuItem _startupItem;
        private static System.Windows.Forms.Timer _timer;
        private static readonly JavaScriptSerializer _json = new JavaScriptSerializer();
        private static int _busy = 0;

        [STAThread]
        static void Main()
        {
            bool createdNew;
            using (var mutex = new Mutex(true, "Local\\GameTrackerTrayMutex", out createdNew))
            {
                if (!createdNew)
                {
                    // Already running: just open dashboard
                    OpenUrl(ServerUrl);
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);

                EnsureNodeServer();

                _tray = new NotifyIcon();
                _tray.Icon = CreateTrayIcon(false);
                _tray.Text = "GameTracker - Idle";
                _tray.Visible = true;
                _tray.DoubleClick += (s, e) => OpenUrl(ServerUrl);

                var menu = new ContextMenuStrip();
                _statusItem = new ToolStripMenuItem("Idle - Watching games") { Enabled = false };
                var openItem = new ToolStripMenuItem("Open Dashboard", null, (s, e) => OpenUrl(ServerUrl));
                var scanItem = new ToolStripMenuItem("Scan Steam & Desktop", null, (s, e) => TriggerPost("/api/scan", "Scan triggered"));
                var pullItem = new ToolStripMenuItem("Pull from Vercel / GitHub", null, (s, e) => TriggerPost("/api/pull", "Pull from Vercel/GitHub"));
                var syncItem = new ToolStripMenuItem("2-Way Sync & Push Vault", null, (s, e) => TriggerPost("/api/sync", "2-Way Vault sync"));
                var liveUrl = ReadLivePageUrl();
                var liveItem = string.IsNullOrEmpty(liveUrl)
                    ? null
                    : new ToolStripMenuItem("Open Public Games Page", null, (s, e) => OpenUrl(liveUrl));
                _startupItem = new ToolStripMenuItem("Start with Windows") { Checked = IsStartupEnabled() };
                _startupItem.Click += (s, e) => ToggleStartup();
                var exitItem = new ToolStripMenuItem("Exit", null, (s, e) => ExitApp());

                var menuList = new List<ToolStripItem> {
                    _statusItem,
                    new ToolStripSeparator(),
                    openItem,
                    scanItem,
                    pullItem,
                    syncItem
                };
                if (liveItem != null) menuList.Add(liveItem);
                menuList.Add(new ToolStripSeparator());
                menuList.Add(_startupItem);
                menuList.Add(exitItem);
                menu.Items.AddRange(menuList.ToArray());
                _tray.ContextMenuStrip = menu;

                _timer = new System.Windows.Forms.Timer();
                _timer.Interval = 5000;
                _timer.Tick += (s, e) => ThreadPool.QueueUserWorkItem(_ => SendHeartbeat());
                _timer.Start();

                ThreadPool.QueueUserWorkItem(_ => { Thread.Sleep(1500); SendHeartbeat(); });
                Application.Run();
            }
        }

        private static string ResolveNodeExe()
        {
            string localNode = Path.Combine(BaseDir, "node", "node.exe");
            if (File.Exists(localNode)) return localNode;
            string pf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
            if (File.Exists(pf)) return pf;
            string pf86 = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe");
            if (File.Exists(pf86)) return pf86;
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(';'))
            {
                if (string.IsNullOrWhiteSpace(dir)) continue;
                string cand = Path.Combine(dir.Trim(), "node.exe");
                if (File.Exists(cand)) return cand;
            }
            return "node.exe";
        }

        private static string ReadLivePageUrl()
        {
            try
            {
                string cfgPath = Path.Combine(BaseDir, "data", "config.json");
                if (!File.Exists(cfgPath)) return "";
                var obj = _json.Deserialize<Dictionary<string, object>>(File.ReadAllText(cfgPath, Encoding.UTF8));
                if (obj != null && obj.ContainsKey("livePageUrl") && obj["livePageUrl"] != null)
                    return Convert.ToString(obj["livePageUrl"]).Trim();
            }
            catch { }
            return "";
        }

        private static Icon CreateTrayIcon(bool active)
        {
            using (var bmp = new Bitmap(32, 32))
            using (var g = Graphics.FromImage(bmp))
            {
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.Clear(Color.Transparent);
                try
                {
                    using (var appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath))
                    {
                        if (appIcon != null)
                        {
                            using (var srcBmp = appIcon.ToBitmap())
                            {
                                g.DrawImage(srcBmp, 0, 0, 32, 32);
                            }
                        }
                    }
                }
                catch { }
                if (active)
                {
                    using (var dotBg = new SolidBrush(Color.FromArgb(11, 15, 23)))
                    using (var dotFg = new SolidBrush(Color.FromArgb(16, 185, 129)))
                    {
                        g.FillEllipse(dotBg, 19, 19, 12, 12);
                        g.FillEllipse(dotFg, 21, 21, 8, 8);
                    }
                }
                return Icon.FromHandle(bmp.GetHicon());
            }
        }

        private static bool IsPortOpen(int port)
        {
            try
            {
                using (var c = new TcpClient())
                {
                    var ar = c.BeginConnect("127.0.0.1", port, null, null);
                    bool ok = ar.AsyncWaitHandle.WaitOne(250);
                    if (ok) c.EndConnect(ar);
                    return ok;
                }
            }
            catch { return false; }
        }

        private static void EnsureNodeServer()
        {
            if (IsPortOpen(3847)) return;
            try
            {
                var psi = new ProcessStartInfo
                {
                    FileName = NodeExe,
                    Arguments = "server.mjs",
                    WorkingDirectory = BaseDir,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    WindowStyle = ProcessWindowStyle.Hidden
                };
                _nodeProcess = Process.Start(psi);
            }
            catch { }
        }

        private static Dictionary<string, object> ReadProcessInfo(Process proc)
        {
            try
            {
                string exePath = "";
                try { exePath = proc.MainModule != null ? proc.MainModule.FileName : ""; } catch { }
                string exeName = !string.IsNullOrEmpty(exePath) ? Path.GetFileName(exePath) : (proc.ProcessName + ".exe");
                return new Dictionary<string, object>
                {
                    { "exeName", exeName },
                    { "exePath", exePath },
                    { "title", proc.MainWindowTitle ?? "" }
                };
            }
            catch { return null; }
        }

        private static void SendHeartbeat()
        {
            if (Interlocked.Exchange(ref _busy, 1) == 1) return;
            try
            {
                if (!IsPortOpen(3847)) EnsureNodeServer();

                Dictionary<string, object> fgInfo = null;
                uint fgPid = 0;
                IntPtr fgHwnd = GetForegroundWindow();
                if (fgHwnd != IntPtr.Zero)
                {
                    GetWindowThreadProcessId(fgHwnd, out fgPid);
                    if (fgPid > 0)
                    {
                        try { fgInfo = ReadProcessInfo(Process.GetProcessById((int)fgPid)); } catch { }
                    }
                }

                var candidates = new List<Dictionary<string, object>>();
                foreach (var p in Process.GetProcesses())
                {
                    try
                    {
                        if (p.Id == fgPid) continue;
                        if (p.MainWindowHandle == IntPtr.Zero) continue;
                        var info = ReadProcessInfo(p);
                        if (info != null) candidates.Add(info);
                    }
                    catch { }
                    finally { try { p.Dispose(); } catch { } }
                }

                var payload = _json.Serialize(new Dictionary<string, object>
                {
                    { "foreground", fgInfo },
                    { "candidates", candidates }
                });

                var req = (HttpWebRequest)WebRequest.Create(ServerUrl + "/api/heartbeat");
                req.Method = "POST";
                req.ContentType = "application/json";
                req.Timeout = 2500;
                var bytes = Encoding.UTF8.GetBytes(payload);
                using (var s = req.GetRequestStream()) s.Write(bytes, 0, bytes.Length);

                using (var resp = (HttpWebResponse)req.GetResponse())
                using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    var obj = _json.Deserialize<Dictionary<string, object>>(sr.ReadToEnd());
                    object sessObj = null;
                    if (obj != null && obj.TryGetValue("activeSession", out sessObj) && sessObj is Dictionary<string, object>)
                    {
                        var sess = (Dictionary<string, object>)sessObj;
                        string title = Convert.ToString(sess["title"]);
                        double sec = Convert.ToDouble(sess["accumulatedSeconds"]);
                        string dur = sec < 60 ? ((int)sec + "s") : ((int)(sec / 60) + "m");
                        UpdateTrayUi(true, "Playing: " + title + " (" + dur + ")");
                    }
                    else
                    {
                        UpdateTrayUi(false, "Idle - Watching games");
                    }
                }
            }
            catch { }
            finally { Interlocked.Exchange(ref _busy, 0); }
        }

        private static void UpdateTrayUi(bool active, string text)
        {
            try
            {
                if (_tray == null) return;
                if (_tray.ContextMenuStrip != null && _tray.ContextMenuStrip.InvokeRequired)
                {
                    _tray.ContextMenuStrip.BeginInvoke(new Action(() => UpdateTrayUi(active, text)));
                    return;
                }
                string clipped = text.Length > 60 ? text.Substring(0, 57) + "..." : text;
                _tray.Text = clipped;
                _statusItem.Text = text;
                var oldIcon = _tray.Icon;
                _tray.Icon = CreateTrayIcon(active);
                if (oldIcon != null) oldIcon.Dispose();
            }
            catch { }
        }

        private static void TriggerPost(string endpoint, string label)
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(ServerUrl + endpoint);
                    req.Method = "POST";
                    req.ContentLength = 0;
                    req.Timeout = 15000;
                    using (var resp = (HttpWebResponse)req.GetResponse()) { }
                    _tray.ShowBalloonTip(2500, "GameTracker", label + " completed.", ToolTipIcon.Info);
                }
                catch (Exception ex)
                {
                    _tray.ShowBalloonTip(3000, "GameTracker", label + " failed: " + ex.Message, ToolTipIcon.Warning);
                }
            });
        }

        private static void OpenUrl(string url)
        {
            try { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); } catch { }
        }

        private static bool IsStartupEnabled()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, false))
                {
                    return key != null && key.GetValue(RunValueName) != null;
                }
            }
            catch { return false; }
        }

        private static void EnsureStartupEnabledDefault()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true))
                {
                    if (key != null && key.GetValue(RunValueName) == null)
                    {
                        key.SetValue(RunValueName, "\"" + Application.ExecutablePath + "\"");
                    }
                }
            }
            catch { }
        }

        private static void ToggleStartup()
        {
            try
            {
                using (var key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true))
                {
                    if (key == null) return;
                    if (IsStartupEnabled())
                    {
                        key.DeleteValue(RunValueName, false);
                        _startupItem.Checked = false;
                    }
                    else
                    {
                        key.SetValue(RunValueName, "\"" + Application.ExecutablePath + "\"");
                        _startupItem.Checked = true;
                    }
                }
            }
            catch { }
        }

        private static void ExitApp()
        {
            try { _timer.Stop(); } catch { }
            try { _tray.Visible = false; _tray.Dispose(); } catch { }
            try
            {
                if (_nodeProcess != null && !_nodeProcess.HasExited) _nodeProcess.Kill();
            }
            catch { }
            Application.Exit();
        }
    }
}
