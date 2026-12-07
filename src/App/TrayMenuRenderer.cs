using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Windows.Forms;

namespace MemoV2
{
    // The stock drop-down recalculates its padding for an image column, even when hidden.
    internal sealed class TrayMenu : ContextMenuStrip
    {
        readonly int verticalInset;
        public TrayMenu(int verticalInset)
        {
            this.verticalInset = verticalInset;
            Padding = DefaultPadding;
        }

        protected override Padding DefaultPadding { get { return new Padding(1, verticalInset, 1, verticalInset); } }
    }

    internal sealed class TrayMenuRenderer : ToolStripRenderer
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
            RoundedBox(g, new RectangleF(5 * s, s, e.Item.Width - 10 * s, e.Item.Height - 2 * s), 6 * s, fill, edge);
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
                    g.DrawLines(pen, new Point[] { new Point(10, 14), new Point(10, 12), new Point(12, 12) });
                    g.DrawLines(pen, new Point[] { new Point(9, 6), new Point(13, 2), new Point(15, 4), new Point(11, 8), new Point(8, 9), new Point(9, 6) });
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
            int right = item.Width - (int)Math.Round(13 * s);
            const TextFormatFlags flags = TextFormatFlags.VerticalCenter | TextFormatFlags.NoPrefix |
                TextFormatFlags.SingleLine | TextFormatFlags.NoPadding;
            string shortcut = item.ShortcutKeyDisplayString;
            if (!string.IsNullOrEmpty(shortcut))
            {
                using (Font font = new Font("Segoe UI", Math.Max(8f, e.TextFont.SizeInPoints - 1)))
                {
                    Size text = TextRenderer.MeasureText(g, shortcut, font, Size.Empty, flags);
                    int width = text.Width + (int)Math.Ceiling(12 * s);
                    int height = Math.Max(text.Height, (int)Math.Round(18 * s));
                    Rectangle cap = new Rectangle(right - width, (item.Height - height) / 2, width, height);
                    Color fill = contrast ? Color.Transparent : selected ? Color.FromArgb(252, 235, 192) : Color.FromArgb(246, 244, 238);
                    Color edge = contrast ? systemInk : selected ? Color.FromArgb(222, 198, 129) : Color.FromArgb(226, 222, 211);
                    Color textColor = contrast ? systemInk : selected ? Color.FromArgb(110, 75, 0) : Color.FromArgb(99, 99, 102);
                    GraphicsState state = g.Save();
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    RoundedBox(g, cap, 4 * s, fill, edge);
                    g.Restore(state);
                    TextRenderer.DrawText(g, shortcut, font, cap, textColor, flags | TextFormatFlags.HorizontalCenter);
                    right = cap.Left - (int)Math.Round(20 * s);
                }
            }
            int left = (int)Math.Round(41 * s);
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
}
