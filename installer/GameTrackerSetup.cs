using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("GameTracker Setup")]
[assembly: AssemblyDescription("Open-source GameTracker installer for Windows")]
[assembly: AssemblyCompany("revws Open Source")]
[assembly: AssemblyProduct("GameTracker")]
[assembly: AssemblyCopyright("MIT License - https://github.com/revws/GameTracker")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]
[assembly: ComVisible(false)]

namespace GameTrackerSetup
{
    public class SetupForm : Form
    {
        private ProgressBar _bar;
        private Label _status;
        private Button _installBtn;
        private CheckBox _desktopChk;
        private CheckBox _startupChk;
        private CheckBox _launchChk;
        private bool _installing = false;

        private const string NodeZipUrl = "https://nodejs.org/dist/v24.19.0/node-v24.19.0-win-x64.zip";

        [STAThread]
        public static void Main(string[] args)
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            bool silent = args.Length > 0 && (args[0] == "/S" || args[0] == "--silent");
            Application.Run(new SetupForm(silent));
        }

        public SetupForm(bool silent)
        {
            Text = "GameTracker Setup v1.1.0";
            Size = new Size(520, 348);
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(11, 15, 23);
            ForeColor = Color.FromArgb(241, 245, 249);
            Font = new Font("Segoe UI", 9.5f);
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            var title = new Label
            {
                Text = "GameTracker for Windows (v1.1.0)",
                Font = new Font("Segoe UI", 14f, FontStyle.Bold),
                ForeColor = Color.FromArgb(124, 196, 250),
                Location = new Point(24, 20),
                AutoSize = true
            };

            var sub = new Label
            {
                Text = "Automatic PC gameplay tracker, library scanner, and 2-way vault dashboard.\r\nInstalls cleanly to %LOCALAPPDATA%\\Programs\\GameTracker (no admin needed).",
                ForeColor = Color.FromArgb(148, 163, 184),
                Location = new Point(24, 54),
                Size = new Size(460, 40)
            };

            _desktopChk = new CheckBox
            {
                Text = "Create Desktop & Start Menu shortcuts",
                Checked = true,
                Location = new Point(26, 104),
                AutoSize = true
            };

            _startupChk = new CheckBox
            {
                Text = "Start GameTracker automatically when Windows starts (optional)",
                Checked = true,
                Location = new Point(26, 130),
                AutoSize = true
            };

            _launchChk = new CheckBox
            {
                Text = "Launch GameTracker & open Dashboard right after install",
                Checked = true,
                Location = new Point(26, 156),
                AutoSize = true
            };

            _bar = new ProgressBar
            {
                Location = new Point(24, 194),
                Size = new Size(454, 22),
                Minimum = 0,
                Maximum = 100,
                Value = 0
            };

            _status = new Label
            {
                Text = "Ready to install.",
                ForeColor = Color.FromArgb(110, 231, 183),
                Location = new Point(24, 224),
                Size = new Size(454, 22)
            };

            _installBtn = new Button
            {
                Text = "Install & Launch",
                BackColor = Color.FromArgb(59, 149, 227),
                ForeColor = Color.White,
                FlatStyle = FlatStyle.Flat,
                Font = new Font("Segoe UI", 9.5f, FontStyle.Bold),
                Location = new Point(338, 256),
                Size = new Size(140, 34),
                Cursor = Cursors.Hand
            };
            _installBtn.FlatAppearance.BorderSize = 0;
            _installBtn.Click += (s, e) => BeginInstall();

            Controls.AddRange(new Control[] { title, sub, _desktopChk, _startupChk, _launchChk, _bar, _status, _installBtn });

            if (silent)
            {
                Shown += (s, e) => BeginInstall();
            }
        }

        private void SetProgress(int pct, string msg)
        {
            if (InvokeRequired)
            {
                Invoke(new Action(() => SetProgress(pct, msg)));
                return;
            }
            _bar.Value = Math.Max(0, Math.Min(100, pct));
            _status.Text = msg;
        }

        private static string FindSystemNode()
        {
            string pf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
            if (File.Exists(pf)) return pf;
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(';'))
            {
                if (string.IsNullOrWhiteSpace(dir)) continue;
                string cand = Path.Combine(dir.Trim(), "node.exe");
                if (File.Exists(cand)) return cand;
            }
            return null;
        }

        private void BeginInstall()
        {
            if (_installing) return;
            _installing = true;
            _installBtn.Enabled = false;

            new Thread(() =>
            {
                try
                {
                    string installDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "GameTracker");
                    Directory.CreateDirectory(installDir);

                    SetProgress(10, "Stopping running GameTracker processes...");
                    foreach (var p in Process.GetProcessesByName("GameTrackerTray"))
                    {
                        try { p.Kill(); p.WaitForExit(2000); } catch { }
                    }

                    SetProgress(25, "Extracting GameTracker application files...");
                    string zipTmp = Path.Combine(Path.GetTempPath(), "GameTrackerBundle_" + Guid.NewGuid().ToString("N") + ".zip");
                    try
                    {
                        using (var res = Assembly.GetExecutingAssembly().GetManifestResourceStream("GameTrackerBundle.zip"))
                        {
                            if (res == null) throw new Exception("Embedded application bundle not found.");
                            using (var fs = File.Create(zipTmp)) res.CopyTo(fs);
                        }
                        using (var archive = ZipFile.OpenRead(zipTmp))
                        {
                            foreach (var entry in archive.Entries)
                            {
                                if (string.IsNullOrEmpty(entry.Name)) continue;
                                string destPath = Path.GetFullPath(Path.Combine(installDir, entry.FullName));
                                if (!destPath.StartsWith(installDir, StringComparison.OrdinalIgnoreCase)) continue;
                                Directory.CreateDirectory(Path.GetDirectoryName(destPath));
                                entry.ExtractToFile(destPath, true);
                            }
                        }
                    }
                    finally
                    {
                        try { if (File.Exists(zipTmp)) File.Delete(zipTmp); } catch { }
                    }

                    string bundledNode = Path.Combine(installDir, "node", "node.exe");
                    if (FindSystemNode() == null && !File.Exists(bundledNode))
                    {
                        SetProgress(48, "Node.js not found - downloading portable runtime...");
                        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
                        string nodeZip = Path.Combine(Path.GetTempPath(), "node_portable_" + Guid.NewGuid().ToString("N") + ".zip");
                        try
                        {
                            using (var wc = new WebClient())
                            {
                                wc.Headers.Add("User-Agent", "GameTrackerSetup");
                                wc.DownloadFile(NodeZipUrl, nodeZip);
                            }
                            SetProgress(72, "Extracting portable Node.js runtime...");
                            string nodeDir = Path.Combine(installDir, "node");
                            Directory.CreateDirectory(nodeDir);
                            using (var nz = ZipFile.OpenRead(nodeZip))
                            {
                                foreach (var entry in nz.Entries)
                                {
                                    if (entry.Name.Equals("node.exe", StringComparison.OrdinalIgnoreCase))
                                    {
                                        entry.ExtractToFile(bundledNode, true);
                                        break;
                                    }
                                }
                            }
                        }
                        finally
                        {
                            try { if (File.Exists(nodeZip)) File.Delete(nodeZip); } catch { }
                        }
                    }

                    if (_desktopChk.Checked)
                    {
                        SetProgress(88, "Creating Desktop & Start Menu shortcuts...");
                        string trayExe = Path.Combine(installDir, "GameTrackerTray.exe");
                        string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "GameTracker.lnk");
                        string startMenuLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "GameTracker.lnk");
                        CreateShortcut(desktopLnk, trayExe, installDir, "GameTracker Auto Gameplay Tracker");
                        CreateShortcut(startMenuLnk, trayExe, installDir, "GameTracker Auto Gameplay Tracker");
                    }

                    if (_startupChk.Checked)
                    {
                        string trayExe = Path.Combine(installDir, "GameTrackerTray.exe");
                        try
                        {
                            using (var key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run", true))
                            {
                                if (key != null) key.SetValue("GameTracker", "\"" + trayExe + "\"");
                            }
                        }
                        catch { }
                    }

                    if (_launchChk.Checked)
                    {
                        SetProgress(95, "Launching GameTracker...");
                        string trayExe = Path.Combine(installDir, "GameTrackerTray.exe");
                        Process.Start(new ProcessStartInfo { FileName = trayExe, WorkingDirectory = installDir, UseShellExecute = true });
                        Thread.Sleep(1500);
                        Process.Start(new ProcessStartInfo { FileName = "http://127.0.0.1:3847/", UseShellExecute = true });
                    }

                    SetProgress(100, "Installed successfully to " + installDir);
                    Invoke(new Action(() =>
                    {
                        MessageBox.Show("GameTracker v1.1.0 is installed and running in your system tray!\nDashboard: http://127.0.0.1:3847/", "GameTracker Installed", MessageBoxButtons.OK, MessageBoxIcon.Information);
                        Close();
                    }));
                }
                catch (Exception ex)
                {
                    Invoke(new Action(() =>
                    {
                        _status.ForeColor = Color.FromArgb(252, 165, 165);
                        _status.Text = "Error: " + ex.Message;
                        _installBtn.Enabled = true;
                        _installing = false;
                        MessageBox.Show("Installation failed: " + ex.Message, "GameTracker Setup Error", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    }));
                }
            }) { IsBackground = true }.Start();
        }

        private static void CreateShortcut(string shortcutPath, string targetPath, string workDir, string description)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            if (shellType == null) return;
            object shell = Activator.CreateInstance(shellType);
            try
            {
                object lnk = shellType.InvokeMember("CreateShortcut", BindingFlags.InvokeMethod, null, shell, new object[] { shortcutPath });
                Type lnkType = lnk.GetType();
                lnkType.InvokeMember("TargetPath", BindingFlags.SetProperty, null, lnk, new object[] { targetPath });
                lnkType.InvokeMember("WorkingDirectory", BindingFlags.SetProperty, null, lnk, new object[] { workDir });
                lnkType.InvokeMember("Description", BindingFlags.SetProperty, null, lnk, new object[] { description });
                lnkType.InvokeMember("IconLocation", BindingFlags.SetProperty, null, lnk, new object[] { targetPath + ",0" });
                lnkType.InvokeMember("Save", BindingFlags.InvokeMethod, null, lnk, null);
            }
            finally
            {
                try { System.Runtime.InteropServices.Marshal.FinalReleaseComObject(shell); } catch { }
            }
        }
    }
}
