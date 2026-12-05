using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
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
            return Path.GetFullPath(p).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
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
        string storePath;
        string backupPath;
        string winStatePath;

        readonly WebView2 webView;
        readonly JavaScriptSerializer json;
        readonly NotifyIcon trayIcon;
        QuickNoteForm quickForm;

        float dpiScale = 1.0f;
        bool closeToTray = true;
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

            SetActiveDataDir(ResolveConfiguredDataDir());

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
            ContextMenuStrip trayMenu = new ContextMenuStrip();
            ToolStripMenuItem miQuick = new ToolStripMenuItem("新建快速备忘录");
            miQuick.Font = new Font("Microsoft YaHei UI", 9f, FontStyle.Bold);
            miQuick.Click += delegate { ShowQuickNotePopup(); };
            ToolStripMenuItem miShow = new ToolStripMenuItem("打开备忘录主窗口");
            miShow.Click += delegate { RestoreMainWindow(); };
            ToolStripMenuItem miExit = new ToolStripMenuItem("退出备忘录");
            miExit.Click += delegate { ExitApplication(); };
            trayMenu.Items.Add(miQuick);
            trayMenu.Items.Add(miShow);
            trayMenu.Items.Add(new ToolStripSeparator());
            trayMenu.Items.Add(miExit);

            this.trayIcon = new NotifyIcon
            {
                Text = "备忘录 · 双击打开 / 右键速记",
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
            if (this.quickForm != null && !this.quickForm.IsDisposed) this.quickForm.Close();
            this.trayIcon.Visible = false;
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
            if (this.quickForm == null || this.quickForm.IsDisposed)
            {
                this.quickForm = new QuickNoteForm(this.dpiScale, this.Icon, delegate(string text, bool openInMain)
                {
                    SendHostEvent("quickNote", new Dictionary<string, object>
                    {
                        { "content", text },
                        { "openInMain", openInMain }
                    });
                    if (openInMain) RestoreMainWindow();
                });
            }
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
            try
            {
                Directory.CreateDirectory(dir);
            }
            catch
            {
                dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.MyDocuments), "备忘录数据");
                Directory.CreateDirectory(dir);
            }
            this.dataDir = dir;
            this.mediaDir = Path.Combine(this.dataDir, "media");
            this.storePath = Path.Combine(this.dataDir, "store.json");
            this.backupPath = Path.Combine(this.dataDir, "store.backup.json");
            this.winStatePath = Path.Combine(this.dataDir, "window.json");
            Directory.CreateDirectory(this.mediaDir);
        }

        void SaveConfiguredDataDir(string newDir)
        {
            try
            {
                using (RegistryKey k = Registry.CurrentUser.OpenSubKey(Program.RegKeyPath, true))
                {
                    if (k != null)
                    {
                        string inst = Program.NormalizeDir(Convert.ToString(k.GetValue("InstallDir", "")));
                        if (string.Equals(inst, this.baseDir, StringComparison.OrdinalIgnoreCase))
                        {
                            k.SetValue("DataDir", newDir, RegistryValueKind.String);
                        }
                    }
                }
            }
            catch { }

            try
            {
                Dictionary<string, object> cfg = new Dictionary<string, object>();
                cfg["dataDir"] = newDir;
                File.WriteAllText(this.storageCfgPath, this.json.Serialize(cfg), new UTF8Encoding(false));
            }
            catch { }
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
                core.SetVirtualHostNameToFolderMapping("media.memo", this.mediaDir, CoreWebView2HostResourceAccessKind.Allow);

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

        void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            int reqId = 0;
            try
            {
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

                object result = HandleCommand(cmd, payload);
                SendReply(reqId, true, result, null);
            }
            catch (Exception ex)
            {
                if (reqId != 0) SendReply(reqId, false, null, ex.Message);
            }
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
                    return CmdLoadStore();
                case "saveStore":
                    return CmdSaveStore(p);
                case "saveMedia":
                    return CmdSaveMedia(p);
                case "pickImages":
                    return CmdPickImages();
                case "pickFiles":
                    return CmdPickFiles();
                case "saveFile":
                    return CmdSaveFile(p);
                case "openMediaFile":
                    return CmdOpenMediaFile(p, false);
                case "revealMediaFile":
                    return CmdOpenMediaFile(p, true);
                case "importMarkdown":
                    return CmdImportAppleNotes("files");
                case "importAppleNotes":
                    string mode = p.ContainsKey("mode") ? Convert.ToString(p["mode"]) : "files";
                    return CmdImportAppleNotes(mode);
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
                    return new Dictionary<string, object>();
                case "setTrayConfig":
                    if (p.ContainsKey("closeToTray")) this.closeToTray = Convert.ToBoolean(p["closeToTray"]);
                    if (p.ContainsKey("hotkey")) ApplyQuickNoteHotkey(Convert.ToString(p["hotkey"]));
                    Dictionary<string, object> tr = new Dictionary<string, object>();
                    tr["hotkeyActive"] = this.hotkeyRegistered;
                    return tr;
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
        static string SafeExt(string fileNameOrExt)
        {
            string ext = fileNameOrExt.StartsWith(".") ? fileNameOrExt : Path.GetExtension(fileNameOrExt);
            if (string.IsNullOrEmpty(ext)) return ".bin";
            ext = Regex.Replace(ext.ToLowerInvariant(), @"[^.a-z0-9]", "");
            return string.IsNullOrEmpty(ext) || ext == "." ? ".bin" : ext;
        }

        Dictionary<string, object> CopyLocalFileToMedia(string srcPath)
        {
            string origName = Path.GetFileName(srcPath);
            string ext = SafeExt(origName);
            string fileName = DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + ext;
            string dest = Path.Combine(this.mediaDir, fileName);
            File.Copy(srcPath, dest, true);
            long size = new FileInfo(dest).Length;

            Dictionary<string, object> item = new Dictionary<string, object>();
            item["fileName"] = fileName;
            item["origName"] = origName;
            item["size"] = size;
            item["ext"] = ext.TrimStart('.');
            item["url"] = "https://media.memo/" + fileName;
            return item;
        }

        object CmdPickFiles()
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
                        try { list.Add(CopyLocalFileToMedia(src)); } catch { }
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
            string dest = Path.Combine(this.mediaDir, fileName);
            File.WriteAllBytes(dest, bytes);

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
                string full = Path.Combine(this.mediaDir, fn);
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
        object CmdImportAppleNotes(string mode)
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
                        ImportFromZipArchive(dlg.FileName, notesOut);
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
                        ImportDirectoryTree(dlg.SelectedPath, dlg.SelectedPath, notesOut);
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
                                    ImportFromZipArchive(src, notesOut);
                                }
                                else
                                {
                                    Dictionary<string, object> n = ParseSingleNoteFile(src, new string[0], null);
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

        void ImportFromZipArchive(string zipPath, List<Dictionary<string, object>> notesOut)
        {
            string tempDir = Path.Combine(Path.GetTempPath(), "memo_import_" + Guid.NewGuid().ToString("N").Substring(0, 8));
            try
            {
                Directory.CreateDirectory(tempDir);
                ZipFile.ExtractToDirectory(zipPath, tempDir);
                ImportDirectoryTree(tempDir, tempDir, notesOut);
            }
            finally
            {
                try { if (Directory.Exists(tempDir)) Directory.Delete(tempDir, true); } catch { }
            }
        }

        void ImportDirectoryTree(string rootDir, string currentDir, List<Dictionary<string, object>> notesOut)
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
                    Dictionary<string, object> note = ParseSingleNoteFile(rtfMain, folderChain, usedAssets);
                    if (note != null)
                    {
                        note["name"] = Path.GetFileNameWithoutExtension(currentDir);
                        AttachRemainingSiblingMedia(currentDir, usedAssets, note);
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
                Dictionary<string, object> item = ParseSingleNoteFile(nf, folderChain, referencedFiles);
                if (item != null)
                {
                    if (singleNoteBundle)
                    {
                        AttachRemainingSiblingMedia(currentDir, referencedFiles, item);
                        foreach (string sd in subDirs)
                        {
                            string sdn = Path.GetFileName(sd);
                            if (string.Equals(sdn, "attachments", StringComparison.OrdinalIgnoreCase) ||
                                string.Equals(sdn, "media", StringComparison.OrdinalIgnoreCase) ||
                                string.Equals(sdn, "images", StringComparison.OrdinalIgnoreCase))
                            {
                                AttachRemainingSiblingMedia(sd, referencedFiles, item);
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
                ImportDirectoryTree(rootDir, sd, notesOut);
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

        Dictionary<string, object> ParseSingleNoteFile(string filePath, string[] folderChain, HashSet<string> usedAssets)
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
                rawHtml = RewriteHtmlLocalImages(rawHtml, baseDirOfFile, usedAssets);
                item["format"] = "html";
                item["content"] = rawHtml;
                return item;
            }
            if (ext == ".md" || ext == ".markdown")
            {
                string rawMd = File.ReadAllText(filePath, Encoding.UTF8);
                rawMd = RewriteMarkdownLocalImages(rawMd, baseDirOfFile, usedAssets);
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

        string RewriteHtmlLocalImages(string html, string baseFolder, HashSet<string> usedAssets)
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
                        File.WriteAllBytes(Path.Combine(this.mediaDir, fn), bytes);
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
                        Dictionary<string, object> saved = CopyLocalFileToMedia(candidate);
                        return m.Groups[1].Value + Convert.ToString(saved["url"]) + "\" data-file=\"" + Convert.ToString(saved["fileName"]) + m.Groups[3].Value;
                    }
                }
                catch { }
                return m.Value;
            }, RegexOptions.IgnoreCase);
        }

        string RewriteMarkdownLocalImages(string md, string baseFolder, HashSet<string> usedAssets)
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
                        Dictionary<string, object> saved = CopyLocalFileToMedia(candidate);
                        return "![" + m.Groups[1].Value + "](" + Convert.ToString(saved["url"]) + ")";
                    }
                }
                catch { }
                return m.Value;
            });
        }

        void AttachRemainingSiblingMedia(string folder, HashSet<string> usedAssets, Dictionary<string, object> noteItem)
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
                    extra.Add(CopyLocalFileToMedia(f));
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

                string oldStore = this.storePath;
                string oldBackup = this.backupPath;
                string oldMedia = this.mediaDir;

                Directory.CreateDirectory(newDir);
                string newMedia = Path.Combine(newDir, "media");
                Directory.CreateDirectory(newMedia);

                string targetStore = Path.Combine(newDir, "store.json");
                if (File.Exists(oldStore) && !File.Exists(targetStore))
                {
                    File.Copy(oldStore, targetStore, false);
                }
                if (File.Exists(oldBackup) && !File.Exists(Path.Combine(newDir, "store.backup.json")))
                {
                    File.Copy(oldBackup, Path.Combine(newDir, "store.backup.json"), false);
                }
                if (Directory.Exists(oldMedia))
                {
                    foreach (string mf in Directory.GetFiles(oldMedia))
                    {
                        string destMf = Path.Combine(newMedia, Path.GetFileName(mf));
                        if (!File.Exists(destMf)) File.Copy(mf, destMf, false);
                    }
                }

                SetActiveDataDir(newDir);
                SaveConfiguredDataDir(newDir);

                if (this.webView.CoreWebView2 != null)
                {
                    this.webView.CoreWebView2.SetVirtualHostNameToFolderMapping("media.memo", this.mediaDir, CoreWebView2HostResourceAccessKind.Allow);
                }

                res["changed"] = true;
                res["dataPath"] = this.dataDir;
                return res;
            }
        }

        object CmdLoadStore()
        {
            string storeJson = null;
            if (File.Exists(this.storePath))
            {
                try { storeJson = File.ReadAllText(this.storePath, Encoding.UTF8); } catch { }
            }
            if (string.IsNullOrEmpty(storeJson) && File.Exists(this.backupPath))
            {
                try { storeJson = File.ReadAllText(this.backupPath, Encoding.UTF8); } catch { }
            }

            List<Dictionary<string, object>> migrated = new List<Dictionary<string, object>>();
            if (string.IsNullOrEmpty(storeJson))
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
            File.WriteAllText(tmp, content, new UTF8Encoding(false));
            if (File.Exists(this.storePath))
            {
                File.Replace(tmp, this.storePath, this.backupPath, true);
            }
            else
            {
                File.Move(tmp, this.storePath);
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
            string fullPath = Path.Combine(this.mediaDir, fileName);
            File.WriteAllBytes(fullPath, bytes);

            Dictionary<string, object> res = new Dictionary<string, object>();
            res["fileName"] = fileName;
            res["url"] = "https://media.memo/" + fileName;
            return res;
        }

        object CmdPickImages()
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
                        try { list.Add(CopyLocalFileToMedia(src)); } catch { }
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
            if (this.hotkeyRegistered)
            {
                try { UnregisterHotKey(this.Handle, HOTKEY_ID); } catch { }
                this.hotkeyRegistered = false;
            }
            this.trayIcon.Visible = false;
            this.trayIcon.Dispose();
        }
    }

    /* ---------------- 悬浮迷你「快速备忘录」窗口 (Quick Note) ---------------- */
    sealed class QuickNoteForm : Form
    {
        readonly TextBox txtBox;
        readonly Action<string, bool> onSave;
        readonly float s;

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

            Panel accentBar = new Panel
            {
                Dock = DockStyle.Top,
                Height = S(5),
                BackColor = Color.FromArgb(245, 184, 0)
            };

            Panel bottomBar = new Panel
            {
                Dock = DockStyle.Bottom,
                Height = S(42),
                BackColor = Color.FromArgb(248, 246, 238),
                Padding = new Padding(S(10), S(6), S(10), S(6))
            };

            Label tip = new Label
            {
                Text = "Ctrl+Enter 快速保存 · Esc 隐藏",
                ForeColor = Color.FromArgb(142, 142, 147),
                Font = new Font("Microsoft YaHei UI", 8.5f),
                Dock = DockStyle.Left,
                AutoSize = false,
                Width = S(175),
                TextAlign = ContentAlignment.MiddleLeft
            };

            Button btnOpenMain = new Button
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

            Button btnSave = new Button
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
                ScrollBars = ScrollBars.Vertical,
                Dock = DockStyle.Fill
            };
            bodyWrap.Controls.Add(this.txtBox);

            Controls.Add(bodyWrap);
            Controls.Add(bottomBar);
            Controls.Add(accentBar);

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
            string content = this.txtBox.Text.Trim();
            if (string.IsNullOrEmpty(content))
            {
                this.Hide();
                if (openInMain && this.onSave != null) this.onSave("", true);
                return;
            }
            this.txtBox.Clear();
            this.Hide();
            if (this.onSave != null) this.onSave(content, openInMain);
        }
    }
}
