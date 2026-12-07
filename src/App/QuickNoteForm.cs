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
