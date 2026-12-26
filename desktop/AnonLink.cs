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
using Microsoft.Win32;

[assembly: AssemblyTitle("AnonLink")]
[assembly: AssemblyDescription("Private LAN group chat, notes, gallery, and unlimited file & folder transfer app")]
[assembly: AssemblyCompany("AnonLink")]
[assembly: AssemblyProduct("AnonLink Desktop")]
[assembly: AssemblyVersion("1.2.2.0")]
[assembly: AssemblyFileVersion("1.2.2.0")]

namespace AnonLinkDesktop
{
    internal static class NativeTaskbar
    {
        public const string AppUserModelId = "AnonLink.Desktop.App";

        private const int WM_SETICON = 0x0080;
        private static readonly IntPtr ICON_SMALL = IntPtr.Zero;
        private static readonly IntPtr ICON_BIG = new IntPtr(1);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        public static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
        private static extern uint ExtractIconEx(string lpszFile, int nIconIndex, out IntPtr phiconLarge, out IntPtr phiconSmall, uint nIcons);

        [DllImport("user32.dll")]
        private static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("user32.dll", CharSet = CharSet.Auto)]
        private static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        private delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool EnumWindows(EnumWindowsProc lpEnumFunc, IntPtr lParam);

        [DllImport("user32.dll")]
        private static extern bool IsWindowVisible(IntPtr hWnd);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetWindowText(IntPtr hWnd, StringBuilder lpString, int nMaxCount);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr hWnd, StringBuilder lpClassName, int nMaxCount);

        [DllImport("shell32.dll")]
        private static extern int SHGetPropertyStoreForWindow(IntPtr hwnd, ref Guid iid, [MarshalAs(UnmanagedType.Interface)] out IPropertyStore propertyStore);

        [DllImport("ole32.dll")]
        private static extern int PropVariantClear(ref PROPVARIANT pvar);

        [ComImport]
        [Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99")]
        [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPropertyStore
        {
            [PreserveSig] int GetCount(out uint cProps);
            [PreserveSig] int GetAt(uint iProp, out PROPERTYKEY pkey);
            [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT pv);
            [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT pv);
            [PreserveSig] int Commit();
        }

        [StructLayout(LayoutKind.Sequential, Pack = 4)]
        private struct PROPERTYKEY
        {
            public Guid fmtid;
            public uint pid;
            public PROPERTYKEY(Guid guid, uint id) { fmtid = guid; pid = id; }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct PROPVARIANT
        {
            public ushort vt;
            public ushort wReserved1;
            public ushort wReserved2;
            public ushort wReserved3;
            public IntPtr pwszVal;
            public IntPtr padding;
        }

        private static readonly Guid PKEY_AppUserModel_Guid = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3");
        private static PROPERTYKEY PKEY_RelaunchCommand = new PROPERTYKEY(PKEY_AppUserModel_Guid, 2);
        private static PROPERTYKEY PKEY_RelaunchIconResource = new PROPERTYKEY(PKEY_AppUserModel_Guid, 3);
        private static PROPERTYKEY PKEY_RelaunchDisplayNameResource = new PROPERTYKEY(PKEY_AppUserModel_Guid, 4);
        private static PROPERTYKEY PKEY_AppUserModelID = new PROPERTYKEY(PKEY_AppUserModel_Guid, 5);
        private const ushort VT_LPWSTR = 31;

        private static void SetStringProp(IPropertyStore store, ref PROPERTYKEY key, string value)
        {
            PROPVARIANT pv = new PROPVARIANT();
            pv.vt = VT_LPWSTR;
            pv.pwszVal = Marshal.StringToCoTaskMemUni(value);
            try
            {
                store.SetValue(ref key, ref pv);
            }
            finally
            {
                PropVariantClear(ref pv);
            }
        }

        private static IntPtr FindAnonLinkAppWindow()
        {
            IntPtr found = IntPtr.Zero;
            StringBuilder titleBuf = new StringBuilder(512);
            StringBuilder classBuf = new StringBuilder(256);

            EnumWindows((hwnd, lParam) =>
            {
                if (!IsWindowVisible(hwnd)) return true;
                titleBuf.Clear();
                GetWindowText(hwnd, titleBuf, titleBuf.Capacity);
                string title = titleBuf.ToString();
                if (title.IndexOf("AnonLink", StringComparison.OrdinalIgnoreCase) < 0) return true;

                classBuf.Clear();
                GetClassName(hwnd, classBuf, classBuf.Capacity);
                string cls = classBuf.ToString();
                if (cls.StartsWith("Chrome_WidgetWin", StringComparison.OrdinalIgnoreCase))
                {
                    found = hwnd;
                    return false;
                }
                return true;
            }, IntPtr.Zero);

            return found;
        }

        private static void ApplyToWindow(IntPtr hwnd, string exePath)
        {
            // 1. Set explicit AppUserModelID + Relaunch metadata so Windows ungroups from Edge/Chrome
            try
            {
                Guid iid = new Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99");
                IPropertyStore store;
                if (SHGetPropertyStoreForWindow(hwnd, ref iid, out store) == 0 && store != null)
                {
                    SetStringProp(store, ref PKEY_AppUserModelID, AppUserModelId);
                    SetStringProp(store, ref PKEY_RelaunchCommand, "\"" + exePath + "\"");
                    SetStringProp(store, ref PKEY_RelaunchIconResource, exePath + ",0");
                    SetStringProp(store, ref PKEY_RelaunchDisplayNameResource, "AnonLink");
                    store.Commit();
                    Marshal.ReleaseComObject(store);
                }
            }
            catch { }

            // 2. Replace window small & big icon handles with AnonLink.exe's embedded icon
            try
            {
                IntPtr hLarge = IntPtr.Zero;
                IntPtr hSmall = IntPtr.Zero;
                ExtractIconEx(exePath, 0, out hLarge, out hSmall, 1);
                if (hLarge != IntPtr.Zero) SendMessage(hwnd, WM_SETICON, ICON_BIG, hLarge);
                if (hSmall != IntPtr.Zero) SendMessage(hwnd, WM_SETICON, ICON_SMALL, hSmall);
            }
            catch { }
        }

        public static void ApplyIconAsync(string exePath)
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                try
                {
                    IntPtr hwnd = IntPtr.Zero;
                    for (int i = 0; i < 40; i++)
                    {
                        hwnd = FindAnonLinkAppWindow();
                        if (hwnd != IntPtr.Zero) break;
                        Thread.Sleep(150);
                    }
                    if (hwnd == IntPtr.Zero) return;
                    ApplyToWindow(hwnd, exePath);
                    // Re-apply after Chromium finishes painting the favicon/title
                    Thread.Sleep(1500);
                    ApplyToWindow(hwnd, exePath);
                    Thread.Sleep(2500);
                    ApplyToWindow(hwnd, exePath);
                }
                catch { }
            });
        }
    }
    static class Program
    {
        private const string MutexName = @"Local\AnonLinkDesktopApp_8787";
        private const int ServerPort = 8787;

        [STAThread]
        static void Main(string[] args)
        {
            try { NativeTaskbar.SetCurrentProcessExplicitAppUserModelID(NativeTaskbar.AppUserModelId); } catch { }

            bool backgroundMode = false;
            bool openOnly = false;
            foreach (string arg in args)
            {
                if (string.Equals(arg, "--background", StringComparison.OrdinalIgnoreCase)) backgroundMode = true;
                if (string.Equals(arg, "--open", StringComparison.OrdinalIgnoreCase)) openOnly = true;
            }

            string projectRoot = FindProjectRoot();
            if (openOnly)
            {
                OpenAppWindow("http://localhost:" + ServerPort);
                return;
            }

            bool createdNew;
            using (Mutex mutex = new Mutex(true, MutexName, out createdNew))
            {
                if (!createdNew)
                {
                    // Already running in System Tray — just open the desktop window
                    if (!backgroundMode) OpenAppWindow("http://localhost:" + ServerPort);
                    return;
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new AnonLinkTrayContext(projectRoot, backgroundMode));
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

        public static void OpenAppWindow(string url)
        {
            string profileDir = Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "AnonLink",
                "DesktopProfile"
            );
            try { Directory.CreateDirectory(profileDir); } catch { }

            string[] browserCandidates = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Google\Chrome\Application\chrome.exe")
            };

            foreach (string browser in browserCandidates)
            {
                if (File.Exists(browser))
                {
                    try
                    {
                        ProcessStartInfo psi = new ProcessStartInfo
                        {
                            FileName = browser,
                            Arguments = string.Format(
                                "--app=\"{0}\" --user-data-dir=\"{1}\" --window-size=1240,820 --disable-features=Translate",
                                url,
                                profileDir
                            ),
                            UseShellExecute = false
                        };
                        Process.Start(psi);
                        NativeTaskbar.ApplyIconAsync(Application.ExecutablePath);
                        return;
                    }
                    catch { }
                }
            }

            try
            {
                Process.Start(new ProcessStartInfo { FileName = url, UseShellExecute = true });
            }
            catch { }
        }
    }

    sealed class AnonLinkTrayContext : ApplicationContext
    {
        private const int ServerPort = 8787;
        private const string RunKeyPath = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string RunValueName = "AnonLink";

        private readonly string projectRoot;
        private readonly NotifyIcon trayIcon;
        private readonly ToolStripMenuItem copyUrlItem;
        private readonly ToolStripMenuItem startupItem;
        private readonly ToolStripMenuItem statusItem;

        private Process serverProcess;
        private bool managedServer;
        private string primaryLanUrl = "http://localhost:" + ServerPort;
        private string groupName = "AnonLink";

        public AnonLinkTrayContext(string root, bool backgroundMode)
        {
            projectRoot = root;

            Icon appIcon = null;
            try { appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            if (appIcon == null) appIcon = SystemIcons.Application;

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

            ThreadPool.QueueUserWorkItem(_ => BootAndLaunch(!backgroundMode));
        }

        private void BootAndLaunch(bool openWindow)
        {
            bool ready = EnsureServerRunning();
            if (ready)
            {
                RefreshServerInfo();
                if (openWindow) Program.OpenAppWindow("http://localhost:" + ServerPort);
                trayIcon.ShowBalloonTip(
                    3500,
                    groupName + " is running",
                    "Clients can join at: " + primaryLanUrl,
                    ToolTipIcon.Info
                );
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
            catch
            {
                return false;
            }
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
            ThreadPool.QueueUserWorkItem(_ =>
            {
                if (EnsureServerRunning())
                {
                    RefreshServerInfo();
                    Program.OpenAppWindow("http://localhost:" + ServerPort);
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
                        string val = "\"" + Application.ExecutablePath + "\" --background";
                        key.SetValue(RunValueName, val);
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
                    trayIcon.ShowBalloonTip(2500, "Server restarted", primaryLanUrl, ToolTipIcon.Info);
                }
            });
        }

        private void StopManagedServer()
        {
            if (managedServer && serverProcess != null)
            {
                try
                {
                    if (!serverProcess.HasExited) serverProcess.Kill();
                }
                catch { }
                serverProcess = null;
                managedServer = false;
            }
        }

        private void OnQuit()
        {
            StopManagedServer();
            trayIcon.Visible = false;
            trayIcon.Dispose();
            ExitThread();
        }
    }
}
