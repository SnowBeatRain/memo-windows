using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

[assembly: AssemblyTitle("备忘录")]
[assembly: AssemblyProduct("备忘录")]
[assembly: AssemblyCompany("Local Memo")]
[assembly: AssemblyVersion("2.0.0.0")]
[assembly: AssemblyFileVersion("2.0.0.0")]

namespace MemoV2
{
    static class Program
    {
        public const string AppTitle = "备忘录";
        public const string RegKeyPath = @"Software\KeleMemoApp";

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
        float dpiScale = 1.0f;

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

            try { this.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }

            RestoreWindowBounds();

            this.webView = new WebView2();
            this.webView.Dock = DockStyle.Fill;
            this.webView.DefaultBackgroundColor = Color.FromArgb(255, 242, 242, 247);
            this.Controls.Add(this.webView);

            this.Load += OnFormLoad;
            this.FormClosing += OnFormClosingSaveBounds;
        }

        string ResolveConfiguredDataDir()
        {
            // 1. 若当前目录与注册表中记录的安装目录一致，优先读取注册表中的用户数据目录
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

            // 2. 读取 app\storage.json 配置文件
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

            // 3. 便携模式兜底：当前程序目录下的 data 文件夹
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
            if (reqId == 0 || this.webView.CoreWebView2 == null) return;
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
                case "importMarkdown":
                    return CmdImportMarkdown();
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
                default:
                    return new Dictionary<string, object>();
            }
        }

        object CmdChangeDataFolder()
        {
            Dictionary<string, object> res = new Dictionary<string, object>();
            using (FolderBrowserDialog dlg = new FolderBrowserDialog())
            {
                dlg.Description = "选择备忘录数据存储文件夹（现有备忘录与图片将自动迁移至新位置）";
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
            string b64 = p.ContainsKey("base64") ? Convert.ToString(p["base64"]) : "";
            byte[] bytes = Convert.FromBase64String(b64);
            string fileName = DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + "." + ext;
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
                        try
                        {
                            string ext = Path.GetExtension(src).ToLowerInvariant();
                            if (string.IsNullOrEmpty(ext)) ext = ".png";
                            string fileName = DateTime.Now.ToString("yyyyMMdd_HHmmss_") + Guid.NewGuid().ToString("N").Substring(0, 8) + ext;
                            string dest = Path.Combine(this.mediaDir, fileName);
                            File.Copy(src, dest, true);
                            Dictionary<string, object> item = new Dictionary<string, object>();
                            item["fileName"] = fileName;
                            item["url"] = "https://media.memo/" + fileName;
                            list.Add(item);
                        }
                        catch { }
                    }
                }
            }
            return list;
        }

        object CmdImportMarkdown()
        {
            List<Dictionary<string, object>> list = new List<Dictionary<string, object>>();
            using (OpenFileDialog dlg = new OpenFileDialog())
            {
                dlg.Title = "导入 Markdown 或文本备忘录";
                dlg.Filter = "Markdown 与文本文件 (*.md;*.markdown;*.txt)|*.md;*.markdown;*.txt|所有文件 (*.*)|*.*";
                dlg.Multiselect = true;
                if (dlg.ShowDialog(this) == DialogResult.OK)
                {
                    foreach (string src in dlg.FileNames)
                    {
                        try
                        {
                            Dictionary<string, object> item = new Dictionary<string, object>();
                            item["name"] = Path.GetFileName(src);
                            item["content"] = File.ReadAllText(src, Encoding.UTF8);
                            list.Add(item);
                        }
                        catch { }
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

        void OnFormClosingSaveBounds(object sender, FormClosingEventArgs e)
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
    }
}
