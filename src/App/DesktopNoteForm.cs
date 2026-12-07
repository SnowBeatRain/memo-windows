using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Text;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MemoV2
{
    sealed class DesktopNoteLayout
    {
        public string Monitor = "";
        public bool Right = true;
        public double Fraction = 0.25;
        public bool HasPos;
        public double XRatio = 0.96;
        public double YRatio = 0.08;
        public int Width = 360;
        public int Height = 400;
    }

    sealed class DesktopNoteForm : Form
    {
        [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")] static extern IntPtr GetShellWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint process);
        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        static extern int GetClassName(IntPtr hwnd, StringBuilder buffer, int length);
        [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int cmd);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")]
        static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
        [DllImport("dwmapi.dll")]
        static extern int DwmSetWindowAttribute(IntPtr hwnd, int attr, ref int value, int size);

        public const string PageUrl = "https://app.memo/sticky.html";
        const int HeaderHeight = 38; // matches .st-bar in sticky.css
        const int EdgeWidth = 14;
        const int EdgeHeight = 76;
        const int DefaultWidth = 360;
        const int DefaultHeight = 400;
        const int MinWidth = 296;
        const int MaxWidth = 720;
        const int MinHeight = 232;
        const int MaxHeight = 820;

        readonly float scale;
        readonly CoreWebView2Environment environment;
        readonly Action<CoreWebView2> setupView;
        readonly Action<Dictionary<string, object>> pageAction;
        readonly Action<DesktopNoteLayout> layoutChanged;
        readonly Panel edge;
        readonly Panel card;
        readonly WebView2 view;
        readonly ToolTip tips = new ToolTip();
        readonly Timer desktopTimer = new Timer { Interval = 140 };
        readonly Timer dragTimer = new Timer { Interval = 10 };
        readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };

        bool desktop, peeking, pinnedOnTop, right = true, waitForLeave, manualCollapsed, dark, pageReady;
        bool webDrag, webResize, edgeHovered;
        string resizeDir = "";
        string stateMessage;
        string themeColor = "butter";
        int todoPending = 0;
        int pointerTicks;
        string monitor = "";
        double fraction = .22;
        bool hasPos;
        double xRatio = .96, yRatio = .08;
        int cardWidth = DefaultWidth, cardHeight = DefaultHeight;
        IntPtr lastForeground, returnFocus;
        Control dragSource;
        Point press, offset;
        Rectangle startBounds;
        bool moved;

        int S(int value) { return (int)Math.Round(value * scale); }
        protected override bool ShowWithoutActivation { get { return true; } }
        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams p = base.CreateParams;
                // Passive startup and layer changes must not activate this window.
                p.ExStyle |= 0x80 | 0x08; // WS_EX_TOOLWINDOW | WS_EX_TOPMOST
                p.ClassStyle |= 0x20000; // CS_DROPSHADOW
                return p;
            }
        }

        public DesktopNoteForm(
            float dpiScale,
            CoreWebView2Environment environment,
            Action<CoreWebView2> setupView,
            Action<Dictionary<string, object>> pageAction,
            Action<DesktopNoteLayout> layoutChanged)
        {
            scale = dpiScale;
            this.environment = environment;
            this.setupView = setupView;
            this.pageAction = pageAction;
            this.layoutChanged = layoutChanged;

            Text = "桌面便利贴";
            FormBorderStyle = FormBorderStyle.None;
            MinimumSize = new Size(1, 1);
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            AutoScaleMode = AutoScaleMode.None;
            DoubleBuffered = true;
            Padding = new Padding(1);

            edge = new DoubleBufferedPanel
            {
                Dock = DockStyle.Fill,
                Cursor = Cursors.Hand,
                AccessibleName = "展开桌面便利贴"
            };
            edge.Paint += PaintEdge;
            edge.MouseEnter += delegate { edgeHovered = true; edge.Invalidate(); };
            edge.MouseLeave += delegate { edgeHovered = false; edge.Invalidate(); };
            edge.Click += delegate {
                if (moved) return;
                manualCollapsed = false;
                SetView(desktop, true);
            };
            tips.SetToolTip(edge, "悬停或点击展开便利贴 · 拖动可调整位置");
            BindEdgeDrag(edge);

            // The card is a web page so it shares the main window's styles and rich editing.
            card = new Panel { Dock = DockStyle.Fill };
            view = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = Color.FromArgb(255, 253, 244) };
            card.Controls.Add(view);
            Controls.Add(card);
            Controls.Add(edge);
            ApplyColors();

            desktopTimer.Tick += delegate { FollowDesktop(); };
            dragTimer.Tick += delegate { FollowPointerOp(); };
        }

        sealed class DoubleBufferedPanel : Panel
        {
            public DoubleBufferedPanel()
            {
                DoubleBuffered = true;
                ResizeRedraw = true;
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            int round = 2; // DWMWCP_ROUND on Windows 11; ignored on older systems.
            DwmSetWindowAttribute(Handle, 33, ref round, sizeof(int));
        }

        protected override void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            InitView();
        }

        async void InitView()
        {
            try
            {
                IntPtr unused = view.Handle; // the card starts hidden; the browser still needs a host window
                await view.EnsureCoreWebView2Async(environment);
            }
            catch (Exception) { return; }
            if (IsDisposed || view.CoreWebView2 == null) return;
            CoreWebView2 core = view.CoreWebView2;
            core.NavigationStarting += delegate(object sender, CoreWebView2NavigationStartingEventArgs e) {
                if (e.Uri != PageUrl) e.Cancel = true;
                else pageReady = false;
            };
            core.WebMessageReceived += OnPageMessage;
            setupView(core);
        }

        void OnPageMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (e.Source != PageUrl) return;
            Dictionary<string, object> m;
            try { m = json.Deserialize<Dictionary<string, object>>(e.WebMessageAsJson); }
            catch (ArgumentException) { return; }
            catch (InvalidOperationException) { return; }
            if (m == null || !m.ContainsKey("type")) return;
            string type = Convert.ToString(m["type"]);
            switch (type)
            {
                case "ready":
                    pageReady = true;
                    PostTheme();
                    PostViewState();
                    if (stateMessage != null) Post(stateMessage);
                    break;
                case "dragStart":
                    StartWebDrag();
                    break;
                case "dragEnd":
                    EndPointerOp();
                    break;
                case "resizeStart":
                    StartWebResize(m.ContainsKey("dir") ? Convert.ToString(m["dir"]) : "br");
                    break;
                case "resizeEnd":
                    EndPointerOp();
                    break;
                case "dismiss":
                    Dismiss(true);
                    break;
                case "escape":
                    Dismiss(false);
                    break;
                case "activate":
                    ActivateForm();
                    break;
                default:
                    pageAction(m);
                    break;
            }
        }

        void ActivateForm()
        {
            if (!IsHandleCreated || IsDisposed) return;
            SetForegroundWindow(Handle);
        }

        void Post(string message)
        {
            if (pageReady && !IsDisposed && view.CoreWebView2 != null) view.CoreWebView2.PostWebMessageAsJson(message);
        }

        void PostTheme()
        {
            Post(json.Serialize(new Dictionary<string, object> { { "type", "theme" }, { "dark", dark } }));
        }

        void PostViewState()
        {
            Post(json.Serialize(new Dictionary<string, object> {
                { "type", "viewState" },
                { "desktop", desktop },
                { "peeking", peeking },
                { "pinned", pinnedOnTop }
            }));
        }

        public void SetState(string message, string color, int pendingTodos, bool pinned)
        {
            stateMessage = message;
            if (!string.IsNullOrEmpty(color) && color != themeColor)
            {
                themeColor = color;
                ApplyColors();
            }
            if (pendingTodos != todoPending)
            {
                todoPending = pendingTodos;
                edge.Invalidate();
            }
            if (pinned != pinnedOnTop)
            {
                pinnedOnTop = pinned;
                if (!pinnedOnTop && !desktop && Bounds.Contains(Cursor.Position)) peeking = true;
                Arrange();
                PostViewState();
            }
            Post(message);
        }

        public void SetSaveStatus(bool saved)
        {
            Post(json.Serialize(new Dictionary<string, object> { { "type", "status" }, { "saved", saved } }));
        }

        public void SetTheme(bool darkTheme)
        {
            dark = darkTheme;
            ApplyColors();
            PostTheme();
        }

        void GetStickyPalette(out Color borderColor, out Color bgColor, out Color tabBg, out Color tabInk)
        {
            if (SystemInformation.HighContrast)
            {
                borderColor = SystemColors.WindowText;
                bgColor = SystemColors.Window;
                tabBg = SystemColors.Highlight;
                tabInk = SystemColors.HighlightText;
                return;
            }
            if (dark)
            {
                borderColor = Color.FromArgb(72, 72, 76);
                switch (themeColor)
                {
                    case "paper":
                        bgColor = Color.FromArgb(30, 30, 32);
                        tabBg = Color.FromArgb(255, 214, 10);
                        tabInk = Color.FromArgb(64, 50, 0);
                        break;
                    case "mint":
                        bgColor = Color.FromArgb(26, 37, 32);
                        tabBg = Color.FromArgb(68, 198, 140);
                        tabInk = Color.FromArgb(14, 48, 32);
                        break;
                    case "sky":
                        bgColor = Color.FromArgb(27, 34, 45);
                        tabBg = Color.FromArgb(88, 166, 255);
                        tabInk = Color.FromArgb(14, 40, 72);
                        break;
                    case "lavender":
                        bgColor = Color.FromArgb(36, 31, 45);
                        tabBg = Color.FromArgb(182, 142, 255);
                        tabInk = Color.FromArgb(44, 24, 78);
                        break;
                    case "rose":
                        bgColor = Color.FromArgb(43, 30, 35);
                        tabBg = Color.FromArgb(255, 126, 162);
                        tabInk = Color.FromArgb(74, 20, 38);
                        break;
                    default: // butter
                        bgColor = Color.FromArgb(38, 36, 28);
                        tabBg = Color.FromArgb(255, 214, 10);
                        tabInk = Color.FromArgb(74, 58, 0);
                        break;
                }
                return;
            }
            switch (themeColor)
            {
                case "paper":
                    borderColor = Color.FromArgb(212, 210, 204);
                    bgColor = Color.White;
                    tabBg = Color.FromArgb(245, 184, 0);
                    tabInk = Color.FromArgb(115, 78, 0);
                    break;
                case "mint":
                    borderColor = Color.FromArgb(182, 224, 204);
                    bgColor = Color.FromArgb(243, 251, 247);
                    tabBg = Color.FromArgb(46, 164, 108);
                    tabInk = Color.White;
                    break;
                case "sky":
                    borderColor = Color.FromArgb(182, 208, 242);
                    bgColor = Color.FromArgb(243, 248, 255);
                    tabBg = Color.FromArgb(48, 128, 232);
                    tabInk = Color.White;
                    break;
                case "lavender":
                    borderColor = Color.FromArgb(208, 192, 240);
                    bgColor = Color.FromArgb(248, 245, 255);
                    tabBg = Color.FromArgb(130, 84, 216);
                    tabInk = Color.White;
                    break;
                case "rose":
                    borderColor = Color.FromArgb(238, 192, 205);
                    bgColor = Color.FromArgb(255, 245, 247);
                    tabBg = Color.FromArgb(218, 72, 112);
                    tabInk = Color.White;
                    break;
                default: // butter
                    borderColor = Color.FromArgb(228, 206, 140);
                    bgColor = Color.FromArgb(255, 253, 244);
                    tabBg = Color.FromArgb(245, 184, 0);
                    tabInk = Color.FromArgb(110, 74, 0);
                    break;
            }
        }

        void ApplyColors()
        {
            Color borderColor, bgColor, tabBg, tabInk;
            GetStickyPalette(out borderColor, out bgColor, out tabBg, out tabInk);
            BackColor = borderColor;
            card.BackColor = bgColor;
            view.DefaultBackgroundColor = bgColor;
            edge.BackColor = tabBg;
            edge.ForeColor = tabInk;
            edge.Invalidate();
        }

        void PaintEdge(object sender, PaintEventArgs e)
        {
            Color borderColor, bgColor, tabBg, tabInk;
            GetStickyPalette(out borderColor, out bgColor, out tabBg, out tabInk);
            if (edgeHovered && !SystemInformation.HighContrast)
            {
                tabBg = ControlPaint.Light(tabBg, dark ? 0.14f : 0.18f);
            }
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.Clear(tabBg);

            int w = edge.ClientSize.Width;
            int h = edge.ClientSize.Height;
            int cx = w / 2;
            int cy = h / 2;

            // Subtle interior rim so the handle stays distinct over bright or dark windows.
            using (Pen rim = new Pen(Color.FromArgb(55, tabInk), 1f))
            {
                int rimX = right ? 0 : w - 1;
                g.DrawLine(rim, rimX, S(6), rimX, h - S(6));
            }

            // Three clean grip dots, with an accent dot if unchecked todos remain.
            int dotR = Math.Max(2, S(2));
            int gap = S(7);
            using (SolidBrush br = new SolidBrush(Color.FromArgb(210, tabInk)))
            {
                for (int i = -1; i <= 1; i++)
                {
                    g.FillEllipse(br, cx - dotR / 2f, cy + i * gap - dotR / 2f, dotR, dotR);
                }
            }
            if (todoPending > 0)
            {
                int badgeD = Math.Max(4, S(4));
                using (SolidBrush badgeBr = new SolidBrush(tabInk))
                {
                    g.FillEllipse(badgeBr, cx - badgeD / 2f, S(10), badgeD, badgeD);
                }
            }
        }

        GraphicsPath BuildEdgePath(int w, int h)
        {
            int r = S(8);
            int d = Math.Min(r * 2, Math.Min(w * 2, h));
            GraphicsPath path = new GraphicsPath();
            if (right)
            {
                // Rounded on the left (screen-facing), flush on the right screen edge.
                path.AddArc(0, 0, d, d, 180, 90);
                path.AddLine(d / 2, 0, w, 0);
                path.AddLine(w, 0, w, h);
                path.AddLine(w, h, d / 2, h);
                path.AddArc(0, h - d, d, d, 90, 90);
            }
            else
            {
                // Flush on the left screen edge, rounded on the right (screen-facing).
                path.AddLine(0, 0, w - d / 2, 0);
                path.AddArc(w - d, 0, d, d, 270, 90);
                path.AddArc(w - d, h - d, d, d, 0, 90);
                path.AddLine(w - d / 2, h, 0, h);
            }
            path.CloseFigure();
            return path;
        }

        void UpdateEdgeRegion(bool showCard)
        {
            if (showCard)
            {
                if (Region != null)
                {
                    Region old = Region;
                    Region = null;
                    old.Dispose();
                }
                return;
            }
            using (GraphicsPath path = BuildEdgePath(Width, Height))
            {
                Region old = Region;
                Region = new Region(path);
                if (old != null) old.Dispose();
            }
        }

        public void Present(DesktopNoteLayout layout, bool pinned)
        {
            if (layout != null)
            {
                monitor = layout.Monitor ?? "";
                right = layout.Right;
                fraction = double.IsNaN(layout.Fraction) ? .22 : Math.Max(0, Math.Min(1, layout.Fraction));
                hasPos = layout.HasPos;
                xRatio = double.IsNaN(layout.XRatio) ? .96 : Math.Max(0, Math.Min(1, layout.XRatio));
                yRatio = double.IsNaN(layout.YRatio) ? .08 : Math.Max(0, Math.Min(1, layout.YRatio));
                cardWidth = Math.Max(MinWidth, Math.Min(MaxWidth, layout.Width > 0 ? layout.Width : DefaultWidth));
                cardHeight = Math.Max(MinHeight, Math.Min(MaxHeight, layout.Height > 0 ? layout.Height : DefaultHeight));
            }
            pinnedOnTop = pinned;
            lastForeground = GetForegroundWindow();
            returnFocus = lastForeground;
            desktop = IsDesktopWindow(lastForeground);
            peeking = false;
            Arrange();
            if (!Visible) Show();
            desktopTimer.Start();
            PostViewState();
        }

        static bool IsDesktopWindow(IntPtr hwnd)
        {
            if (hwnd == IntPtr.Zero) return false;
            IntPtr shell = GetShellWindow();
            if (hwnd == shell) return true;
            StringBuilder name = new StringBuilder(64);
            GetClassName(hwnd, name, name.Capacity);
            string cls = name.ToString();
            if (cls != "WorkerW" && cls != "Progman") return false;
            uint owner, explorer;
            GetWindowThreadProcessId(hwnd, out owner);
            GetWindowThreadProcessId(shell, out explorer);
            return owner != 0 && owner == explorer;
        }

        void FollowDesktop()
        {
            IntPtr fg = GetForegroundWindow();
            if (fg == IntPtr.Zero || dragSource != null || webDrag || webResize) return;
            if (fg != lastForeground)
            {
                lastForeground = fg;
                if (fg != Handle)
                {
                    returnFocus = fg;
                    bool onDesk = IsDesktopWindow(fg);
                    if (!onDesk) manualCollapsed = false;
                    SetView(onDesk && !manualCollapsed, false);
                }
            }
            if (fg == Handle) return; // The editor retains focus while typing, including during IME composition.
            if (IsIconic(Handle) || !IsWindowVisible(Handle))
            {
                ShowWindow(Handle, 4); // SW_SHOWNOACTIVATE restores the sticky after Show Desktop.
                Arrange();
            }
            if (desktop || pinnedOnTop) return;
            bool inside = Bounds.Contains(Cursor.Position);
            if (!inside) waitForLeave = false;
            if (inside == peeking || waitForLeave || MouseButtons != MouseButtons.None)
            {
                pointerTicks = 0;
                return;
            }
            if (++pointerTicks >= (peeking ? 3 : 2)) SetView(false, !peeking);
        }

        void SetView(bool onDesktop, bool preview)
        {
            pointerTicks = 0;
            if (desktop == onDesktop && peeking == preview) return;
            desktop = onDesktop;
            peeking = preview;
            Arrange();
            PostViewState();
            if (IsHandleCreated && (desktop || pinnedOnTop))
                SetWindowPos(Handle, new IntPtr(-1), 0, 0, 0, 0, 0x0013); // NOMOVE | NOSIZE | NOACTIVATE
        }

        Screen ActiveScreen()
        {
            return Array.Find(Screen.AllScreens, s => s.DeviceName == monitor) ?? Screen.PrimaryScreen;
        }

        void Arrange()
        {
            bool showCard = desktop || peeking || pinnedOnTop;
            Padding = showCard ? new Padding(1) : Padding.Empty;
            card.Visible = showCard;
            edge.Visible = !showCard;
            if ((dragSource != null || webDrag || webResize) && moved) return;
            Screen screen = ActiveScreen();
            Rectangle area = screen.WorkingArea;
            if (!showCard)
            {
                int ew = Math.Min(area.Width, S(EdgeWidth));
                int eh = Math.Min(area.Height, S(EdgeHeight));
                int ex = right ? area.Right - ew : area.Left;
                int ey = area.Top + (int)Math.Round(fraction * Math.Max(0, area.Height - eh));
                Bounds = new Rectangle(ex, ey, ew, eh);
                UpdateEdgeRegion(false);
                return;
            }
            int w = Math.Min(area.Width, S(cardWidth));
            int h = Math.Min(area.Height, S(cardHeight));
            int x, y;
            if (peeking && !desktop && !pinnedOnTop)
            {
                // Keep peek attached directly to the screen edge so moving the mouse inward stays inside Bounds.
                x = right ? area.Right - w : area.Left;
                y = area.Top + (int)Math.Round(fraction * Math.Max(0, area.Height - h));
            }
            else if (hasPos)
            {
                x = area.Left + (int)Math.Round(xRatio * Math.Max(0, area.Width - w));
                y = area.Top + (int)Math.Round(yRatio * Math.Max(0, area.Height - h));
            }
            else
            {
                int margin = S(20);
                x = right ? Math.Max(area.Left, area.Right - w - margin) : Math.Min(area.Right - w, area.Left + margin);
                y = Math.Min(area.Bottom - h, area.Top + S(44));
            }
            Bounds = new Rectangle(x, y, w, h);
            UpdateEdgeRegion(true);
        }

        DesktopNoteLayout BuildLayout()
        {
            DesktopNoteLayout l = new DesktopNoteLayout();
            l.Monitor = monitor;
            l.Right = right;
            l.Fraction = fraction;
            l.HasPos = hasPos;
            l.XRatio = xRatio;
            l.YRatio = yRatio;
            l.Width = cardWidth;
            l.Height = cardHeight;
            return l;
        }

        void CommitCardGeometry(Point anchorPoint)
        {
            Screen screen = Screen.FromPoint(anchorPoint);
            Rectangle area = screen.WorkingArea;
            monitor = screen.DeviceName;
            int w = Math.Max(S(MinWidth), Math.Min(area.Width, Width));
            int h = Math.Max(S(MinHeight), Math.Min(area.Height, Height));
            int x = Math.Max(area.Left, Math.Min(area.Right - w, Left));
            int y = Math.Max(area.Top, Math.Min(area.Bottom - h, Top));
            int snap = S(16);
            if (Math.Abs(x - area.Left) <= snap) x = area.Left;
            else if (Math.Abs((area.Right - w) - x) <= snap) x = area.Right - w;
            if (Math.Abs(y - area.Top) <= snap) y = area.Top;
            else if (Math.Abs((area.Bottom - h) - y) <= snap) y = area.Bottom - h;

            cardWidth = Math.Max(MinWidth, Math.Min(MaxWidth, (int)Math.Round(w / scale)));
            cardHeight = Math.Max(MinHeight, Math.Min(MaxHeight, (int)Math.Round(h / scale)));
            hasPos = true;
            xRatio = Math.Max(0, Math.Min(1, (double)(x - area.Left) / Math.Max(1, area.Width - w)));
            yRatio = Math.Max(0, Math.Min(1, (double)(y - area.Top) / Math.Max(1, area.Height - h)));
            right = (x + w / 2) >= (area.Left + area.Width / 2);
            fraction = yRatio;
            Arrange();
            layoutChanged(BuildLayout());
        }

        void FinishEdgeDrag(Point mouse)
        {
            Screen screen = Screen.FromPoint(mouse);
            Rectangle area = screen.WorkingArea;
            monitor = screen.DeviceName;
            right = mouse.X >= area.Left + area.Width / 2;
            fraction = Math.Max(0, Math.Min(1, (double)(Top - area.Top) / Math.Max(1, area.Height - Height)));
            Arrange();
            layoutChanged(BuildLayout());
        }

        // The page owns the mouse capture, so drag and resize track the cursor from here.
        void StartWebDrag()
        {
            if (dragSource != null || webDrag || webResize) return;
            webDrag = true;
            moved = false;
            press = Cursor.Position;
            offset = new Point(press.X - Left, press.Y - Top);
            dragTimer.Start();
        }

        void StartWebResize(string dir)
        {
            if (dragSource != null || webDrag || webResize) return;
            webResize = true;
            resizeDir = dir ?? "br";
            moved = false;
            press = Cursor.Position;
            startBounds = Bounds;
            dragTimer.Start();
        }

        void EndPointerOp()
        {
            if (!webDrag && !webResize) return;
            bool wasDrag = webDrag;
            bool wasResize = webResize;
            dragTimer.Stop();
            webDrag = false;
            webResize = false;
            if (moved)
            {
                if (wasResize || wasDrag) CommitCardGeometry(Cursor.Position);
            }
            moved = false;
        }

        void FollowPointerOp()
        {
            bool down = (GetAsyncKeyState(SystemInformation.MouseButtonsSwapped ? 0x02 : 0x01) & 0x8000) != 0;
            Point mouse = Cursor.Position;
            Size threshold = SystemInformation.DragSize;
            if (!moved && (Math.Abs(mouse.X - press.X) >= threshold.Width / 2 || Math.Abs(mouse.Y - press.Y) >= threshold.Height / 2))
                moved = true;

            if (moved)
            {
                if (webDrag)
                {
                    SetWindowPos(Handle, IntPtr.Zero, mouse.X - offset.X, mouse.Y - offset.Y, 0, 0, 0x0015); // NOSIZE | NOZORDER | NOACTIVATE
                }
                else if (webResize)
                {
                    int dx = mouse.X - press.X;
                    int dy = mouse.Y - press.Y;
                    int minW = S(MinWidth), maxW = S(MaxWidth);
                    int minH = S(MinHeight), maxH = S(MaxHeight);
                    int left = startBounds.Left, top = startBounds.Top, width = startBounds.Width, height = startBounds.Height;
                    if (resizeDir.IndexOf('r') >= 0)
                    {
                        width = Math.Max(minW, Math.Min(maxW, startBounds.Width + dx));
                    }
                    else if (resizeDir.IndexOf('l') >= 0)
                    {
                        int newW = Math.Max(minW, Math.Min(maxW, startBounds.Width - dx));
                        left = startBounds.Right - newW;
                        width = newW;
                    }
                    if (resizeDir.IndexOf('b') >= 0)
                    {
                        height = Math.Max(minH, Math.Min(maxH, startBounds.Height + dy));
                    }
                    SetWindowPos(Handle, IntPtr.Zero, left, top, width, height, 0x0014); // NOZORDER | NOACTIVATE
                }
            }

            if (down) return;
            EndPointerOp();
        }

        void BindEdgeDrag(Control handle)
        {
            handle.MouseDown += delegate(object sender, MouseEventArgs e) {
                if (e.Button != MouseButtons.Left || webDrag || webResize) return;
                moved = false;
                dragSource = handle;
                press = handle.PointToScreen(e.Location);
                offset = new Point(press.X - Left, press.Y - Top);
                handle.Capture = true;
            };
            handle.MouseMove += delegate(object sender, MouseEventArgs e) {
                if (dragSource != handle || e.Button != MouseButtons.Left) return;
                Point mouse = handle.PointToScreen(e.Location);
                Size threshold = SystemInformation.DragSize;
                if (!moved && Math.Abs(mouse.X - press.X) < threshold.Width / 2 &&
                    Math.Abs(mouse.Y - press.Y) < threshold.Height / 2) return;
                moved = true;
                Location = new Point(mouse.X - offset.X, mouse.Y - offset.Y);
            };
            handle.MouseUp += delegate(object sender, MouseEventArgs e) {
                if (dragSource != handle || e.Button != MouseButtons.Left) return;
                dragSource = null;
                handle.Capture = false;
                if (!moved) return;
                FinishEdgeDrag(handle.PointToScreen(e.Location));
                BeginInvoke((Action)(() => moved = false));
            };
            handle.MouseCaptureChanged += delegate {
                if (dragSource != handle || handle.Capture || !IsHandleCreated) return;
                BeginInvoke((Action)delegate {
                    if (dragSource != handle || handle.Capture) return;
                    dragSource = null;
                    moved = false;
                    Arrange();
                });
            };
        }

        void Dismiss(bool forceCollapse)
        {
            waitForLeave = true;
            if (forceCollapse && pinnedOnTop)
            {
                pinnedOnTop = false;
                pageAction(new Dictionary<string, object> { { "type", "togglePinOnTop" }, { "pinned", false } });
            }
            if (forceCollapse)
            {
                manualCollapsed = IsDesktopWindow(returnFocus) || desktop;
                desktop = false;
                peeking = false;
                Arrange();
                PostViewState();
            }
            else
            {
                SetView(IsDesktopWindow(returnFocus) && !manualCollapsed, false);
            }
            if (GetForegroundWindow() == Handle && IsWindowVisible(returnFocus) && !IsIconic(returnFocus))
                SetForegroundWindow(returnFocus);
        }

        protected override bool ProcessCmdKey(ref Message msg, Keys keyData)
        {
            if (keyData == Keys.Escape)
            {
                Dismiss(false);
                return true;
            }
            return base.ProcessCmdKey(ref msg, keyData);
        }

        // Clicking the edge strip or the card header only previews or drags. Body controls take focus.
        bool AcceptsFocusAt(Point point)
        {
            if (card == null || !card.Visible) return false;
            Rectangle area = card.RectangleToScreen(card.ClientRectangle);
            return area.Contains(point) && point.Y >= area.Top + S(HeaderHeight);
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == 0x0021 && !AcceptsFocusAt(Cursor.Position))
            {
                m.Result = new IntPtr(3); // MA_NOACTIVATE
                return;
            }
            base.WndProc(ref m);
            if ((m.Msg == 0x007E || m.Msg == 0x001A) && IsHandleCreated && !Disposing && !IsDisposed)
                BeginInvoke((Action)delegate { if (!IsDisposed) { ApplyColors(); Arrange(); } });
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if (e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true;
            Dismiss(true);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) { desktopTimer.Dispose(); dragTimer.Dispose(); tips.Dispose(); }
            base.Dispose(disposing);
        }
    }
}
