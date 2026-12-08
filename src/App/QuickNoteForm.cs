using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace MemoV2
{
    /* ---------------- 悬浮迷你「快速备忘录」窗口 (Quick Note) ---------------- */
    internal sealed class QuickNoteForm : Form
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
        readonly Action<string, bool> onSave;
        readonly float s;
        bool dark;
        string styleName = "pure-white";
        string accentName = "sage";

        public bool HasDraft { get { return !string.IsNullOrWhiteSpace(txtBox.Text); } }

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
            BackColor = Color.FromArgb(248, 245, 235);
            Font = new Font("Microsoft YaHei UI", 10f);
            KeyPreview = true;
            if (icon != null) Icon = icon;

            this.accentBar = new Panel
            {
                Dock = DockStyle.Top,
                Height = S(4),
                BackColor = Color.FromArgb(133, 148, 131)
            };

            this.bottomBar = new Panel
            {
                Dock = DockStyle.Bottom,
                Height = S(42),
                BackColor = Color.FromArgb(236, 232, 221),
                Padding = new Padding(S(10), S(6), S(10), S(6))
            };

            this.tip = new Label
            {
                Text = "Ctrl+Enter 保存 · Esc 隐藏",
                ForeColor = Color.FromArgb(108, 112, 104),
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
                BackColor = Color.FromArgb(250, 248, 240),
                ForeColor = Color.FromArgb(43, 46, 42),
                Font = new Font("Microsoft YaHei UI", 8.5f),
                Cursor = Cursors.Hand
            };
            btnOpenMain.FlatAppearance.BorderColor = Color.FromArgb(212, 206, 192);
            btnOpenMain.Click += delegate { CommitNote(true); };

            Panel gap = new Panel { Dock = DockStyle.Right, Width = S(6) };

            this.btnSave = new Button
            {
                Text = "保存",
                Dock = DockStyle.Right,
                Width = S(68),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(100, 119, 98),
                ForeColor = Color.FromArgb(250, 248, 242),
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
                BackColor = Color.FromArgb(248, 245, 235),
                ForeColor = Color.FromArgb(43, 46, 42),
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

        public void SetTheme(bool darkTheme, string style = "pure-white", string accent = "sage")
        {
            this.dark = darkTheme;
            if (!string.IsNullOrEmpty(style)) this.styleName = style;
            if (!string.IsNullOrEmpty(accent)) this.accentName = accent;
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
                if (!SystemInformation.HighContrast)
                {
                    Color cap;
                    if (dark)
                    {
                        cap = styleName == "stationery" ? Color.FromArgb(29, 33, 29)
                            : styleName == "sage" ? Color.FromArgb(25, 33, 26)
                            : styleName == "warm-paper" ? Color.FromArgb(34, 32, 29)
                            : Color.FromArgb(27, 28, 29);
                    }
                    else
                    {
                        cap = styleName == "stationery" ? Color.FromArgb(236, 232, 221)
                            : styleName == "sage" ? Color.FromArgb(223, 229, 220)
                            : styleName == "warm-paper" ? Color.FromArgb(243, 242, 238)
                            : Color.FromArgb(245, 246, 247);
                    }
                    Color txt = dark ? Color.FromArgb(239, 236, 226) : Color.FromArgb(43, 46, 42);
                    int capRef = cap.R | (cap.G << 8) | (cap.B << 16);
                    int txtRef = txt.R | (txt.G << 8) | (txt.B << 16);
                    DwmSetWindowAttribute(Handle, 35, ref capRef, sizeof(int));
                    DwmSetWindowAttribute(Handle, 36, ref txtRef, sizeof(int));
                }
            }
            catch { }
        }

        void ResolveAccent(out Color accentBg, out Color accentFg)
        {
            if (dark)
            {
                switch (accentName)
                {
                    case "sand":
                        accentBg = Color.FromArgb(219, 182, 110);
                        accentFg = Color.FromArgb(34, 29, 19);
                        return;
                    case "terracotta":
                        accentBg = Color.FromArgb(212, 108, 78);
                        accentFg = Color.FromArgb(30, 22, 20);
                        return;
                    case "slate":
                        accentBg = Color.FromArgb(123, 153, 173);
                        accentFg = Color.FromArgb(22, 28, 32);
                        return;
                    default:
                        accentBg = Color.FromArgb(133, 148, 131);
                        accentFg = Color.FromArgb(24, 28, 24);
                        return;
                }
            }
            switch (accentName)
            {
                case "sand":
                    accentBg = Color.FromArgb(229, 194, 125);
                    accentFg = Color.FromArgb(43, 46, 42);
                    return;
                case "terracotta":
                    accentBg = Color.FromArgb(186, 80, 51);
                    accentFg = Color.FromArgb(250, 248, 242);
                    return;
                case "slate":
                    accentBg = Color.FromArgb(91, 118, 135);
                    accentFg = Color.FromArgb(250, 248, 242);
                    return;
                default:
                    accentBg = Color.FromArgb(100, 119, 98);
                    accentFg = Color.FromArgb(250, 248, 242);
                    return;
            }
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
            Color bg;
            Color barBg;
            if (dark)
            {
                bg = styleName == "stationery" ? Color.FromArgb(40, 44, 39)
                    : styleName == "sage" ? Color.FromArgb(36, 46, 37)
                    : styleName == "warm-paper" ? Color.FromArgb(44, 41, 37)
                    : Color.FromArgb(30, 31, 33);
                barBg = styleName == "stationery" ? Color.FromArgb(31, 35, 30)
                    : styleName == "sage" ? Color.FromArgb(27, 35, 28)
                    : styleName == "warm-paper" ? Color.FromArgb(36, 33, 30)
                    : Color.FromArgb(27, 28, 29);
            }
            else
            {
                bg = styleName == "stationery" || styleName == "sage" ? Color.FromArgb(248, 245, 235)
                    : styleName == "warm-paper" ? Color.FromArgb(253, 253, 251)
                    : Color.White;
                barBg = styleName == "stationery" ? Color.FromArgb(236, 232, 221)
                    : styleName == "sage" ? Color.FromArgb(223, 229, 220)
                    : styleName == "warm-paper" ? Color.FromArgb(243, 242, 238)
                    : Color.FromArgb(245, 246, 247);
            }
            Color fg = dark ? Color.FromArgb(240, 239, 234) : Color.FromArgb(35, 38, 36);
            Color accentBg, accentFg;
            ResolveAccent(out accentBg, out accentFg);
            BackColor = bg;
            txtBox.BackColor = bg;
            txtBox.ForeColor = fg;
            bottomBar.BackColor = barBg;
            tip.ForeColor = dark ? Color.FromArgb(153, 158, 148) : Color.FromArgb(108, 112, 104);
            accentBar.BackColor = accentBg;
            btnSave.BackColor = accentBg;
            btnSave.ForeColor = accentFg;
            btnOpenMain.BackColor = dark ? Color.FromArgb(48, 52, 50) : (styleName == "pure-white" ? Color.White : Color.FromArgb(250, 248, 240));
            btnOpenMain.ForeColor = dark ? Color.FromArgb(225, 224, 214) : Color.FromArgb(58, 62, 56);
            btnOpenMain.FlatAppearance.BorderColor = dark ? Color.FromArgb(74, 80, 76) : Color.FromArgb(210, 212, 210);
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
