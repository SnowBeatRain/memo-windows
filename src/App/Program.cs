using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("备忘录")]
[assembly: AssemblyProduct("备忘录")]
[assembly: AssemblyCompany("Local Memo")]

namespace MemoV2
{
    static class Program
    {
        public const string AppTitle = "备忘录";
        public const string RegKeyPath = @"Software\KeleMemoApp";
        public const int WM_SHOWMAIN = 0x0400 + 101;

        [DllImport("user32.dll")]
        static extern bool SetProcessDPIAware();

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern bool SetDllDirectory(string lpPathName);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern IntPtr FindWindow(string lpClassName, string lpWindowName);

        [DllImport("user32.dll")]
        static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);

        [DllImport("user32.dll")]
        static extern bool IsIconic(IntPtr hWnd);

        [DllImport("user32.dll")]
        static extern bool SetForegroundWindow(IntPtr hWnd);

        [DllImport("user32.dll")]
        static extern bool PostMessage(IntPtr hWnd, int Msg, IntPtr wParam, IntPtr lParam);

        static string BaseDir;
        static string AppBinDir;

        [STAThread]
        static void Main(string[] args)
        {
            bool createdNew;
            using (Mutex mutex = new Mutex(true, "Local\\KeleMemoApp_SingleInstance", out createdNew))
            {
                if (!createdNew)
                {
                    IntPtr h = FindWindow(null, AppTitle);
                    if (h != IntPtr.Zero)
                    {
                        PostMessage(h, WM_SHOWMAIN, IntPtr.Zero, IntPtr.Zero);
                        if (IsIconic(h)) ShowWindow(h, 9);
                        SetForegroundWindow(h);
                    }
                    return;
                }

                BaseDir = NormalizeDir(AppDomain.CurrentDomain.BaseDirectory);
                AppBinDir = Path.Combine(BaseDir, "app");
                if (Directory.Exists(AppBinDir))
                {
                    try { SetDllDirectory(AppBinDir); } catch { }
                }

                AppDomain.CurrentDomain.AssemblyResolve += OnAssemblyResolve;

                try { SetProcessDPIAware(); } catch { }
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.ThreadException += delegate(object s, ThreadExceptionEventArgs e)
                {
                    MessageBox.Show("运行出错：" + e.Exception.Message, AppTitle, MessageBoxButtons.OK, MessageBoxIcon.Error);
                };

                StartApp(args);
            }
        }

        public static string NormalizeDir(string p)
        {
            if (string.IsNullOrEmpty(p)) return "";
            string full = Path.GetFullPath(p);
            string root = Path.GetPathRoot(full);
            return full.Length == root.Length ? root : full.TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
        }

        static Assembly OnAssemblyResolve(object sender, ResolveEventArgs args)
        {
            try
            {
                string simpleName = new AssemblyName(args.Name).Name + ".dll";
                string candidate = Path.Combine(AppBinDir, simpleName);
                if (File.Exists(candidate)) return Assembly.LoadFrom(candidate);
            }
            catch { }
            return null;
        }

        static void StartApp(string[] args)
        {
            bool allowDevTools = false;
            if (args != null)
            {
                foreach (string a in args)
                {
                    if (string.Equals(a, "--devtools", StringComparison.OrdinalIgnoreCase)) allowDevTools = true;
                }
            }
            Application.Run(new MainForm(BaseDir, AppBinDir, allowDevTools));
        }
    }

    sealed class MainForm : Form
    {
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("user32.dll")]
        static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

        [DllImport("user32.dll")]
        static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        const int HOTKEY_ID = 9001;
        const int WM_HOTKEY = 0x0312;
        const uint MOD_ALT = 0x0001;
        const uint MOD_CONTROL = 0x0002;
        const uint MOD_SHIFT = 0x0004;
        const uint MOD_WIN = 0x0008;

        readonly string baseDir;
        readonly string appBinDir;
        readonly string uiDir;
        readonly string storageCfgPath;
        readonly bool allowDevTools;

        string dataDir;
        string mediaDir;
        readonly FolderMediaFiles folderMedia = new FolderMediaFiles();
        string storePath;
        string backupPath;
        string winStatePath;

        readonly WebView2 webView;
        readonly JavaScriptSerializer json;
        readonly NotifyIcon trayIcon;
        QuickNoteForm quickForm;
        DesktopNoteForm desktopNote;
        // Legacy standalone draft from the previous preview. It is read once and migrated into a library note.
        const string DesktopDraftFile = "desktop-sticky.txt";
        DesktopNoteLayout desktopLayout = new DesktopNoteLayout();
        bool desktopPinned;
        bool uiReady;
        bool quickNoteRequested;
        int quickNoteSequence;
        bool updateBusy;
        bool updateStarted;
        bool awaitingCloseSave;
        bool closeSaveComplete;
        ReleaseUpdate pendingUpdate;
        string updateInstaller;

        float dpiScale = 1.0f;
        bool closeToTray = true;
        CoreWebView2Environment webEnv; // shared by the main window and the desktop sticky
        bool darkTheme;
        bool allowRealExit = false;
        bool hotkeyRegistered = false;
        string activeHotkeySpec = "ctrl+alt+n";

        public MainForm(string baseDir, string appBinDir, bool allowDevTools)
        {
            this.baseDir = baseDir;
            this.appBinDir = appBinDir;
            this.uiDir = Path.Combine(appBinDir, "ui");
            this.storageCfgPath = Path.Combine(appBinDir, "storage.json");
            this.allowDevTools = allowDevTools;

            this.json = new JavaScriptSerializer();
            this.json.MaxJsonLength = int.MaxValue;

            string initialDir = ResolveConfiguredDataDir();
            try { Directory.CreateDirectory(initialDir); }
            catch
            {
                initialDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "备忘录数据");
            }
            Directory.CreateDirectory(Path.Combine(initialDir, "media"));
            SetActiveDataDir(initialDir);

            using (Graphics g = CreateGraphics())
            {
                this.dpiScale = g.DpiX / 96f;
            }

            this.Text = Program.AppTitle;
            this.MinimumSize = new Size(Scale(800), Scale(500));
            this.Size = new Size(Scale(1180), Scale(750));
            this.StartPosition = FormStartPosition.CenterScreen;
            this.BackColor = Color.FromArgb(242, 242, 247);

            Icon appIcon = null;
            try { appIcon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); this.Icon = appIcon; } catch { }

            RestoreWindowBounds();

            // 系统托盘图标与菜单
            ContextMenuStrip trayMenu = new TrayMenu(Scale(6)) {
                Renderer = new TrayMenuRenderer(), Font = SystemFonts.MenuFont,
                ShowItemToolTips = false, ShowImageMargin = false, AutoSize = false
            };
            ToolStripMenuItem miQuick = new ToolStripMenuItem("快速记一笔", null, delegate { ShowQuickNotePopup(); }) { Name = "quick" };
            ToolStripMenuItem miShow = new ToolStripMenuItem("打开备忘录", null, delegate { RestoreMainWindow(); });
            ToolStripMenuItem miDesktop = new ToolStripMenuItem("显示桌面便利贴", null, delegate {
                SendHostEvent("desktopNoteEnabled", new Dictionary<string, object> { { "enabled", desktopNote == null } });
            }) { Name = "desktop" };
            ToolStripMenuItem miExit = new ToolStripMenuItem("退出备忘录", null, delegate { ExitApplication(); }) { Name = "exit" };
            ToolStripSeparator divider = new ToolStripSeparator();
            trayMenu.Items.AddRange(new ToolStripItem[] { miQuick, miShow, miDesktop, divider, miExit });
            trayMenu.Opening += delegate {
                miDesktop.Enabled = uiReady;
                miDesktop.Text = desktopNote == null ? "显示桌面便利贴" : "隐藏桌面便利贴";
                miQuick.ShortcutKeyDisplayString = hotkeyRegistered
                    ? System.Globalization.CultureInfo.InvariantCulture.TextInfo.ToTitleCase(activeHotkeySpec)
                    : "";
                int width = Scale(224);
                int labelWidth = TextRenderer.MeasureText(miQuick.Text, trayMenu.Font).Width;
                if (hotkeyRegistered)
                    width = Math.Max(width, labelWidth + TextRenderer.MeasureText(miQuick.ShortcutKeyDisplayString, trayMenu.Font).Width + Scale(86));
                width = Math.Max(width, labelWidth + Scale(54));
                int rowHeight = Math.Max(Scale(34), trayMenu.Font.Height + Scale(10));
                int height = trayMenu.Padding.Vertical;
                foreach (ToolStripItem item in trayMenu.Items)
                {
                    int row = item == divider ? Scale(9) : item == miExit ? rowHeight - Scale(2) : rowHeight;
                    item.AutoSize = false;
                    item.Margin = Padding.Empty;
                    item.Size = new Size(width - trayMenu.Padding.Horizontal, row);
                    height += row;
                }
                trayMenu.Size = new Size(width, height);
            };

            this.trayIcon = new NotifyIcon
            {
                Text = "备忘录 · 双击打开，右键显示菜单",
                Icon = appIcon ?? SystemIcons.Application,
                ContextMenuStrip = trayMenu,
                Visible = true
            };
            this.trayIcon.DoubleClick += delegate { RestoreMainWindow(); };

            this.webView = new WebView2();
            this.webView.Dock = DockStyle.Fill;
            this.webView.DefaultBackgroundColor = Color.FromArgb(255, 242, 242, 247);
            this.Controls.Add(this.webView);

            this.Load += OnFormLoad;
            this.FormClosing += OnFormClosingHandler;
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == WM_HOTKEY && m.WParam.ToInt32() == HOTKEY_ID)
            {
                ShowQuickNotePopup();
                return;
            }
            if (m.Msg == Program.WM_SHOWMAIN)
            {
                RestoreMainWindow();
                return;
            }
            base.WndProc(ref m);
        }

        public void RestoreMainWindow()
        {
            if (!this.Visible) this.Show();
            if (this.WindowState == FormWindowState.Minimized) this.WindowState = FormWindowState.Normal;
            this.Activate();
        }

        void ExitApplication()
        {
            this.allowRealExit = true;
            this.Close();
        }

        void ApplyQuickNoteHotkey(string spec)
        {
            if (this.hotkeyRegistered)
            {
                try { UnregisterHotKey(this.Handle, HOTKEY_ID); } catch { }
                this.hotkeyRegistered = false;
            }
            this.activeHotkeySpec = string.IsNullOrEmpty(spec) ? "off" : spec.ToLowerInvariant();
            if (this.activeHotkeySpec == "off") return;

            uint mod = 0;
            uint vk = 0x4E; // N
            if (this.activeHotkeySpec == "win+alt+n") { mod = MOD_WIN | MOD_ALT; vk = 0x4E; }
            else if (this.activeHotkeySpec == "ctrl+alt+n") { mod = MOD_CONTROL | MOD_ALT; vk = 0x4E; }
            else if (this.activeHotkeySpec == "ctrl+shift+space") { mod = MOD_CONTROL | MOD_SHIFT; vk = 0x20; }
            else if (this.activeHotkeySpec == "alt+q") { mod = MOD_ALT; vk = 0x51; }
            else return;

            try
            {
                this.hotkeyRegistered = RegisterHotKey(this.Handle, HOTKEY_ID, mod, vk);
            }
            catch { }
        }

        void ShowQuickNotePopup()
        {
            if (awaitingCloseSave) return;
            if (!uiReady)
            {
                quickNoteRequested = true;
                return;
            }
            if (this.quickForm == null || this.quickForm.IsDisposed)
            {
                this.quickForm = new QuickNoteForm(this.dpiScale, this.Icon, delegate(string text, bool openInMain)
                {
                    SendHostEvent("quickNote", new Dictionary<string, object>
                    {
                        { "content", text },
                        { "openInMain", openInMain },
                        { "sequence", ++quickNoteSequence }
                    });
                    if (openInMain) RestoreMainWindow();
                });
            }
            this.quickForm.SetTheme(darkTheme);
            this.quickForm.PopupAtCorner();
        }

        void SendHostEvent(string eventName, Dictionary<string, object> data)
        {
            if (this.webView.CoreWebView2 == null) return;
            Dictionary<string, object> ev = new Dictionary<string, object>();
            ev["event"] = eventName;
            ev["data"] = data;
            this.webView.CoreWebView2.PostWebMessageAsJson(this.json.Serialize(ev));
        }

        string ReadLegacyDesktopDraft()
        {
            try { return File.ReadAllText(Path.Combine(dataDir, DesktopDraftFile), new UTF8Encoding(false, true)); }
            catch (FileNotFoundException) { return null; }
            catch (DirectoryNotFoundException) { return null; }
        }

        // Kept beside the library as a backup after the renderer has saved the migrated note.
        void RetireLegacyDesktopDraft()
        {
            string path = Path.Combine(dataDir, DesktopDraftFile);
            if (!File.Exists(path)) return;
            string target = Path.Combine(dataDir, "desktop-sticky.migrated-" + DateTime.Now.ToString("yyyyMMddHHmmss") + ".txt");
            File.Move(path, target);
        }

        void SetDesktopNote(bool enabled)
        {
            if (enabled == (desktopNote != null)) return;
            if (!enabled)
            {
                desktopNote.Dispose();
                desktopNote = null;
                return;
            }
            if (webEnv == null) throw new IOException("界面引擎尚未就绪，请稍后再试。");
            // The renderer's Store is the only writer. The window forwards each edit and receives the state back.
            DesktopNoteForm form = new DesktopNoteForm(dpiScale, webEnv, delegate(CoreWebView2 core) {
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.AreDevToolsEnabled = this.allowDevTools;
                if (!this.allowDevTools) core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.SetVirtualHostNameToFolderMapping("app.memo", this.uiDir, CoreWebView2HostResourceAccessKind.Allow);
                core.AddWebResourceRequestedFilter("https://media.memo/*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += OnMediaRequested;
                core.NewWindowRequested += delegate(object s2, CoreWebView2NewWindowRequestedEventArgs ev) {
                    ev.Handled = true;
                    OpenSafeExternalUrl(ev.Uri);
                };
                core.Navigate(DesktopNoteForm.PageUrl);
            }, delegate(Dictionary<string, object> msg) {
                string type = msg.ContainsKey("type") ? Convert.ToString(msg["type"]) : "";
                if (type == "openExternal")
                {
                    if (msg.ContainsKey("url")) OpenSafeExternalUrl(Convert.ToString(msg["url"]));
                    return;
                }
                if (type == "open") RestoreMainWindow();
                if (type == "togglePinOnTop")
                    desktopPinned = msg.ContainsKey("pinned") && Convert.ToBoolean(msg["pinned"]);
                SendHostEvent("desktopNoteAction", msg);
            }, delegate(DesktopNoteLayout layout) {
                desktopLayout = layout ?? new DesktopNoteLayout();
                SaveWindowBounds();
            });
            try
            {
                form.SetTheme(darkTheme);
                form.Present(desktopLayout, desktopPinned);
                desktopNote = form;
            }
            catch { form.Dispose(); throw; }
        }

        string ResolveConfiguredDataDir()
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Program.RegKeyPath, false))
                {
                    if (k != null)
                    {
                        string inst = Program.NormalizeDir(Convert.ToString(k.GetValue("InstallDir", "")));
                        string regData = Convert.ToString(k.GetValue("DataDir", ""));
                        if (!string.IsNullOrEmpty(regData) && string.Equals(inst, this.baseDir, StringComparison.OrdinalIgnoreCase))
                        {
                            return Program.NormalizeDir(regData);
                        }
                    }
                }
            }
            catch { }

            try
            {
                if (File.Exists(this.storageCfgPath))
                {
                    Dictionary<string, object> cfg = this.json.Deserialize<Dictionary<string, object>>(File.ReadAllText(this.storageCfgPath, Encoding.UTF8));
                    if (cfg != null && cfg.ContainsKey("dataDir"))
                    {
                        string d = Convert.ToString(cfg["dataDir"]);
                        if (!string.IsNullOrWhiteSpace(d)) return Program.NormalizeDir(d);
                    }
                }
            }
            catch { }

            return Path.Combine(this.baseDir, "data");
        }

        void SetActiveDataDir(string dir)
        {
            this.dataDir = dir;
            this.mediaDir = Path.Combine(this.dataDir, "media");
            this.storePath = Path.Combine(this.dataDir, "store.json");
            this.backupPath = Path.Combine(this.dataDir, "store.backup.json");
            this.winStatePath = Path.Combine(this.dataDir, "window.json");
        }

        void SaveConfiguredDataDir(string newDir)
        {
            bool registered = false;
            using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Program.RegKeyPath))
            {
                registered = k != null && string.Equals(Program.NormalizeDir(Convert.ToString(k.GetValue("InstallDir", ""))),
                    this.baseDir, StringComparison.OrdinalIgnoreCase);
            }
            if (registered)
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Program.RegKeyPath, true))
                    k.SetValue("DataDir", newDir, RegistryValueKind.String);
            }

            string temp = this.storageCfgPath + "." + Guid.NewGuid().ToString("N") + ".tmp";
            try
            {
                Dictionary<string, object> cfg = new Dictionary<string, object>();
                cfg["dataDir"] = newDir;
                File.WriteAllText(temp, this.json.Serialize(cfg), new UTF8Encoding(false));
                if (File.Exists(this.storageCfgPath)) File.Replace(temp, this.storageCfgPath, null);
                else File.Move(temp, this.storageCfgPath);
            }
            catch (IOException) { if (!registered) throw; }
            catch (UnauthorizedAccessException) { if (!registered) throw; }
            finally { try { File.Delete(temp); } catch (IOException) { } catch (UnauthorizedAccessException) { } }
        }

        int Scale(int px)
        {
            return (int)Math.Round(px * this.dpiScale);
        }

        async void OnFormLoad(object sender, EventArgs e)
        {
            ApplyQuickNoteHotkey(this.activeHotkeySpec);
            try
            {
                string localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string profileDir = Path.Combine(localAppData, "KeleMemoApp", "ebwebview");
                Directory.CreateDirectory(profileDir);

                CoreWebView2Environment env = await CoreWebView2Environment.CreateAsync(null, profileDir, null);
                webEnv = env;
                await this.webView.EnsureCoreWebView2Async(env);

                CoreWebView2 core = this.webView.CoreWebView2;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.Settings.IsZoomControlEnabled = false;
                core.Settings.AreDevToolsEnabled = this.allowDevTools;
                if (!this.allowDevTools)
                {
                    core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                }

                core.SetVirtualHostNameToFolderMapping("app.memo", this.uiDir, CoreWebView2HostResourceAccessKind.Allow);
                core.AddWebResourceRequestedFilter("https://media.memo/*", CoreWebView2WebResourceContext.All);
                core.WebResourceRequested += OnMediaRequested;

                core.NewWindowRequested += delegate(object s2, CoreWebView2NewWindowRequestedEventArgs ev)
                {
                    ev.Handled = true;
                    OpenSafeExternalUrl(ev.Uri);
                };

                core.WebMessageReceived += OnWebMessageReceived;
                core.Navigate("https://app.memo/index.html");
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "无法初始化界面引擎 (Microsoft Edge WebView2)：\r\n" + ex.Message,
                    Program.AppTitle,
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }
        }

        async void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            int reqId = 0;
            try
            {
                Uri source;
                if (!Uri.TryCreate(e.Source, UriKind.Absolute, out source) ||
                    source.GetLeftPart(UriPartial.Path) != "https://app.memo/index.html") return;
                string raw = e.TryGetWebMessageAsString();
                Dictionary<string, object> msg = this.json.Deserialize<Dictionary<string, object>>(raw);
                if (msg == null) return;

                if (msg.ContainsKey("reqId") && msg["reqId"] != null)
                {
                    reqId = Convert.ToInt32(msg["reqId"]);
                }
                string cmd = msg.ContainsKey("cmd") && msg["cmd"] != null ? Convert.ToString(msg["cmd"]) : "";
                Dictionary<string, object> payload = msg.ContainsKey("payload") ? (msg["payload"] as Dictionary<string, object>) : null;
                if (payload == null) payload = new Dictionary<string, object>();

                if (cmd == "fetchUrlMeta")
                {
                    HandleFetchUrlMetaAsync(reqId, payload);
                    return;
                }

                if (cmd == "checkUpdate" || cmd == "downloadUpdate" || cmd == "installUpdate")
                {
                    if (updateBusy) throw new InvalidOperationException("正在处理更新，请稍候。");
                    updateBusy = true;
                    try
                    {
                        object reply = await HandleUpdate(cmd, payload);
                        SendReply(reqId, true, reply, null);
                    }
                    finally
                    {
                        updateBusy = false;
                        if (updateStarted) ExitApplication();
                    }
                    return;
                }
                if (cmd == "prepareFolderMedia" && payload.ContainsKey("names"))
                {
                    foreach (string name in (IEnumerable)payload["names"])
                    {
                        if (!File.Exists(FolderMediaFiles.PlainPath(mediaDir, name))) continue;
                        await webView.CoreWebView2.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache);
                        break;
                    }
                }
                object result = HandleCommand(cmd, payload);
                SendReply(reqId, true, result, null);
            }
            catch (Exception ex)
            {
                if (reqId != 0) SendReply(reqId, false, null, ex.Message);
            }
        }

        async Task<object> HandleUpdate(string cmd, Dictionary<string, object> payload)
        {
            if (cmd == "checkUpdate")
            {
                DiscardUpdateInstaller();
                pendingUpdate = null;
                pendingUpdate = await Task.Run(() => ReleaseUpdate.Check(BuildVersion.Current));
                return new { available = pendingUpdate != null, version = pendingUpdate == null ? null : pendingUpdate.Version };
            }
            if (pendingUpdate == null) throw new InvalidOperationException("请先检查更新。");
            if (cmd == "downloadUpdate")
            {
                DiscardUpdateInstaller();
                updateInstaller = await Task.Run(() => pendingUpdate.Download());
                FileVersionInfo info = FileVersionInfo.GetVersionInfo(updateInstaller);
                if (info.ProductVersion != pendingUpdate.Version ||
                    (info.Comments ?? "").IndexOf("MemoUpdate/1", StringComparison.Ordinal) < 0)
                {
                    DiscardUpdateInstaller();
                    throw new InvalidDataException("这个版本的安装包不支持应用内更新，请通过 GitHub Releases 手动升级。");
                }
                return new { version = pendingUpdate.Version };
            }
            if (updateInstaller == null) return new { downloadRequired = true };
            if (quickForm != null && !quickForm.IsDisposed && quickForm.HasDraft)
            {
                quickForm.PopupAtCorner();
                throw new InvalidOperationException("速记窗口还有草稿，请先保存或清空草稿，再重试更新。");
            }
            if (!payload.ContainsKey("quickNoteSequence") || Convert.ToInt32(payload["quickNoteSequence"]) != quickNoteSequence)
                throw new InvalidOperationException("刚收到一条快速备忘录，请再次点击保存并更新。");

            FileStream verified;
            try { verified = pendingUpdate.OpenVerified(updateInstaller); }
            catch (FileNotFoundException) { return new { downloadRequired = true }; }
            catch (DirectoryNotFoundException) { return new { downloadRequired = true }; }
            catch (InvalidDataException) { DiscardUpdateInstaller(); return new { downloadRequired = true }; }
            using (verified)
            using (Process current = Process.GetCurrentProcess())
            {
                ProcessStartInfo start = new ProcessStartInfo(updateInstaller);
                start.Arguments = "/UPDATE /WAITPID=" + current.Id + " \"/INSTALLDIR=" + Path.Combine(baseDir, ".") + "\"";
                start.WorkingDirectory = Path.GetDirectoryName(updateInstaller);
                start.UseShellExecute = false;
                using (Process installer = Process.Start(start))
                {
                    if (installer == null) throw new IOException("无法启动更新程序，请重试。");
                }
            }
            // The installer is running from this file and waiting for the host to exit.
            updateStarted = true;
            updateInstaller = null;
            return new { started = true };
        }

        void DiscardUpdateInstaller()
        {
            if (updateInstaller == null) return;
            try
            {
                File.Delete(updateInstaller);
                Directory.Delete(Path.GetDirectoryName(updateInstaller));
            }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            updateInstaller = null;
        }

        void SendReply(int reqId, bool ok, object data, string error)
        {
            if (reqId == 0 || this.IsDisposed || this.webView.CoreWebView2 == null) return;
            if (this.InvokeRequired)
            {
                this.BeginInvoke(new Action<int, bool, object, string>(SendReply), reqId, ok, data, error);
                return;
            }
            Dictionary<string, object> res = new Dictionary<string, object>();
            res["reqId"] = reqId;
            res["ok"] = ok;
            res["data"] = data;
            if (error != null) res["error"] = error;
            this.webView.CoreWebView2.PostWebMessageAsJson(this.json.Serialize(res));
        }

        object HandleCommand(string cmd, Dictionary<string, object> p)
        {
            switch (cmd)
            {
                case "loadStore":
                    return CmdLoadStore(p.ContainsKey("backup") && Convert.ToBoolean(p["backup"]));
                case "saveStore":
                    return CmdSaveStore(p);
                case "saveMedia":
                    return CmdSaveMedia(p);
                case "folderMediaSession":
                    folderMedia.SetKey(p.ContainsKey("key") ? Convert.ToString(p["key"]) : null);
                    return null;
                case "prepareFolderMedia":
                    foreach (string name in (IEnumerable)p["names"]) folderMedia.Prepare(mediaDir, name);
                    return null;
                case "finishFolderMedia":
                    foreach (string name in (IEnumerable)p["publicNames"]) folderMedia.FinishPublic(mediaDir, name);
                    foreach (string name in (IEnumerable)p["names"]) folderMedia.FinishPrivate(mediaDir, name);
                    return null;
                case "pickImages":
                    return CmdPickImages(IsPrivateMedia(p));
                case "pickFiles":
                    return CmdPickFiles(IsPrivateMedia(p));
                case "saveFile":
                    return CmdSaveFile(p);
                case "openMediaFile":
                    return CmdOpenMediaFile(p, false);
                case "revealMediaFile":
                    return CmdOpenMediaFile(p, true);
                case "importMarkdown":
                    return CmdImportAppleNotes("files", IsPrivateMedia(p));
                case "importAppleNotes":
                    string mode = p.ContainsKey("mode") ? Convert.ToString(p["mode"]) : "files";
                    return CmdImportAppleNotes(mode, IsPrivateMedia(p));
                case "exportFile":
                    return CmdExportFile(p);
                case "openDataFolder":
                    Process.Start("explorer.exe", "\"" + this.dataDir + "\"");
                    return new Dictionary<string, object>();
                case "changeDataFolder":
                    return CmdChangeDataFolder();
                case "openExternal":
                    if (p.ContainsKey("url")) OpenSafeExternalUrl(Convert.ToString(p["url"]));
                    return new Dictionary<string, object>();
                case "print":
                    if (this.webView.CoreWebView2 != null)
                    {
                        this.webView.CoreWebView2.ExecuteScriptAsync("window.print();");
                    }
                    return new Dictionary<string, object>();
                case "setTheme":
                    bool dark = p.ContainsKey("dark") && Convert.ToBoolean(p["dark"]);
                    ApplyWindowTheme(dark);
                    darkTheme = dark;
                    if (desktopNote != null) desktopNote.SetTheme(dark);
                    if (quickForm != null && !quickForm.IsDisposed) quickForm.SetTheme(dark);
                    return new Dictionary<string, object>();
                case "setDesktopNote":
                    if (p.ContainsKey("pinned")) desktopPinned = Convert.ToBoolean(p["pinned"]);
                    string stickyError = null;
                    try { SetDesktopNote(p.ContainsKey("enabled") && Convert.ToBoolean(p["enabled"])); }
                    catch (IOException ex) { stickyError = ex.Message; }
                    catch (UnauthorizedAccessException ex) { stickyError = ex.Message; }
                    string legacyDraft = null;
                    try { if (desktopNote != null) legacyDraft = ReadLegacyDesktopDraft(); }
                    catch (IOException) { }
                    catch (UnauthorizedAccessException) { }
                    catch (DecoderFallbackException) { stickyError = "旧版桌面便利贴文件无法解码，已保留在数据目录中。"; }
                    return new { enabled = desktopNote != null, error = stickyError, legacyDraft = legacyDraft };
                case "setDesktopNoteState":
                    if (desktopNote != null && p.ContainsKey("stateJson"))
                    {
                        string stateJson = Convert.ToString(p["stateJson"]);
                        string color = p.ContainsKey("color") ? Convert.ToString(p["color"]) : "butter";
                        int todoPending = p.ContainsKey("todoPending") ? Convert.ToInt32(p["todoPending"]) : 0;
                        bool pinned = p.ContainsKey("pinned") && Convert.ToBoolean(p["pinned"]);
                        desktopPinned = pinned;
                        desktopNote.SetState(stateJson, color, todoPending, pinned);
                    }
                    return null;
                case "setDesktopNoteStatus":
                    if (desktopNote != null) desktopNote.SetSaveStatus(p.ContainsKey("saved") && Convert.ToBoolean(p["saved"]));
                    return null;
                case "retireDesktopDraft":
                    RetireLegacyDesktopDraft();
                    return null;
                case "setTrayConfig":
                    // The renderer sends its tray settings after the note store has loaded.
                    uiReady = true;
                    if (quickNoteRequested)
                    {
                        quickNoteRequested = false;
                        ShowQuickNotePopup();
                    }
                    if (p.ContainsKey("closeToTray")) this.closeToTray = Convert.ToBoolean(p["closeToTray"]);
                    if (p.ContainsKey("hotkey")) ApplyQuickNoteHotkey(Convert.ToString(p["hotkey"]));
                    Dictionary<string, object> tr = new Dictionary<string, object>();
                    tr["hotkeyActive"] = this.hotkeyRegistered;
                    return tr;
                case "finishCloseSave":
                    if (awaitingCloseSave)
                    {
                        awaitingCloseSave = false;
                        closeSaveComplete = p.ContainsKey("ok") && Convert.ToBoolean(p["ok"]) &&
                            p.ContainsKey("sequence") && Convert.ToInt32(p["sequence"]) == quickNoteSequence;
                        if (closeSaveComplete) BeginInvoke(new Action(ExitApplication));
                        else { allowRealExit = false; RestoreMainWindow(); }
                    }
                    return null;
                case "showMainWindow":
                    RestoreMainWindow();
                    return null;
                case "finishQuickNote":
                    if (quickForm != null && !quickForm.IsDisposed && p.ContainsKey("sequence") &&
                        Convert.ToInt32(p["sequence"]) == quickNoteSequence)
                        quickForm.FinishSave(p.ContainsKey("saved") && Convert.ToBoolean(p["saved"]));
                    return null;
                case "openQuickNote":
                    ShowQuickNotePopup();
                    return new Dictionary<string, object>();
                default:
                    return new Dictionary<string, object>();
            }
        }

        /* ---------------- 链接标题与摘要异步抓取（Link Preview） ---------------- */
        void HandleFetchUrlMetaAsync(int reqId, Dictionary<string, object> p)
        {
            string url = p.ContainsKey("url") ? Convert.ToString(p["url"]) : "";
            Task.Run(delegate
            {
                Dictionary<string, object> meta = new Dictionary<string, object>();
                meta["url"] = url;
                string host = url;
                try
                {
                    Uri u = new Uri(url);
                    host = u.Host;
                }
                catch { }
                meta["host"] = host;
                meta["title"] = host;
                meta["desc"] = "";

                try
                {
                    ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
                    HttpWebRequest req = (HttpWebRequest)WebRequest.Create(url);
                    req.Method = "GET";
                    req.UserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0 Safari/537.36";
                    req.Timeout = 4500;
                    req.ReadWriteTimeout = 4500;
                    req.AllowAutoRedirect = true;

                    using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                    using (Stream s = resp.GetResponseStream())
                    {
                        if (s != null)
                        {
                            byte[] buf = new byte[65536];
                            int total = 0;
                            while (total < buf.Length)
                            {
                                int r = s.Read(buf, total, buf.Length - total);
                                if (r <= 0) break;
                                total += r;
                            }
                            string html = Encoding.UTF8.GetString(buf, 0, total);
                            Match mTitle = Regex.Match(html, @"<meta[^>]+property=[""']og:title[""'][^>]+content=[""']([^""']+)[""']", RegexOptions.IgnoreCase);
                            if (!mTitle.Success) mTitle = Regex.Match(html, @"<title[^>]*>([\s\S]*?)</title>", RegexOptions.IgnoreCase);
                            if (mTitle.Success)
                            {
                                string t = WebUtility.HtmlDecode(Regex.Replace(mTitle.Groups[1].Value, @"\s+", " ").Trim());
                                if (!string.IsNullOrEmpty(t)) meta["title"] = t.Length > 100 ? t.Substring(0, 100) : t;
                            }
                            Match mDesc = Regex.Match(html, @"<meta[^>]+(?:name|property)=[""'](?:description|og:description)[""'][^>]+content=[""']([^""']+)[""']", RegexOptions.IgnoreCase);
                            if (mDesc.Success)
                            {
                                string d = WebUtility.HtmlDecode(Regex.Replace(mDesc.Groups[1].Value, @"\s+", " ").Trim());
                                meta["desc"] = d.Length > 140 ? d.Substring(0, 140) : d;
                            }
                        }
                    }
                }
                catch { }

                SendReply(reqId, true, meta, null);
            });
        }

        /* ---------------- PDF 与通用文件附件 ---------------- */
        static bool IsPrivateMedia(Dictionary<string, object> p)
        {
            return p.ContainsKey("privateMedia") && Convert.ToBoolean(p["privateMedia"]);
        }

        void OnMediaRequested(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            const string policy = "Cache-Control: no-store\r\nAccess-Control-Allow-Origin: https://app.memo\r\nX-Content-Type-Options: nosniff";
            Stream content = null;
            try
            {
                string name = Uri.UnescapeDataString(new Uri(e.Request.Uri).AbsolutePath.Substring(1));
                content = folderMedia.Read(mediaDir, name);
                if (!content.CanSeek)
                {
                    using (Stream cipher = content)
                    {
                        content = new MemoryStream();
                        cipher.CopyTo(content);
                        content.Position = 0;
                    }
                }
                string mime = "application/octet-stream";
                switch (Path.GetExtension(name).ToLowerInvariant())
                {
                    case ".png": mime = "image/png"; break;
                    case ".jpg": case ".jpeg": mime = "image/jpeg"; break;
                    case ".webp": mime = "image/webp"; break;
                    case ".gif": mime = "image/gif"; break;
                    case ".bmp": mime = "image/bmp"; break;
                    case ".pdf": mime = "application/pdf"; break;
                    case ".mp3": mime = "audio/mpeg"; break;
                    case ".mp4": mime = "video/mp4"; break;
                }
                string headers = policy + "\r\nContent-Type: " + mime + "\r\nContent-Length: " + content.Length;
                e.Response = webView.CoreWebView2.Environment.CreateWebResourceResponse(content, 200, "OK", headers);
            }
            catch (Exception)
            {
                if (content != null) content.Dispose();
                e.Response = webView.CoreWebView2.Environment.CreateWebResourceResponse(null, 404, "Not Found", policy);
            }
        }

        static string SafeExt(string fileNameOrExt)
        {
            string ext = fileNameOrExt.StartsWith(".") ? fileNameOrExt : Path.GetExtension(fileNameOrExt);
            if (string.IsNullOrEmpty(ext)) return ".bin";
            ext = Regex.Replace(ext.ToLowerInvariant(), @"[^.a-z0-9]", "");
            return string.IsNullOrEmpty(ext) || ext == "." ? ".bin" : ext;
        }

        Dictionary<string, object> CopyLocalFileToMedia(string srcPath, bool privateMedia)
        {
            string origName = Path.GetFileName(srcPath);
            string ext = SafeExt(origName);
            string fileName = DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + ext;
            long size;
            using (Stream src = File.OpenRead(srcPath))
            {
                size = src.Length;
                folderMedia.Write(mediaDir, fileName, src, privateMedia);
            }

            Dictionary<string, object> item = new Dictionary<string, object>();
            item["fileName"] = fileName;
            item["origName"] = origName;
            item["size"] = size;
            item["ext"] = ext.TrimStart('.');
            item["url"] = "https://media.memo/" + fileName;
            return item;
        }

        object CmdPickFiles(bool privateMedia)
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "选择要插入的 PDF 或文件附件";
                dlg.Filter = "常用附件 (*.pdf;*.doc;*.docx;*.xls;*.xlsx;*.ppt;*.pptx;*.txt;*.md;*.csv;*.zip;*.7z;*.mp3;*.wav;*.m4a;*.mp4)|*.pdf;*.doc;*.docx;*.xls;*.xlsx;*.ppt;*.pptx;*.txt;*.md;*.csv;*.zip;*.7z;*.mp3;*.wav;*.m4a;*.mp4|PDF 文稿 (*.pdf)|*.pdf|所有文件 (*.*)|*.*";
                dlg.Multiselect = true;
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    foreach (string src in dlg.FileNames)
                    {
                        try { list.Add(CopyLocalFileToMedia(src, privateMedia)); } catch { }
                    }
                }
            }
            return list;
        }

        object CmdSaveFile(Dictionary<string, object> p)
        {
            string origName = p.ContainsKey("origName") ? Convert.ToString(p["origName"]) : "attachment.bin";
            string ext = SafeExt(origName);
            string b64 = p.ContainsKey("base64") ? Convert.ToString(p["base64"]) : "";
            byte[] bytes = Convert.FromBase64String(b64);
            string fileName = DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + ext;
            using (Stream src = new MemoryStream(bytes)) folderMedia.Write(mediaDir, fileName, src, IsPrivateMedia(p));

            Dictionary<string, object> item = new Dictionary<string, object>();
            item["fileName"] = fileName;
            item["origName"] = origName;
            item["size"] = bytes.Length;
            item["ext"] = ext.TrimStart('.');
            item["url"] = "https://media.memo/" + fileName;
            return item;
        }

        object CmdOpenMediaFile(Dictionary<string, object> p, bool revealInExplorer)
        {
            string fn = p.ContainsKey("fileName") ? Path.GetFileName(Convert.ToString(p["fileName"])) : "";
            if (!string.IsNullOrEmpty(fn))
            {
                string full = FolderMediaFiles.PlainPath(mediaDir, fn);
                if (!File.Exists(full) && File.Exists(FolderMediaFiles.SealedPath(mediaDir, fn)))
                {
                    using (SaveFileDialog dlg = new SaveFileDialog())
                    {
                        dlg.Title = "选择解密副本的保存位置";
                        dlg.FileName = p.ContainsKey("name") ? Path.GetFileName(Convert.ToString(p["name"])) : fn;
                        if (dlg.ShowDialog(this) != DialogResult.OK) return null;
                        full = Path.GetFullPath(dlg.FileName);
                        if (full.StartsWith(Program.NormalizeDir(this.dataDir) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                            throw new InvalidOperationException("请将解密副本导出到笔记数据目录之外。");
                        using (Stream clear = folderMedia.Read(mediaDir, fn))
                        using (Stream output = File.Create(full)) clear.CopyTo(output);
                    }
                }
                if (File.Exists(full))
                {
                    try
                    {
                        if (revealInExplorer) Process.Start("explorer.exe", "/select,\"" + full + "\"");
                        else Process.Start(new ProcessStartInfo(full) { UseShellExecute = true });
                    }
                    catch { }
                }
            }
            return new Dictionary<string, object>();
        }

        /* ---------------- Apple 备忘录多格式导入引擎 (.zip / 文件夹 / .html / .md / .rtfd / .rtf) ---------------- */
        object CmdImportAppleNotes(string mode, bool privateMedia)
        {
            List<Dictionary<string, object>> notesOut = new List<Dictionary<string, object>>();

            if (string.Equals(mode, "zip", StringComparison.OrdinalIgnoreCase))
            {
                using (OpenFileDialog dlg = new OpenFileDialog())
                {
                    dlg.Title = "选择 Apple 备忘录导出的 ZIP 压缩包（如 privacy.apple.com 导出包）";
                    dlg.Filter = "ZIP 压缩包 (*.zip)|*.zip|所有文件 (*.*)|*.*";
                    if (dlg.ShowDialog(this) == DialogResult.OK)
                    {
                        ImportFromZipArchive(dlg.FileName, notesOut, privateMedia);
                    }
                }
            }
            else if (string.Equals(mode, "folder", StringComparison.OrdinalIgnoreCase))
            {
                using (FolderBrowserDialog dlg = new FolderBrowserDialog())
                {
                    dlg.Description = "选择导出的 Apple 备忘录文件夹或 .rtfd 包目录";
                    if (dlg.ShowDialog(this) == DialogResult.OK && !string.IsNullOrWhiteSpace(dlg.SelectedPath))
                    {
                        ImportDirectoryTree(dlg.SelectedPath, dlg.SelectedPath, notesOut, privateMedia);
                    }
                }
            }
            else
            {
                using (OpenFileDialog dlg = new OpenFileDialog())
                {
                    dlg.Title = "导入备忘录（支持 Apple HTML / Markdown / RTF / TXT / ZIP）";
                    dlg.Filter = "所有支持的备忘录格式 (*.md;*.markdown;*.html;*.htm;*.rtf;*.txt;*.zip)|*.md;*.markdown;*.html;*.htm;*.rtf;*.txt;*.zip|所有文件 (*.*)|*.*";
                    dlg.Multiselect = true;
                    if (dlg.ShowDialog(this) == DialogResult.OK)
                    {
                        foreach (string src in dlg.FileNames)
                        {
                            try
                            {
                                if (src.EndsWith(".zip", StringComparison.OrdinalIgnoreCase))
                                {
                                    ImportFromZipArchive(src, notesOut, privateMedia);
                                }
                                else
                                {
                                    Dictionary<string, object> n = ParseSingleNoteFile(src, new string[0], null, privateMedia);
                                    if (n != null) notesOut.Add(n);
                                }
                            }
                            catch { }
                        }
                    }
                }
            }

            return notesOut;
        }

        void ImportFromZipArchive(string zipPath, List<Dictionary<string, object>> notesOut, bool privateMedia)
        {
            string tempDir = Path.Combine(Path.GetTempPath(), "memo_import_" + Guid.NewGuid().ToString("N").Substring(0, 8));
            try
            {
                Directory.CreateDirectory(tempDir);
                ZipFile.ExtractToDirectory(zipPath, tempDir);
                ImportDirectoryTree(tempDir, tempDir, notesOut, privateMedia);
            }
            finally
            {
                try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true); } catch { }
            }
        }

        void ImportDirectoryTree(string rootDir, string currentDir, List<Dictionary<string, object>> notesOut, bool privateMedia)
        {
            string dirName = Path.GetFileName(currentDir);
            if (dirName.StartsWith(".") || string.Equals(dirName, "__MACOSX", StringComparison.OrdinalIgnoreCase)) return;

            // 1. 如果是 macOS .rtfd 富文本包文件夹（内含 TXT.rtf 与同目录附件）
            if (currentDir.EndsWith(".rtfd", StringComparison.OrdinalIgnoreCase))
            {
                string rtfMain = Path.Combine(currentDir, "TXT.rtf");
                if (!File.Exists(rtfMain))
                {
                    string[] rtfFiles = Directory.GetFiles(currentDir, "*.rtf");
                    if (rtfFiles.Length > 0) rtfMain = rtfFiles[0];
                }
                if (File.Exists(rtfMain))
                {
                    string[] folderChain = GetRelativeFolderChain(rootDir, Path.GetDirectoryName(currentDir));
                    HashSet<string> usedAssets = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                    usedAssets.Add(rtfMain);
                    Dictionary<string, object> note = ParseSingleNoteFile(rtfMain, folderChain, usedAssets, privateMedia);
                    if (note != null)
                    {
                        note["name"] = Path.GetFileNameWithoutExtension(currentDir);
                        AttachRemainingSiblingMedia(currentDir, usedAssets, note, privateMedia);
                        notesOut.Add(note);
                    }
                }
                return;
            }

            // 2. 扫描当前目录下的笔记正文文件 (.html / .md / .rtf / .txt)
            string[] allFiles = Directory.GetFiles(currentDir);
            List<string> noteFiles = new List<string>();
            foreach (string f in allFiles)
            {
                string fn = Path.GetFileName(f);
                if (fn.StartsWith("._") || fn.StartsWith(".")) continue;
                string ext = Path.GetExtension(f).ToLowerInvariant();
                if (ext == ".html" || ext == ".htm" || ext == ".md" || ext == ".markdown" || ext == ".rtf" || ext == ".txt")
                {
                    noteFiles.Add(f);
                }
            }

            string[] subDirs = Directory.GetDirectories(currentDir);
            // 判断是否为 Apple Privacy 导出的“单条备忘录专属文件夹”（目录内仅有 1 个笔记文件，其余文件或 attachments 子目录均为该笔记附件）
            bool singleNoteBundle = (noteFiles.Count == 1);
            HashSet<string> referencedFiles = new HashSet<string>(StringComparer.OrdinalIgnoreCase);

            foreach (string nf in noteFiles)
            {
                referencedFiles.Add(nf);
                // 如果单笔记目录名与文件名一致，则父级目录才是真正的分类文件夹
                string folderRefDir = currentDir;
                if (singleNoteBundle && !string.Equals(Program.NormalizeDir(rootDir), Program.NormalizeDir(currentDir), StringComparison.OrdinalIgnoreCase))
                {
                    string parentName = Path.GetFileName(currentDir);
                    string fileBase = Path.GetFileNameWithoutExtension(nf);
                    if (string.Equals(parentName, fileBase, StringComparison.OrdinalIgnoreCase))
                    {
                        folderRefDir = Path.GetDirectoryName(currentDir);
                    }
                }

                string[] folderChain = GetRelativeFolderChain(rootDir, folderRefDir);
                Dictionary<string, object> item = ParseSingleNoteFile(nf, folderChain, referencedFiles, privateMedia);
                if (item != null)
                {
                    if (singleNoteBundle)
                    {
                        AttachRemainingSiblingMedia(currentDir, referencedFiles, item, privateMedia);
                        foreach (string sd in subDirs)
                        {
                            string sdn = Path.GetFileName(sd);
                            if (string.Equals(sdn, "attachments", StringComparison.OrdinalIgnoreCase) ||
                                string.Equals(sdn, "media", StringComparison.OrdinalIgnoreCase) ||
                                string.Equals(sdn, "images", StringComparison.OrdinalIgnoreCase))
                            {
                                AttachRemainingSiblingMedia(sd, referencedFiles, item, privateMedia);
                            }
                        }
                    }
                    notesOut.Add(item);
                }
            }

            // 递归子目录（跳过已被作为单笔记附件目录消费的 attachments/media/images）
            foreach (string sd in subDirs)
            {
                string sdn = Path.GetFileName(sd);
                if (singleNoteBundle && (
                    string.Equals(sdn, "attachments", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(sdn, "media", StringComparison.OrdinalIgnoreCase) ||
                    string.Equals(sdn, "images", StringComparison.OrdinalIgnoreCase)))
                {
                    continue;
                }
                ImportDirectoryTree(rootDir, sd, notesOut, privateMedia);
            }
        }

        static string[] GetRelativeFolderChain(string rootDir, string targetDir)
        {
            rootDir = Program.NormalizeDir(rootDir);
            targetDir = Program.NormalizeDir(targetDir);
            if (string.IsNullOrEmpty(targetDir) || targetDir.Length <= rootDir.Length || !targetDir.StartsWith(rootDir, StringComparison.OrdinalIgnoreCase))
            {
                return new string[0];
            }
            string rel = targetDir.Substring(rootDir.Length).TrimStart('\\', '/');
            if (string.IsNullOrEmpty(rel)) return new string[0];
            string[] parts = rel.Split(new char[] { '\\', '/' }, StringSplitOptions.RemoveEmptyEntries);
            List<string> filtered = new List<string>();
            foreach (string pt in parts)
            {
                // 跳过顶层类似 "iCloud Notes" / "Notes" 的通用导出容器名
                if (filtered.Count == 0 && (string.Equals(pt, "iCloud Notes", StringComparison.OrdinalIgnoreCase) || string.Equals(pt, "Notes", StringComparison.OrdinalIgnoreCase)))
                    continue;
                filtered.Add(pt);
            }
            return filtered.ToArray();
        }

        Dictionary<string, object> ParseSingleNoteFile(string filePath, string[] folderChain, HashSet<string> usedAssets, bool privateMedia)
        {
            string ext = Path.GetExtension(filePath).ToLowerInvariant();
            string baseDirOfFile = Path.GetDirectoryName(filePath);
            DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            long created = (long)(File.GetCreationTimeUtc(filePath) - epoch).TotalMilliseconds;
            long modified = (long)(File.GetLastWriteTimeUtc(filePath) - epoch).TotalMilliseconds;
            if (created <= 0 || created > modified) created = modified;

            Dictionary<string, object> item = new Dictionary<string, object>();
            item["name"] = Path.GetFileNameWithoutExtension(filePath);
            item["folders"] = folderChain;
            item["created"] = created;
            item["modified"] = modified;
            item["extraAttachments"] = new List<Dictionary<string, object>>();

            if (ext == ".html" || ext == ".htm")
            {
                string rawHtml = File.ReadAllText(filePath, Encoding.UTF8);
                rawHtml = RewriteHtmlLocalImages(rawHtml, baseDirOfFile, usedAssets, privateMedia);
                item["format"] = "html";
                item["content"] = rawHtml;
                return item;
            }
            if (ext == ".md" || ext == ".markdown")
            {
                string rawMd = File.ReadAllText(filePath, Encoding.UTF8);
                rawMd = RewriteMarkdownLocalImages(rawMd, baseDirOfFile, usedAssets, privateMedia);
                item["format"] = "md";
                item["content"] = rawMd;
                return item;
            }
            if (ext == ".rtf")
            {
                using (RichTextBox rtb = new RichTextBox())
                {
                    rtb.LoadFile(filePath, RichTextBoxStreamType.RichText);
                    item["format"] = "txt";
                    item["content"] = rtb.Text;
                }
                return item;
            }
            if (ext == ".txt")
            {
                item["format"] = "txt";
                item["content"] = File.ReadAllText(filePath, Encoding.UTF8);
                return item;
            }
            return null;
        }

        string RewriteHtmlLocalImages(string html, string baseFolder, HashSet<string> usedAssets, bool privateMedia)
        {
            return Regex.Replace(html, @"(<img\b[^>]*?\bsrc\s*=\s*[""'])([^""']+)([""'])", delegate(Match m)
            {
                string src = m.Groups[2].Value.Trim();
                if (src.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                    src.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                {
                    return m.Value;
                }
                // 处理内嵌 data:image/...;base64,...
                Match dm = Regex.Match(src, @"^data:image/([a-zA-Z0-9+]+);base64,(.+)$");
                if (dm.Success)
                {
                    try
                    {
                        string ext = dm.Groups[1].Value.ToLowerInvariant().Replace("jpeg", "jpg");
                        byte[] bytes = Convert.FromBase64String(dm.Groups[2].Value);
                        string fn = DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + "." + ext;
                        using (Stream data = new MemoryStream(bytes)) folderMedia.Write(mediaDir, fn, data, privateMedia);
                        return m.Groups[1].Value + "https://media.memo/" + fn + "\" data-file=\"" + fn + m.Groups[3].Value;
                    }
                    catch { return m.Value; }
                }

                // 处理本地相对路径图片（如 Apple 导出的 attachments/IMG_01.jpg）
                try
                {
                    string cleanRel = Uri.UnescapeDataString(src.Replace("file:///", "").Replace("file://", "")).TrimStart('/');
                    string candidate = Path.GetFullPath(Path.Combine(baseFolder, cleanRel));
                    if (File.Exists(candidate))
                    {
                        if (usedAssets != null) usedAssets.Add(candidate);
                        Dictionary<string, object> saved = CopyLocalFileToMedia(candidate, privateMedia);
                        return m.Groups[1].Value + Convert.ToString(saved["url"]) + "\" data-file=\"" + Convert.ToString(saved["fileName"]) + m.Groups[3].Value;
                    }
                }
                catch { }
                return m.Value;
            }, RegexOptions.IgnoreCase);
        }

        string RewriteMarkdownLocalImages(string md, string baseFolder, HashSet<string> usedAssets, bool privateMedia)
        {
            return Regex.Replace(md, @"!\[([^\]]*)\]\(([^)]+)\)", delegate(Match m)
            {
                string rawTarget = m.Groups[2].Value.Trim().Trim('<', '>');
                if (rawTarget.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                    rawTarget.StartsWith("https://", StringComparison.OrdinalIgnoreCase))
                {
                    return m.Value;
                }
                try
                {
                    string cleanRel = Uri.UnescapeDataString(rawTarget);
                    string candidate = Path.GetFullPath(Path.Combine(baseFolder, cleanRel));
                    if (File.Exists(candidate))
                    {
                        if (usedAssets != null) usedAssets.Add(candidate);
                        Dictionary<string, object> saved = CopyLocalFileToMedia(candidate, privateMedia);
                        return "![" + m.Groups[1].Value + "](" + Convert.ToString(saved["url"]) + ")";
                    }
                }
                catch { }
                return m.Value;
            });
        }

        void AttachRemainingSiblingMedia(string folder, HashSet<string> usedAssets, Dictionary<string, object> noteItem, bool privateMedia)
        {
            if (!Directory.Exists(folder)) return;
            List<Dictionary<string, object>> extra = noteItem["extraAttachments"] as List<Dictionary<string, object>>;
            if (extra == null) return;

            foreach (string f in Directory.GetFiles(folder))
            {
                string fn = Path.GetFileName(f);
                if (fn.StartsWith(".") || fn.StartsWith("._")) continue;
                if (usedAssets != null && usedAssets.Contains(f)) continue;
                string ext = Path.GetExtension(f).ToLowerInvariant();
                if (ext == ".html" || ext == ".htm" || ext == ".md" || ext == ".markdown" || ext == ".rtf" || ext == ".txt" || ext == ".json" || ext == ".plist")
                    continue;
                try
                {
                    extra.Add(CopyLocalFileToMedia(f, privateMedia));
                    if (usedAssets != null) usedAssets.Add(f);
                }
                catch { }
            }
        }

        /* ---------------- 数据目录迁移与基础存储 ---------------- */
        object CmdChangeDataFolder()
        {
            Dictionary<string, object> res = new Dictionary<string, object>();
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "选择备忘录数据存储文件夹（现有备忘录与附件将自动迁移至新位置）";
                dlg.SelectedPath = this.dataDir;
                dlg.ShowNewFolderButton = true;
                if (dlg.ShowDialog(this) != DialogResult.OK || string.IsNullOrWhiteSpace(dlg.SelectedPath))
                {
                    res["changed"] = false;
                    return res;
                }

                string newDir = Program.NormalizeDir(dlg.SelectedPath);
                if (string.Equals(newDir, this.dataDir, StringComparison.OrdinalIgnoreCase))
                {
                    res["changed"] = false;
                    return res;
                }

                MigrateDataDir(newDir);
                res["changed"] = true;
                res["dataPath"] = this.dataDir;
                return res;
            }
        }

        void MigrateDataDir(string newDir)
        {
            string newMedia = Path.Combine(newDir, "media");
            string targetStore = Path.Combine(newDir, "store.json");
            string targetBackup = Path.Combine(newDir, "store.backup.json");
            if (newDir.Equals(this.mediaDir, StringComparison.OrdinalIgnoreCase) ||
                newDir.StartsWith(this.mediaDir + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase))
                throw new IOException("请选择当前附件目录以外的位置。");
            if (File.Exists(targetStore) || File.Exists(targetBackup) || File.Exists(Path.Combine(newDir, DesktopDraftFile)) ||
                (Directory.Exists(newMedia) && Directory.GetFileSystemEntries(newMedia).Length != 0))
                throw new IOException("目标目录已有笔记库或附件。请选择空文件夹，以保留两处的数据。");

            Directory.CreateDirectory(newMedia);
            List<string> copied = new List<string>();
            string temp = Path.Combine(newDir, ".memo-migration-" + Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                List<string> sources = new List<string>(Directory.GetFiles(this.mediaDir));
                if (File.Exists(this.backupPath)) sources.Add(this.backupPath);
                string draftPath = Path.Combine(dataDir, DesktopDraftFile);
                if (File.Exists(draftPath)) sources.Add(draftPath);
                sources.Add(this.storePath);
                foreach (string source in sources)
                {
                    string parent = string.Equals(Path.GetDirectoryName(source), this.mediaDir, StringComparison.OrdinalIgnoreCase)
                        ? newMedia : newDir;
                    string destination = Path.Combine(parent, Path.GetFileName(source));
                    using (Stream input = File.OpenRead(source))
                    using (Stream output = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        input.CopyTo(output);
                    File.Move(temp, destination);
                    copied.Add(destination);
                }
                SaveConfiguredDataDir(newDir);
            }
            catch
            {
                foreach (string path in copied) File.Delete(path);
                throw;
            }
            finally { if (File.Exists(temp)) File.Delete(temp); }
            SetActiveDataDir(newDir);
        }

        object CmdLoadStore(bool backup)
        {
            string storeJson = null;
            // Only a missing file means a new library. Read errors must reach the caller.
            try { storeJson = File.ReadAllText(backup ? this.backupPath : this.storePath, new UTF8Encoding(false, true)); }
            catch (FileNotFoundException) { }

            List<Dictionary<string, object>> migrated = new List<Dictionary<string, object>>();
            if (backup && storeJson == null)
            {
                string oldNotesDir = Path.Combine(this.baseDir, "notes");
                if (Directory.Exists(oldNotesDir))
                {
                    CollectLegacyTxtNotes(oldNotesDir, false, migrated);
                    string oldTrashDir = Path.Combine(oldNotesDir, "已删除");
                    if (Directory.Exists(oldTrashDir))
                    {
                        CollectLegacyTxtNotes(oldTrashDir, true, migrated);
                    }
                }
            }

            Dictionary<string, object> res = new Dictionary<string, object>();
            res["storeJson"] = storeJson;
            res["migratedNotes"] = migrated;
            res["dataPath"] = this.dataDir;
            res["appVersion"] = BuildVersion.Current;
            return res;
        }

        static void CollectLegacyTxtNotes(string dir, bool trashed, List<Dictionary<string, object>> list)
        {
            DateTime epoch = new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc);
            foreach (string file in Directory.GetFiles(dir, "*.txt"))
            {
                try
                {
                    string content = File.ReadAllText(file, Encoding.UTF8);
                    if (string.IsNullOrWhiteSpace(content)) continue;
                    long ts = (long)(File.GetLastWriteTimeUtc(file) - epoch).TotalMilliseconds;
                    Dictionary<string, object> item = new Dictionary<string, object>();
                    item["content"] = content;
                    item["modified"] = ts;
                    item["trashed"] = trashed;
                    list.Add(item);
                }
                catch { }
            }
        }

        object CmdSaveStore(Dictionary<string, object> p)
        {
            string content = p.ContainsKey("json") ? Convert.ToString(p["json"]) : "";
            if (string.IsNullOrEmpty(content)) return new Dictionary<string, object>();

            string tmp = this.storePath + ".tmp";
            string backupTmp = this.backupPath + ".tmp";
            bool secureBackup = p.ContainsKey("secureBackup") && Convert.ToBoolean(p["secureBackup"]);
            bool preserveBackup = p.ContainsKey("preserveBackup") && Convert.ToBoolean(p["preserveBackup"]);
            try
            {
                File.WriteAllText(tmp, content, new UTF8Encoding(false));
                if (secureBackup)
                {
                    // Do not rotate the old plaintext store into the recovery copy.
                    // Until the final replace succeeds the original store remains usable.
                    File.Copy(tmp, backupTmp, true);
                    if (File.Exists(this.backupPath)) File.Replace(backupTmp, this.backupPath, null, true);
                    else File.Move(backupTmp, this.backupPath);
                }
                if (File.Exists(this.storePath)) File.Replace(tmp, this.storePath, secureBackup || preserveBackup ? null : this.backupPath, true);
                else File.Move(tmp, this.storePath);
            }
            finally
            {
                if (File.Exists(tmp)) File.Delete(tmp);
                if (File.Exists(backupTmp)) File.Delete(backupTmp);
            }
            Dictionary<string, object> res = new Dictionary<string, object>();
            res["ok"] = true;
            return res;
        }

        object CmdSaveMedia(Dictionary<string, object> p)
        {
            string ext = p.ContainsKey("ext") ? Convert.ToString(p["ext"]).ToLowerInvariant() : "png";
            ext = ext.TrimStart('.');
            if (ext != "png" && ext != "jpg" && ext != "jpeg" && ext != "gif" && ext != "webp" && ext != "bmp")
            {
                ext = "png";
            }
            string prefix = (p.ContainsKey("sketch") && Convert.ToBoolean(p["sketch"])) ? "sketch_" : "";
            string b64 = p.ContainsKey("base64") ? Convert.ToString(p["base64"]) : "";
            byte[] bytes = Convert.FromBase64String(b64);
            string fileName = prefix + DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + "." + ext;
            using (Stream src = new MemoryStream(bytes)) folderMedia.Write(mediaDir, fileName, src, IsPrivateMedia(p));

            Dictionary<string, object> res = new Dictionary<string, object>();
            res["fileName"] = fileName;
            res["url"] = "https://media.memo/" + fileName;
            return res;
        }

        object CmdPickImages(bool privateMedia)
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "选择要插入的图片";
                dlg.Filter = "图片文件 (*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp)|*.png;*.jpg;*.jpeg;*.gif;*.webp;*.bmp|所有文件 (*.*)|*.*";
                dlg.Multiselect = true;
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    foreach (string src in dlg.FileNames)
                    {
                        try { list.Add(CopyLocalFileToMedia(src, privateMedia)); } catch { }
                    }
                }
            }
            return list;
        }

        object CmdExportFile(Dictionary<string, object> p)
        {
            string defaultName = p.ContainsKey("defaultName") ? Convert.ToString(p["defaultName"]) : "备忘录.md";
            string content = p.ContainsKey("content") ? Convert.ToString(p["content"]) : "";
            string filter = p.ContainsKey("filter") ? Convert.ToString(p["filter"]) : "Markdown 文件 (*.md)|*.md|所有文件 (*.*)|*.*";

            Dictionary<string, object> res = new Dictionary<string, object>();
            using (SaveFileDialog dlg = new SaveFileDialog())
            {
                dlg.Title = "导出备忘录";
                dlg.FileName = defaultName;
                dlg.Filter = filter;
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    File.WriteAllText(dlg.FileName, content, new UTF8Encoding(false));
                    res["saved"] = true;
                    res["path"] = dlg.FileName;
                    return res;
                }
            }
            res["saved"] = false;
            return res;
        }

        static void OpenSafeExternalUrl(string url)
        {
            if (string.IsNullOrEmpty(url)) return;
            if (url.StartsWith("http://", StringComparison.OrdinalIgnoreCase) ||
                url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                url.StartsWith("mailto:", StringComparison.OrdinalIgnoreCase))
            {
                try
                {
                    Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
                }
                catch { }
            }
        }

        void ApplyWindowTheme(bool dark)
        {
            try
            {
                int val = dark ? 1 : 0;
                if (DwmSetWindowAttribute(this.Handle, 20, ref val, sizeof(int)) != 0)
                {
                    DwmSetWindowAttribute(this.Handle, 19, ref val, sizeof(int));
                }
                Color bg = dark ? Color.FromArgb(28, 28, 30) : Color.FromArgb(242, 242, 247);
                this.BackColor = bg;
                this.webView.DefaultBackgroundColor = Color.FromArgb(255, bg.R, bg.G, bg.B);
            }
            catch { }
        }

        void RestoreWindowBounds()
        {
            try
            {
                if (!File.Exists(this.winStatePath)) return;
                Dictionary<string, object> s = this.json.Deserialize<Dictionary<string, object>>(File.ReadAllText(this.winStatePath, Encoding.UTF8));
                if (s == null) return;
                int x = Convert.ToInt32(s["x"]);
                int y = Convert.ToInt32(s["y"]);
                int w = Convert.ToInt32(s["w"]);
                int h = Convert.ToInt32(s["h"]);
                bool max = s.ContainsKey("max") && Convert.ToBoolean(s["max"]);
                if (s.ContainsKey("desktopMonitor")) desktopLayout.Monitor = Convert.ToString(s["desktopMonitor"]);
                if (s.ContainsKey("desktopRight")) desktopLayout.Right = Convert.ToBoolean(s["desktopRight"]);
                if (s.ContainsKey("desktopFraction"))
                    desktopLayout.Fraction = Math.Max(0, Math.Min(1, Convert.ToDouble(s["desktopFraction"])));
                if (s.ContainsKey("desktopHasPos")) desktopLayout.HasPos = Convert.ToBoolean(s["desktopHasPos"]);
                if (s.ContainsKey("desktopXRatio"))
                    desktopLayout.XRatio = Math.Max(0, Math.Min(1, Convert.ToDouble(s["desktopXRatio"])));
                if (s.ContainsKey("desktopYRatio"))
                    desktopLayout.YRatio = Math.Max(0, Math.Min(1, Convert.ToDouble(s["desktopYRatio"])));
                if (s.ContainsKey("desktopWidth")) desktopLayout.Width = Convert.ToInt32(s["desktopWidth"]);
                if (s.ContainsKey("desktopHeight")) desktopLayout.Height = Convert.ToInt32(s["desktopHeight"]);
                Rectangle rect = new Rectangle(x, y, w, h);
                bool visibleOnScreen = false;
                foreach (Screen sc in Screen.AllScreens)
                {
                    if (sc.WorkingArea.IntersectsWith(rect)) { visibleOnScreen = true; break; }
                }
                if (visibleOnScreen && w >= 600 && h >= 400)
                {
                    this.StartPosition = FormStartPosition.Manual;
                    this.Bounds = rect;
                }
                if (max) this.WindowState = FormWindowState.Maximized;
            }
            catch { }
        }

        void SaveWindowBounds()
        {
            try
            {
                Rectangle b = this.WindowState == FormWindowState.Normal ? this.Bounds : this.RestoreBounds;
                Dictionary<string, object> s = new Dictionary<string, object>();
                s["x"] = b.X;
                s["y"] = b.Y;
                s["w"] = b.Width;
                s["h"] = b.Height;
                s["max"] = (this.WindowState == FormWindowState.Maximized);
                s["desktopMonitor"] = desktopLayout.Monitor;
                s["desktopRight"] = desktopLayout.Right;
                s["desktopFraction"] = desktopLayout.Fraction;
                s["desktopHasPos"] = desktopLayout.HasPos;
                s["desktopXRatio"] = desktopLayout.XRatio;
                s["desktopYRatio"] = desktopLayout.YRatio;
                s["desktopWidth"] = desktopLayout.Width;
                s["desktopHeight"] = desktopLayout.Height;
                File.WriteAllText(this.winStatePath, this.json.Serialize(s), new UTF8Encoding(false));
            }
            catch { }
        }

        void OnFormClosingHandler(object sender, FormClosingEventArgs e)
        {
            SaveWindowBounds();
            if (e.CloseReason == CloseReason.UserClosing && this.closeToTray && !this.allowRealExit)
            {
                e.Cancel = true;
                this.Hide();
                return;
            }
            if (uiReady && e.CloseReason == CloseReason.UserClosing && !updateStarted && !closeSaveComplete)
            {
                e.Cancel = true;
                if (!awaitingCloseSave)
                {
                    awaitingCloseSave = true;
                    SendHostEvent("beforeClose", null);
                }
                return;
            }
            if (this.hotkeyRegistered)
            {
                try { UnregisterHotKey(this.Handle, HOTKEY_ID); } catch { }
                this.hotkeyRegistered = false;
            }
            DiscardUpdateInstaller();
            if (desktopNote != null) desktopNote.Dispose();
            this.trayIcon.Visible = false;
            this.trayIcon.ContextMenuStrip.Dispose();
            this.trayIcon.Dispose();
        }
    }

    // The stock drop-down recalculates its padding for an image column, even when hidden.
    sealed class TrayMenu : ContextMenuStrip
    {
        readonly int verticalInset;
        public TrayMenu(int verticalInset)
        {
            this.verticalInset = verticalInset;
            Padding = DefaultPadding;
        }

        protected override Padding DefaultPadding { get { return new Padding(1, verticalInset, 1, verticalInset); } }
    }

    sealed class TrayMenuRenderer : ToolStripRenderer
    {
        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
        {
            e.Graphics.Clear(SystemInformation.HighContrast ? SystemColors.Menu : Color.FromArgb(255, 254, 250));
        }

        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            Color edge = SystemInformation.HighContrast ? SystemColors.MenuText : Color.FromArgb(222, 218, 210);
            using (Pen pen = new Pen(edge))
                e.Graphics.DrawRectangle(pen, 0, 0, e.ToolStrip.Width - 1, e.ToolStrip.Height - 1);
        }

        static void RoundedBox(Graphics g, RectangleF rect, float radius, Color fill, Color edge)
        {
            float d = radius * 2;
            using (GraphicsPath path = new GraphicsPath())
            {
                path.AddArc(rect.Left, rect.Top, d, d, 180, 90);
                path.AddArc(rect.Right - d, rect.Top, d, d, 270, 90);
                path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
                path.AddArc(rect.Left, rect.Bottom - d, d, d, 90, 90);
                path.CloseFigure();
                using (SolidBrush brush = new SolidBrush(fill)) g.FillPath(brush, path);
                if (!edge.IsEmpty)
                    using (Pen pen = new Pen(edge)) g.DrawPath(pen, path);
            }
        }

        protected override void OnRenderMenuItemBackground(ToolStripItemRenderEventArgs e)
        {
            if (!e.Item.Selected && !e.Item.Pressed) return;
            Color edge = Color.Empty, fill;
            bool pressed = e.Item.Pressed;
            if (SystemInformation.HighContrast) fill = SystemColors.Highlight;
            else if (e.Item.Name == "quick")
            {
                fill = pressed ? Color.FromArgb(249, 231, 182) : Color.FromArgb(255, 243, 212);
                edge = Color.FromArgb(234, 211, 147);
            }
            else if (e.Item.Name == "exit") fill = pressed ? Color.FromArgb(248, 216, 214) : Color.FromArgb(252, 236, 235);
            else fill = pressed ? Color.FromArgb(229, 229, 223) : Color.FromArgb(239, 239, 234);

            Graphics g = e.Graphics;
            float s = g.DpiX / 96f;
            GraphicsState state = g.Save();
            g.SmoothingMode = SmoothingMode.AntiAlias;
            RoundedBox(g, new RectangleF(5*s, s, e.Item.Width - 10*s, e.Item.Height - 2*s), 6*s, fill, edge);
            g.Restore(state);
        }

        void DrawIcon(Graphics g, ToolStripItem item, Color ink, float scale)
        {
            GraphicsState state = g.Save();
            g.TranslateTransform(15 * scale, (item.Height - 16 * scale) / 2f);
            g.ScaleTransform(scale, scale);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            using (Pen pen = new Pen(ink, 1.4f))
            {
                pen.StartCap = pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                if (item.Name == "exit")
                {
                    g.DrawLine(pen, 4, 4, 12, 12);
                    g.DrawLine(pen, 12, 4, 4, 12);
                }
                else if (item.Name == "quick")
                {
                    using (GraphicsPath sheet = new GraphicsPath())
                    {
                        sheet.AddLines(new PointF[] { new PointF(10,3), new PointF(3,3), new PointF(2,4),
                            new PointF(2,14), new PointF(3,15), new PointF(10,15), new PointF(13,12), new PointF(13,8) });
                        if (!SystemInformation.HighContrast)
                            using (SolidBrush tint = new SolidBrush(Color.FromArgb(44, ink))) g.FillPath(tint, sheet);
                        g.DrawPath(pen, sheet);
                    }
                    g.DrawLines(pen, new Point[] { new Point(10,14), new Point(10,12), new Point(12,12) });
                    g.DrawLines(pen, new Point[] { new Point(9,6), new Point(13,2), new Point(15,4), new Point(11,8), new Point(8,9), new Point(9,6) });
                }
                else if (item.Name == "desktop")
                {
                    using (GraphicsPath card = new GraphicsPath())
                    {
                        card.AddLines(new PointF[] { new PointF(2.5f, 2), new PointF(13.5f, 2), new PointF(13.5f, 10.5f),
                            new PointF(9.5f, 14.5f), new PointF(2.5f, 14.5f) });
                        card.CloseFigure();
                        g.DrawPath(pen, card);
                    }
                    g.DrawLines(pen, new PointF[] { new PointF(9.5f, 14.5f), new PointF(9.5f, 10.5f), new PointF(13.5f, 10.5f) });
                }
                else
                {
                    RoundedBox(g, new RectangleF(2.5f, 1.5f, 11, 13), 2, Color.Transparent, ink);
                    g.DrawLine(pen, 5, 6, 11, 6);
                    g.DrawLine(pen, 5, 9.5f, 9, 9.5f);
                }
            }
            g.Restore(state);
        }

        protected override void OnRenderItemText(ToolStripItemTextRenderEventArgs e)
        {
            // Draw label and shortcut together so the keycap cannot overlap the label.
            if (e.Text != e.Item.Text) return;
            ToolStripMenuItem item = (ToolStripMenuItem)e.Item;
            Graphics g = e.Graphics;
            float s = g.DpiX / 96f;
            bool selected = item.Selected || item.Pressed;
            bool contrast = SystemInformation.HighContrast;
            Color systemInk = selected ? SystemColors.HighlightText : SystemColors.MenuText;
            Color ink = contrast ? systemInk : Color.FromArgb(29, 29, 31);
            Color icon = contrast ? systemInk : Color.FromArgb(99, 99, 102);
            if (!contrast && item.Name == "quick") icon = Color.FromArgb(154, 103, 0);
            if (!contrast && item.Name == "exit")
            {
                ink = selected ? Color.FromArgb(180, 35, 24) : Color.FromArgb(90, 90, 94);
                icon = selected ? ink : Color.FromArgb(120, 120, 125);
            }
            DrawIcon(g, item, icon, s);
            int right = item.Width - (int)Math.Round(13*s);
            const TextFormatFlags flags = TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix |
                TextFormatFlags.SingleLine | TextFormatFlags.NoPadding;
            string shortcut = item.ShortcutKeyDisplayString;
            if (!string.IsNullOrEmpty(shortcut))
            {
                using (Font font = new Font("Segoe UI", Math.Max(8f, e.TextFont.SizeInPoints - 1)))
                {
                    Size text = TextRenderer.MeasureText(g, shortcut, font, Size.Empty, flags);
                    int width = text.Width + (int)Math.Ceiling(12*s);
                    int height = Math.Max(text.Height, (int)Math.Round(18*s));
                    Rectangle cap = new Rectangle(right - width, (item.Height - height) / 2, width, height);
                    Color fill = contrast ? Color.Transparent : selected ? Color.FromArgb(252, 235, 192) : Color.FromArgb(246, 244, 238);
                    Color edge = contrast ? systemInk : selected ? Color.FromArgb(222, 198, 129) : Color.FromArgb(226, 222, 211);
                    Color textColor = contrast ? systemInk : selected ? Color.FromArgb(110, 75, 0) : Color.FromArgb(99, 99, 102);
                    GraphicsState state = g.Save();
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    RoundedBox(g, cap, 4*s, fill, edge);
                    g.Restore(state);
                    TextRenderer.DrawText(g, shortcut, font, cap, textColor, flags | TextFormatFlags.HorizontalCenter);
                    right = cap.Left - (int)Math.Round(20*s);
                }
            }
            int left = (int)Math.Round(41*s);
            TextRenderer.DrawText(g, e.Text, e.TextFont, Rectangle.FromLTRB(left, 0, right, item.Height), ink, flags);
        }

        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
        {
            int inset = (int)Math.Round(14 * e.Graphics.DpiX / 96f);
            int y = e.Item.Height / 2;
            using (Pen pen = new Pen(SystemInformation.HighContrast ? SystemColors.MenuText : Color.FromArgb(235, 231, 223)))
                e.Graphics.DrawLine(pen, inset, y, e.Item.Width - inset, y);
        }
    }

    /* ---------------- 悬浮迷你「快速备忘录」窗口 (Quick Note) ---------------- */
    sealed class QuickNoteForm : Form
    {
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int attrValue, int attrSize);

        [DllImport("user32.dll")]
        static extern IntPtr SendMessage(IntPtr hWnd, int msg, IntPtr wParam, IntPtr lParam);

        readonly TextBox txtBox;
        readonly Panel accentBar;
        readonly Panel bottomBar;
        readonly Label tip;
        readonly Button btnOpenMain;
        readonly Button btnSave;
        public bool HasDraft { get { return !string.IsNullOrWhiteSpace(txtBox.Text); } }
        readonly Action<string, bool> onSave;
        readonly float s;
        bool dark;

        int S(int v) { return (int)Math.Round(v * s); }

        public QuickNoteForm(float dpiScale, Icon icon, Action<string, bool> onSave)
        {
            this.s = dpiScale;
            this.onSave = onSave;

            Text = "快速备忘录";
            FormBorderStyle = FormBorderStyle.FixedToolWindow;
            TopMost = true;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            ClientSize = new Size(S(360), S(245));
            BackColor = Color.FromArgb(255, 253, 245);
            Font = new Font("Microsoft YaHei UI", 10f);
            KeyPreview = true;
            if (icon != null) Icon = icon;

            this.accentBar = new Panel
            {
                Dock = DockStyle.Top,
                Height = S(4),
                BackColor = Color.FromArgb(245, 184, 0)
            };

            this.bottomBar = new Panel
            {
                Dock = DockStyle.Bottom,
                Height = S(42),
                BackColor = Color.FromArgb(248, 246, 238),
                Padding = new Padding(S(10), S(6), S(10), S(6))
            };

            this.tip = new Label
            {
                Text = "Ctrl+Enter 保存 · Esc 隐藏",
                ForeColor = Color.FromArgb(142, 142, 147),
                Font = new Font("Microsoft YaHei UI", 8.5f),
                Dock = DockStyle.Left,
                AutoSize = false,
                Width = S(175),
                TextAlign = ContentAlignment.MiddleLeft
            };

            this.btnOpenMain = new Button
            {
                Text = "主窗口编辑",
                Dock = DockStyle.Right,
                Width = S(84),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.White,
                ForeColor = Color.FromArgb(60, 60, 67),
                Font = new Font("Microsoft YaHei UI", 8.5f),
                Cursor = Cursors.Hand
            };
            btnOpenMain.FlatAppearance.BorderColor = Color.FromArgb(215, 215, 220);
            btnOpenMain.Click += delegate { CommitNote(true); };

            Panel gap = new Panel { Dock = DockStyle.Right, Width = S(6) };

            this.btnSave = new Button
            {
                Text = "保存",
                Dock = DockStyle.Right,
                Width = S(68),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(245, 184, 0),
                ForeColor = Color.FromArgb(29, 29, 31),
                Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold),
                Cursor = Cursors.Hand
            };
            btnSave.FlatAppearance.BorderSize = 0;
            btnSave.Click += delegate { CommitNote(false); };

            bottomBar.Controls.Add(tip);
            bottomBar.Controls.Add(btnOpenMain);
            bottomBar.Controls.Add(gap);
            bottomBar.Controls.Add(btnSave);

            Panel bodyWrap = new Panel
            {
                Dock = DockStyle.Fill,
                Padding = new Padding(S(14), S(10), S(14), S(8))
            };

            this.txtBox = new TextBox
            {
                Multiline = true,
                AcceptsReturn = true,
                WordWrap = true,
                BorderStyle = BorderStyle.None,
                BackColor = Color.FromArgb(255, 253, 245),
                ForeColor = Color.FromArgb(29, 29, 31),
                Font = new Font("Microsoft YaHei UI", 10.5f),
                ScrollBars = ScrollBars.None,
                Dock = DockStyle.Fill
            };
            this.txtBox.MouseWheel += delegate(object sender, MouseEventArgs e)
            {
                if (e.Delta != 0 && this.txtBox.IsHandleCreated)
                    SendMessage(this.txtBox.Handle, 0x00B6, IntPtr.Zero, (IntPtr)(e.Delta > 0 ? -2 : 2));
            };
            bodyWrap.Controls.Add(this.txtBox);

            Controls.Add(bodyWrap);
            Controls.Add(bottomBar);
            Controls.Add(accentBar);
            ApplyTheme();

            this.KeyDown += delegate(object sender, KeyEventArgs e)
            {
                if (e.Control && e.KeyCode == Keys.Enter)
                {
                    e.SuppressKeyPress = true;
                    CommitNote(false);
                }
                else if (e.KeyCode == Keys.Escape)
                {
                    e.SuppressKeyPress = true;
                    this.Hide();
                }
            };

            this.FormClosing += delegate(object sender, FormClosingEventArgs e)
            {
                if (e.CloseReason == CloseReason.UserClosing)
                {
                    e.Cancel = true;
                    this.Hide();
                }
            };
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            ApplyTitleBarTheme();
        }

        public void SetTheme(bool darkTheme)
        {
            this.dark = darkTheme;
            ApplyTheme();
            if (IsHandleCreated) ApplyTitleBarTheme();
        }

        void ApplyTitleBarTheme()
        {
            try
            {
                int val = dark ? 1 : 0;
                if (DwmSetWindowAttribute(Handle, 20, ref val, sizeof(int)) != 0)
                    DwmSetWindowAttribute(Handle, 19, ref val, sizeof(int));
                int round = 2;
                DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
            }
            catch { }
        }

        void ApplyTheme()
        {
            if (SystemInformation.HighContrast)
            {
                BackColor = SystemColors.Window;
                txtBox.BackColor = SystemColors.Window;
                txtBox.ForeColor = SystemColors.WindowText;
                bottomBar.BackColor = SystemColors.Control;
                tip.ForeColor = SystemColors.GrayText;
                btnOpenMain.BackColor = SystemColors.ButtonFace;
                btnOpenMain.ForeColor = SystemColors.ControlText;
                btnOpenMain.FlatAppearance.BorderColor = SystemColors.WindowFrame;
                accentBar.BackColor = SystemColors.Highlight;
                btnSave.BackColor = SystemColors.Highlight;
                btnSave.ForeColor = SystemColors.HighlightText;
                return;
            }
            Color bg = dark ? Color.FromArgb(30, 30, 32) : Color.FromArgb(255, 253, 244);
            Color fg = dark ? Color.FromArgb(245, 245, 247) : Color.FromArgb(29, 29, 31);
            Color barBg = dark ? Color.FromArgb(38, 38, 41) : Color.FromArgb(248, 245, 234);
            Color accent = dark ? Color.FromArgb(255, 214, 10) : Color.FromArgb(245, 184, 0);
            BackColor = bg;
            txtBox.BackColor = bg;
            txtBox.ForeColor = fg;
            bottomBar.BackColor = barBg;
            tip.ForeColor = dark ? Color.FromArgb(168, 168, 174) : Color.FromArgb(128, 128, 134);
            accentBar.BackColor = accent;
            btnSave.BackColor = accent;
            btnSave.ForeColor = Color.FromArgb(29, 29, 31);
            btnOpenMain.BackColor = dark ? Color.FromArgb(52, 52, 56) : Color.White;
            btnOpenMain.ForeColor = dark ? Color.FromArgb(235, 235, 240) : Color.FromArgb(60, 60, 67);
            btnOpenMain.FlatAppearance.BorderColor = dark ? Color.FromArgb(78, 78, 84) : Color.FromArgb(215, 215, 220);
        }

        public void PopupAtCorner()
        {
            Rectangle wa = Screen.FromPoint(Cursor.Position).WorkingArea;
            this.Location = new Point(wa.Right - this.Width - S(18), wa.Bottom - this.Height - S(18));
            if (!this.Visible) this.Show();
            this.Activate();
            this.txtBox.Focus();
        }

        void CommitNote(bool openInMain)
        {
            if (txtBox.ReadOnly) return;
            string content = this.txtBox.Text.Trim();
            if (string.IsNullOrEmpty(content))
            {
                this.Hide();
                if (openInMain && this.onSave != null) this.onSave("", true);
                return;
            }
            this.txtBox.ReadOnly = true;
            this.Hide();
            if (this.onSave != null) this.onSave(content, openInMain);
        }

        public void FinishSave(bool saved)
        {
            if (!txtBox.ReadOnly) return;
            txtBox.ReadOnly = false;
            if (saved) txtBox.Clear();
            else PopupAtCorner();
        }
    }
}
