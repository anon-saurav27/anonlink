using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Microsoft.Win32;

[assembly: AssemblyTitle("AnonLink")]
[assembly: AssemblyDescription("Private LAN group chat, notes, gallery, and unlimited file & folder transfer app")]
[assembly: AssemblyCompany("AnonLink")]
[assembly: AssemblyProduct("AnonLink Desktop")]
[assembly: AssemblyVersion("1.3.0.0")]
[assembly: AssemblyFileVersion("1.3.0.0")]

namespace AnonLinkDesktop
{
    internal static class NativeWin32
    {
        public const string AppUserModelId = "AnonLink.Desktop.App";
        public static readonly IntPtr HWND_BROADCAST = new IntPtr(0xffff);
        public static uint WM_ANONLINK_SHOW;

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

        [DllImport("user32.dll")]
        public static extern bool SetProcessDpiAwarenessContext(IntPtr dpiContext);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        public static extern uint RegisterWindowMessage(string lpString);

        [DllImport("user32.dll")]
        public static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);

        [DllImport("dwmapi.dll")]
        public static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        public static void ApplyDarkTitleBar(IntPtr hwnd)
        {
            try
            {
                bool isDark = false;
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", false))
                {
                    if (key != null)
                    {
                        object v = key.GetValue("AppsUseLightTheme");
                        if (v is int && (int)v == 0) isDark = true;
                    }
                }
                int val = isDark ? 1 : 0;
                DwmSetWindowAttribute(hwnd, 20, ref val, sizeof(int));
            }
            catch { }
        }
    }

    static class Program
    {
        private const string MutexName = @"Local\AnonLinkDesktopApp_8787";

        [STAThread]
        static void Main(string[] args)
        {
            try { NativeWin32.SetProcessDpiAwarenessContext(new IntPtr(-4)); } catch { }
            try { NativeWin32.SetCurrentProcessExplicitAppUserModelID(NativeWin32.AppUserModelId); } catch { }
            NativeWin32.WM_ANONLINK_SHOW = NativeWin32.RegisterWindowMessage("ANONLINK_SHOW_WINDOW");

            bool backgroundMode = false;
            foreach (string arg in args)
            {
                if (string.Equals(arg, "--background", StringComparison.OrdinalIgnoreCase)) backgroundMode = true;
            }

            string projectRoot = FindProjectRoot();
            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    if (!backgroundMode && NativeWin32.WM_ANONLINK_SHOW != 0)
                    {
                        NativeWin32.PostMessage(NativeWin32.HWND_BROADCAST, NativeWin32.WM_ANONLINK_SHOW, IntPtr.Zero, IntPtr.Zero);
                    }
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new AnonLinkAppContext(projectRoot, backgroundMode));
            }
        }

        public static string FindProjectRoot()
        {
            string exeDir = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\', '/');
            string[] candidates = new[]
            {
                exeDir,
                Path.GetFullPath(Path.Combine(exeDir, "..")),
                Environment.CurrentDirectory
            };
            foreach (string c in candidates)
            {
                if (File.Exists(Path.Combine(c, "server", "server.js"))) return c;
            }
            return exeDir;
        }

        public static string FindNodeExecutable()
        {
            string pathEnv = Environment.GetEnvironmentVariable("PATH") ?? "";
            foreach (string dir in pathEnv.Split(';'))
            {
                if (string.IsNullOrWhiteSpace(dir)) continue;
                try
                {
                    string candidate = Path.Combine(dir.Trim(), "node.exe");
                    if (File.Exists(candidate)) return candidate;
                }
                catch { }
            }
            string pf = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe");
            if (File.Exists(pf)) return pf;
            string pfx86 = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe");
            if (File.Exists(pfx86)) return pfx86;
            return null;
        }
    }

    sealed class MainForm : Form
    {
        private readonly WebView2 webView;
        private readonly Label loadingLabel;
        private readonly string targetUrl;
        private readonly Action onHideToTray;
        private bool webViewInitialized;
        public bool AllowRealClose { get; set; }

        public MainForm(Icon appIcon, string url, Action hideCallback)
        {
            targetUrl = url;
            onHideToTray = hideCallback;

            Text = "AnonLink";
            Icon = appIcon;
            Size = new Size(1240, 820);
            MinimumSize = new Size(420, 560);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(15, 18, 22);

            loadingLabel = new Label
            {
                Text = "Starting AnonLink server…",
                ForeColor = Color.FromArgb(238, 242, 247),
                BackColor = Color.FromArgb(15, 18, 22),
                Font = new Font("Segoe UI", 12f, FontStyle.Regular),
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleCenter
            };

            webView = new WebView2
            {
                Dock = DockStyle.Fill,
                Visible = false,
                DefaultBackgroundColor = Color.FromArgb(15, 18, 22)
            };

            Controls.Add(webView);
            Controls.Add(loadingLabel);
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            NativeWin32.ApplyDarkTitleBar(Handle);
        }

        protected override void WndProc(ref Message m)
        {
            if (NativeWin32.WM_ANONLINK_SHOW != 0 && m.Msg == NativeWin32.WM_ANONLINK_SHOW)
            {
                ShowAndActivate();
                return;
            }
            base.WndProc(ref m);
        }

        public void ShowAndActivate()
        {
            if (!Visible) Show();
            if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal;
            Activate();
            BringToFront();
        }

        public async void EnsureWebViewLoaded()
        {
            if (InvokeRequired)
            {
                BeginInvoke(new Action(EnsureWebViewLoaded));
                return;
            }

            if (webViewInitialized)
            {
                try { webView.CoreWebView2.Reload(); } catch { }
                return;
            }

            try
            {
                string userData = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "AnonLink",
                    "WebView2Data"
                );
                Directory.CreateDirectory(userData);
                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, userData);
                await webView.EnsureCoreWebView2Async(env);

                webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                webView.CoreWebView2.Settings.AreDevToolsEnabled = true;

                // Open external links clicked in chat inside default browser
                webView.CoreWebView2.NewWindowRequested += (s, args) =>
                {
                    try
                    {
                        string uri = args.Uri ?? "";
                        if (uri.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                            uri.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                        {
                            args.Handled = true;
                            Process.Start(new ProcessStartInfo { FileName = uri, UseShellExecute = true });
                        }
                    }
                    catch { }
                };

                webView.CoreWebView2.NavigationCompleted += (s, args) =>
                {
                    loadingLabel.Visible = false;
                    webView.Visible = true;
                };

                webViewInitialized = true;
                webView.CoreWebView2.Navigate(targetUrl);
            }
            catch (Exception ex)
            {
                loadingLabel.Text = "Could not load embedded WebView2:\n" + ex.Message + "\n\nOpen " + targetUrl + " in your browser.";
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!AllowRealClose && e.CloseReason == CloseReason.UserClosing)
            {
                e.Cancel = true;
                Hide();
                if (onHideToTray != null) onHideToTray();
                return;
            }
            base.OnFormClosing(e);
        }
    }

    sealed class AnonLinkAppContext : ApplicationContext
    {
        private const int ServerPort = 8787;
        private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunValueName = "AnonLink";

        private readonly string projectRoot;
        private readonly Icon appIcon;
        private readonly NotifyIcon trayIcon;
        private readonly ToolStripMenuItem copyUrlItem;
        private readonly ToolStripMenuItem startupItem;
        private readonly ToolStripMenuItem statusItem;
        private readonly MainForm mainForm;

        private Process serverProcess;
        private bool managedServer;
        private bool shownTrayHint;
        private string primaryLanUrl = "http://localhost:" + ServerPort;
        private string groupName = "AnonLink";

        public AnonLinkAppContext(string root, bool backgroundMode)
        {
            projectRoot = root;

            Icon extracted = null;
            try { extracted = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            appIcon = extracted ?? SystemIcons.Application;

            mainForm = new MainForm(appIcon, "http://localhost:" + ServerPort, () =>
            {
                if (!shownTrayHint)
                {
                    shownTrayHint = true;
                    trayIcon.ShowBalloonTip(2500, "AnonLink is still running", "Minimized to System Tray so LAN clients stay connected.", ToolTipIcon.Info);
                }
            });

            ContextMenuStrip menu = new ContextMenuStrip();

            ToolStripMenuItem openItem = new ToolStripMenuItem("Open AnonLink", null, (s, e) => OnOpen());
            openItem.Font = new Font(openItem.Font, FontStyle.Bold);
            menu.Items.Add(openItem);

            statusItem = new ToolStripMenuItem("Server: Starting...");
            statusItem.Enabled = false;
            menu.Items.Add(statusItem);

            copyUrlItem = new ToolStripMenuItem("Copy LAN URL", null, (s, e) => OnCopyLanUrl());
            menu.Items.Add(copyUrlItem);

            ToolStripMenuItem openDataItem = new ToolStripMenuItem("Open Storage Folder (AnonLink-Data)", null, (s, e) => OnOpenStorage());
            menu.Items.Add(openDataItem);

            menu.Items.Add(new ToolStripSeparator());

            startupItem = new ToolStripMenuItem("Start with Windows", null, (s, e) => OnToggleStartup());
            startupItem.Checked = IsStartupEnabled();
            menu.Items.Add(startupItem);

            ToolStripMenuItem shortcutsItem = new ToolStripMenuItem("Create Desktop & Start Menu Shortcuts", null, (s, e) => OnCreateShortcuts());
            menu.Items.Add(shortcutsItem);

            ToolStripMenuItem restartItem = new ToolStripMenuItem("Restart Server", null, (s, e) => OnRestartServer());
            menu.Items.Add(restartItem);

            menu.Items.Add(new ToolStripSeparator());

            ToolStripMenuItem quitItem = new ToolStripMenuItem("Quit AnonLink", null, (s, e) => OnQuit());
            menu.Items.Add(quitItem);

            trayIcon = new NotifyIcon
            {
                Icon = appIcon,
                Text = "AnonLink LAN Server",
                ContextMenuStrip = menu,
                Visible = true
            };
            trayIcon.DoubleClick += (s, e) => OnOpen();

            if (!backgroundMode)
            {
                mainForm.ShowAndActivate();
            }

            ThreadPool.QueueUserWorkItem(_ => BootAndLoad());
        }

        private void BootAndLoad()
        {
            bool ready = EnsureServerRunning();
            if (ready)
            {
                RefreshServerInfo();
                mainForm.EnsureWebViewLoaded();
                trayIcon.ShowBalloonTip(3000, groupName + " is running", "Clients join at: " + primaryLanUrl, ToolTipIcon.Info);
            }
            else
            {
                UpdateStatus("Server: Not running", "Copy LAN URL");
            }
        }

        private bool IsPortListening(int port)
        {
            try
            {
                using (TcpClient tcp = new TcpClient())
                {
                    IAsyncResult ar = tcp.BeginConnect("127.0.0.1", port, null, null);
                    bool ok = ar.AsyncWaitHandle.WaitOne(250);
                    if (!ok) return false;
                    tcp.EndConnect(ar);
                    return true;
                }
            }
            catch { return false; }
        }

        private bool EnsureServerRunning()
        {
            if (IsPortListening(ServerPort))
            {
                managedServer = false;
                return true;
            }

            string serverScript = Path.Combine(projectRoot, "server", "server.js");
            if (!File.Exists(serverScript))
            {
                MessageBox.Show(
                    "Could not find server\\server.js.\nKeep AnonLink.exe inside the AnonLink folder (or dist\\ subfolder).",
                    "AnonLink",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return false;
            }

            string nodeExe = Program.FindNodeExecutable();
            if (nodeExe == null)
            {
                MessageBox.Show(
                    "Node.js 18+ is required to host the AnonLink PC Server.\nInstall it from https://nodejs.org/ and relaunch AnonLink.",
                    "AnonLink — Node.js Required",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                return false;
            }

            try
            {
                ProcessStartInfo psi = new ProcessStartInfo
                {
                    FileName = nodeExe,
                    Arguments = "\"" + serverScript + "\"",
                    WorkingDirectory = projectRoot,
                    CreateNoWindow = true,
                    UseShellExecute = false,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true
                };
                Process p = new Process { StartInfo = psi };
                p.OutputDataReceived += (s, e) => { };
                p.ErrorDataReceived += (s, e) => { };
                p.Start();
                p.BeginOutputReadLine();
                p.BeginErrorReadLine();
                serverProcess = p;
                managedServer = true;

                for (int i = 0; i < 40; i++)
                {
                    if (IsPortListening(ServerPort)) return true;
                    Thread.Sleep(150);
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("Failed to start AnonLink server:\n" + ex.Message, "AnonLink", MessageBoxButtons.OK, MessageBoxIcon.Error);
            }
            return false;
        }

        private void RefreshServerInfo()
        {
            try
            {
                HttpWebRequest req = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + ServerPort + "/api/info");
                req.Timeout = 1500;
                using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                using (StreamReader reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                {
                    string json = reader.ReadToEnd();
                    JavaScriptSerializer ser = new JavaScriptSerializer();
                    Dictionary<string, object> dict = ser.Deserialize<Dictionary<string, object>>(json);
                    if (dict != null)
                    {
                        if (dict.ContainsKey("primaryUrl") && dict["primaryUrl"] != null)
                            primaryLanUrl = dict["primaryUrl"].ToString();
                        if (dict.ContainsKey("groupName") && dict["groupName"] != null)
                            groupName = dict["groupName"].ToString();
                    }
                }
                UpdateStatus("Server: " + primaryLanUrl.Replace("http://", ""), "Copy LAN URL (" + primaryLanUrl.Replace("http://", "") + ")");
            }
            catch
            {
                UpdateStatus("Server: Running on port " + ServerPort, "Copy LAN URL");
            }
        }

        private void UpdateStatus(string statusText, string copyText)
        {
            try
            {
                if (trayIcon.ContextMenuStrip != null && trayIcon.ContextMenuStrip.InvokeRequired)
                {
                    trayIcon.ContextMenuStrip.BeginInvoke(new Action(() =>
                    {
                        statusItem.Text = statusText;
                        copyUrlItem.Text = copyText;
                        string tip = "AnonLink — " + primaryLanUrl.Replace("http://", "");
                        trayIcon.Text = tip.Length > 63 ? tip.Substring(0, 63) : tip;
                    }));
                }
                else
                {
                    statusItem.Text = statusText;
                    copyUrlItem.Text = copyText;
                }
            }
            catch { }
        }

        private void OnOpen()
        {
            mainForm.ShowAndActivate();
            ThreadPool.QueueUserWorkItem(_ =>
            {
                if (EnsureServerRunning())
                {
                    RefreshServerInfo();
                    mainForm.EnsureWebViewLoaded();
                }
            });
        }

        private void OnCopyLanUrl()
        {
            try
            {
                RefreshServerInfo();
                Clipboard.SetText(primaryLanUrl);
                trayIcon.ShowBalloonTip(2000, "LAN link copied", primaryLanUrl, ToolTipIcon.Info);
            }
            catch { }
        }

        private void OnOpenStorage()
        {
            string dataDir = Path.Combine(projectRoot, "AnonLink-Data");
            try
            {
                Directory.CreateDirectory(dataDir);
                Process.Start(new ProcessStartInfo { FileName = dataDir, UseShellExecute = true });
            }
            catch { }
        }

        private bool IsStartupEnabled()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, false))
                {
                    return key != null && key.GetValue(RunValueName) != null;
                }
            }
            catch { return false; }
        }

        private void OnToggleStartup()
        {
            try
            {
                using (RegistryKey key = Registry.CurrentUser.OpenSubKey(RunKeyPath, true))
                {
                    if (key == null) return;
                    if (IsStartupEnabled())
                    {
                        key.DeleteValue(RunValueName, false);
                        startupItem.Checked = false;
                        trayIcon.ShowBalloonTip(2000, "AnonLink", "Removed from Windows startup.", ToolTipIcon.Info);
                    }
                    else
                    {
                        key.SetValue(RunValueName, "\"" + Application.ExecutablePath + "\" --background");
                        startupItem.Checked = true;
                        trayIcon.ShowBalloonTip(2000, "AnonLink", "Will start silently in tray when Windows boots.", ToolTipIcon.Info);
                    }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("Could not update startup setting:\n" + ex.Message, "AnonLink", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private void OnCreateShortcuts()
        {
            try
            {
                string desktopLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "AnonLink.lnk");
                string startMenuLnk = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "AnonLink.lnk");
                CreateShortcut(desktopLnk);
                CreateShortcut(startMenuLnk);
                trayIcon.ShowBalloonTip(3000, "Shortcuts created", "Added AnonLink to Desktop and Start Menu.", ToolTipIcon.Info);
            }
            catch (Exception ex)
            {
                MessageBox.Show("Failed to create shortcuts:\n" + ex.Message, "AnonLink", MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
        }

        private void CreateShortcut(string shortcutPath)
        {
            Type shellType = Type.GetTypeFromProgID("WScript.Shell");
            dynamic shell = Activator.CreateInstance(shellType);
            dynamic link = shell.CreateShortcut(shortcutPath);
            link.TargetPath = Application.ExecutablePath;
            link.WorkingDirectory = Path.GetDirectoryName(Application.ExecutablePath);
            link.IconLocation = Application.ExecutablePath + ",0";
            link.Description = "AnonLink — Private LAN Chat, Gallery & Files";
            link.Save();
        }

        private void OnRestartServer()
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                StopManagedServer();
                Thread.Sleep(300);
                if (EnsureServerRunning())
                {
                    RefreshServerInfo();
                    mainForm.EnsureWebViewLoaded();
                    trayIcon.ShowBalloonTip(2500, "Server restarted", primaryLanUrl, ToolTipIcon.Info);
                }
            });
        }

        private void StopManagedServer()
        {
            if (managedServer && serverProcess != null)
            {
                try { if (!serverProcess.HasExited) serverProcess.Kill(); } catch { }
                serverProcess = null;
                managedServer = false;
            }
        }

        private void OnQuit()
        {
            StopManagedServer();
            mainForm.AllowRealClose = true;
            mainForm.Close();
            trayIcon.Visible = false;
            trayIcon.Dispose();
            ExitThread();
        }
    }
}
