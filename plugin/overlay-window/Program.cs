// SPDX-License-Identifier: MPL-2.0
// Overlay par-dessus le jeu. Fenêtre en couches (alpha par pixel), toujours au-dessus, sans capture des clics,
// exclue de la capture OBS par défaut. Ne fait que dessiner : les lignes et l'apparence viennent du plugin
// (GET /api/overlay sur 127.0.0.1, la même donnée que la page OBS).
//
// Protocole avec le plugin (lignes de texte) :
//   entrée  : « place » → mode placement (la fenêtre accepte la souris et se glisse) ; « done » → fin, sortie « pos X Y »
//             fermeture de l'entrée → le helper quitte (option --stdin-watch)
//   sortie  : « pos X Y » (coin haut-gauche, en pixels de l'écran)
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Windows.Forms;

namespace WingPulse.Overlay;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        int port = 8790;
        string corner = "tl";
        int? x = null, y = null;
        bool visibleInCapture = false, stdinWatch = false;
        for (int i = 0; i < args.Length; i++)
        {
            switch (args[i])
            {
                case "--port" when i + 1 < args.Length: port = int.Parse(args[++i]); break;
                case "--corner" when i + 1 < args.Length: corner = args[++i]; break;
                case "--x" when i + 1 < args.Length: x = int.Parse(args[++i]); break;
                case "--y" when i + 1 < args.Length: y = int.Parse(args[++i]); break;
                case "--visible-in-capture": visibleInCapture = true; break;
                case "--stdin-watch": stdinWatch = true; break;
            }
        }

        Application.SetHighDpiMode(HighDpiMode.PerMonitorV2);
        Application.EnableVisualStyles();
        var window = new OverlayWindow(port, corner, x is int fx && y is int fy ? new Point(fx, fy) : null, visibleInCapture);

        // Lecture des commandes du plugin (une par ligne). Sa fermeture (arrêt, crash) arrête l'overlay si --stdin-watch.
        var reader = new Thread(() =>
        {
            try
            {
                using var stdin = new StreamReader(Console.OpenStandardInput(), Encoding.UTF8);
                string? line;
                while ((line = stdin.ReadLine()) != null)
                {
                    var cmd = line.Trim();
                    if (cmd == "place") window.BeginInvoke(new Action(() => window.SetPlacing(true)));
                    else if (cmd == "done") window.BeginInvoke(new Action(() => window.SetPlacing(false)));
                }
            }
            catch { /* pas d'entrée exploitable */ }
            if (stdinWatch) window.BeginInvoke(new Action(Application.Exit));
        }) { IsBackground = true };
        reader.Start();

        Application.Run(window);
    }
}

internal sealed class OverlayWindow : Form
{
    // --- Win32 ---
    private const int WS_EX_TRANSPARENT = 0x00000020;   // clics traversent la fenêtre
    private const int WS_EX_TOOLWINDOW = 0x00000080;    // pas dans la barre des tâches ni Alt+Tab
    private const int WS_EX_LAYERED = 0x00080000;
    private const int WS_EX_NOACTIVATE = 0x08000000;    // ne vole jamais le focus au jeu
    private const int GWL_EXSTYLE = -20;
    private const int WM_NCHITTEST = 0x0084, HTCAPTION = 2;
    private const uint WDA_NONE = 0x0;
    private const uint WDA_EXCLUDEFROMCAPTURE = 0x11;   // invisible pour OBS et les captures d'écran
    private const int ULW_ALPHA = 0x2;
    private const byte AC_SRC_OVER = 0, AC_SRC_ALPHA = 1;

    [StructLayout(LayoutKind.Sequential)]
    private struct Point32 { public int X, Y; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Size32 { public int W, H; }
    [StructLayout(LayoutKind.Sequential)]
    private struct Rect32 { public int L, T, R, B; }
    [StructLayout(LayoutKind.Sequential, Pack = 1)]
    private struct BlendFunction { public byte Op, Flags, SourceConstantAlpha, AlphaFormat; }

    [DllImport("user32.dll")] private static extern bool SetWindowDisplayAffinity(IntPtr hWnd, uint dwAffinity);
    [DllImport("user32.dll", SetLastError = true)]
    private static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref Point32 pptDst, ref Size32 psize,
        IntPtr hdcSrc, ref Point32 pprSrc, int crKey, ref BlendFunction pblend, int dwFlags);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr hWnd, out Rect32 rect);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] private static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongPtrW")] private static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int index, IntPtr value);
    [DllImport("user32.dll")] private static extern IntPtr GetDC(IntPtr hWnd);
    [DllImport("user32.dll")] private static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);
    [DllImport("gdi32.dll")] private static extern IntPtr CreateCompatibleDC(IntPtr hDC);
    [DllImport("gdi32.dll")] private static extern bool DeleteDC(IntPtr hDC);
    [DllImport("gdi32.dll")] private static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);
    [DllImport("gdi32.dll")] private static extern bool DeleteObject(IntPtr hObject);

    // --- État ---
    private static readonly HttpClient Http = new() { Timeout = TimeSpan.FromMilliseconds(600) };
    private readonly Uri _endpoint;
    private readonly bool _visibleInCapture;
    private readonly string _corner;
    private readonly System.Windows.Forms.Timer _timer = new() { Interval = 500 };
    private List<Row> _rows = new();
    private Look _look = new("a", true, 100);
    private bool _fetching;
    /// <summary>Position choisie à la souris (coin haut-gauche, pixels de l'écran) ; sinon le coin.</summary>
    private Point? _fixed;
    private bool _placing;

    private sealed record Row(string Nick, bool Me, int? Health, string State, bool Medic);
    private sealed record Look(string Style, bool Bg, int Scale);

    public OverlayWindow(int port, string corner, Point? fixedAt, bool visibleInCapture)
    {
        _endpoint = new Uri($"http://127.0.0.1:{port}/api/overlay");
        // Deux lettres : verticale (t, m, b) puis horizontale (l, r). Défaut : haut-gauche.
        _corner = corner is "tl" or "tr" or "ml" or "mr" or "bl" or "br" ? corner : "tl";
        _fixed = fixedAt;
        _visibleInCapture = visibleInCapture;
        FormBorderStyle = FormBorderStyle.None;
        ShowInTaskbar = false;
        TopMost = true;
        StartPosition = FormStartPosition.Manual;
        Size = new Size(1, 1);
        _timer.Tick += async (_, _) => await RefreshAsync();
    }

    protected override bool ShowWithoutActivation => true;

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            cp.ExStyle |= WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
            return cp;
        }
    }

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        SetWindowDisplayAffinity(Handle, _visibleInCapture ? WDA_NONE : WDA_EXCLUDEFROMCAPTURE);
        _timer.Start();
        Draw();
    }

    protected override void WndProc(ref Message m)
    {
        // En placement, toute la fenêtre agit comme une barre de titre : Windows la déplace à la souris.
        if (_placing && m.Msg == WM_NCHITTEST) { m.Result = (IntPtr)HTCAPTION; return; }
        base.WndProc(ref m);
    }

    protected override void OnPaint(PaintEventArgs e) { /* tout passe par UpdateLayeredWindow */ }

    /// <summary>Mode placement : la fenêtre accepte la souris ; « done » rend la main et renvoie la position.</summary>
    public void SetPlacing(bool on)
    {
        if (!IsHandleCreated) return;
        _placing = on;
        var ex = GetWindowLongPtr(Handle, GWL_EXSTYLE).ToInt64();
        ex = on ? ex & ~(long)WS_EX_TRANSPARENT : ex | WS_EX_TRANSPARENT;
        SetWindowLongPtr(Handle, GWL_EXSTYLE, new IntPtr(ex));
        if (!on)
        {
            var (x, y) = CurrentPosition();
            _fixed = new Point(x, y);
            WriteLine($"pos {x} {y}");
        }
        Draw();
    }

    private (int x, int y) CurrentPosition()
    {
        GetWindowRect(Handle, out var r);
        return (r.L, r.T);
    }

    private static void WriteLine(string line)
    {
        var bytes = Encoding.UTF8.GetBytes(line + "\n");
        using var stdout = Console.OpenStandardOutput();
        stdout.Write(bytes, 0, bytes.Length);
        stdout.Flush();
    }

    private async Task RefreshAsync()
    {
        if (_fetching) return;
        _fetching = true;
        try
        {
            using var doc = JsonDocument.Parse(await Http.GetStringAsync(_endpoint));
            var root = doc.RootElement;
            var look = root.GetProperty("look");
            _look = new Look(look.GetProperty("style").GetString() ?? "a", look.GetProperty("bg").GetBoolean(), look.GetProperty("scale").GetInt32());
            _rows = root.GetProperty("rows").EnumerateArray().Select(r => new Row(
                r.GetProperty("nick").GetString() ?? "",
                r.GetProperty("me").GetBoolean(),
                r.GetProperty("health").ValueKind == JsonValueKind.Null ? null : r.GetProperty("health").GetInt32(),
                r.GetProperty("state").GetString() ?? "alive",
                r.GetProperty("medic").GetBoolean())).ToList();
        }
        catch
        {
            _rows = new List<Row>();   // plugin absent ou occupé : rien à afficher, on réessaie
        }
        finally { _fetching = false; }
        Draw();
    }

    // --- Dessin ---
    private static readonly Color Ok = Color.FromArgb(63, 185, 80), Warn = Color.FromArgb(210, 153, 34),
        Bad = Color.FromArgb(248, 81, 73), Dead = Color.FromArgb(139, 148, 158), Text = Color.FromArgb(230, 237, 243),
        Backdrop = Color.FromArgb(150, 13, 17, 23), Hint = Color.FromArgb(255, 255, 255, 255);

    private static Color HealthColor(int h) => h >= 4 ? Ok : h >= 2 ? Warn : Bad;

    private void Draw()
    {
        if (!IsHandleCreated) return;
        float s = _look.Scale / 100f;
        int rowH = (int)(28 * s), pad = (int)(8 * s), width = (int)(300 * s);
        int count = _rows.Count;
        // Placement sans ligne : une boîte à remplir, pour pouvoir la attraper.
        int height = count > 0 ? count * rowH + pad * 2 : _placing ? (int)(44 * s) : 1;

        using var bmp = new Bitmap(width, height, System.Drawing.Imaging.PixelFormat.Format32bppArgb);
        using (var g = Graphics.FromImage(bmp))
        {
            g.Clear(Color.Transparent);
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            using var font = new Font("Segoe UI", 11 * s, FontStyle.Bold, GraphicsUnit.Pixel);
            using var fontDead = new Font("Segoe UI", 11 * s, FontStyle.Strikeout | FontStyle.Bold, GraphicsUnit.Pixel);
            using var fontTag = new Font("Segoe UI", 9 * s, FontStyle.Bold, GraphicsUnit.Pixel);
            using var fontHint = new Font("Segoe UI", 10 * s, FontStyle.Regular, GraphicsUnit.Pixel);
            using var backdrop = new SolidBrush(Backdrop);
            using var text = new SolidBrush(Text);

            if (_placing)
            {
                using var frame = new Pen(Hint, 2) { DashStyle = DashStyle.Dash };
                g.FillRectangle(backdrop, 1, 1, width - 2, height - 2);
                g.DrawRectangle(frame, 1, 1, width - 3, height - 3);
                if (count == 0)
                {
                    const string hint = "Glisse-moi où tu veux";
                    var size = g.MeasureString(hint, fontHint);
                    g.DrawString(hint, fontHint, text, (width - size.Width) / 2, (height - size.Height) / 2);
                }
            }

            for (int i = 0; i < _rows.Count; i++)
            {
                var r = _rows[i];
                int top = pad + i * rowH, mid = top + rowH / 2;
                if (_look.Bg) g.FillRectangle(backdrop, 0, top, width, rowH - 2);

                bool dead = r.State == "dead";
                Color dot = dead ? Dead : r.Health is int h ? HealthColor(h) : Dead;
                using (var b = new SolidBrush(dot)) g.FillEllipse(b, 6 * s, mid - 4 * s, 8 * s, 8 * s);

                g.DrawString(r.Nick + (r.Me ? "  ·  moi" : ""), dead ? fontDead : font, dead ? new SolidBrush(Dead) : text, 22 * s, top + 4 * s);

                int right = width - (int)(8 * s);
                if (r.State == "downed")
                {
                    right = DrawTag(g, "AU SOL", fontTag, Bad, right, mid, s);
                }
                else if (dead)
                {
                    right = DrawTag(g, "MORT", fontTag, Dead, right, mid, s);
                }
                else if (r.Health is int hp)
                {
                    // Cinq pastilles : pleines jusqu'à la santé, vides ensuite.
                    for (int p = 4; p >= 0; p--)
                    {
                        int px = right - (int)(10 * s) * (5 - p) - (int)(4 * s) * (5 - p);
                        using var b = new SolidBrush(p < hp ? HealthColor(hp) : Color.FromArgb(60, 255, 255, 255));
                        g.FillRectangle(b, px - (int)(8 * s), mid - (int)(4 * s), (int)(8 * s), (int)(8 * s));
                    }
                }
                if (r.Medic) DrawCross(g, width - (int)(70 * s), mid, 9 * s);
            }
        }
        PresentLayered(bmp, width, height);
    }

    /// <summary>
    /// Position : celle choisie à la souris si elle existe (ramenée dans l'écran), sinon le coin de l'écran principal
    /// (zone de travail, sans la barre des tâches), avec une marge.
    /// </summary>
    private Point PlaceFor(int width, int height)
    {
        var area = Screen.PrimaryScreen?.WorkingArea ?? new Rectangle(0, 0, 1920, 1080);
        if (_fixed is Point f)
        {
            return new Point(Math.Clamp(f.X, area.Left, Math.Max(area.Left, area.Right - width)),
                             Math.Clamp(f.Y, area.Top, Math.Max(area.Top, area.Bottom - height)));
        }
        const int margin = 56;
        int x = _corner[1] == 'r' ? area.Right - width - margin : area.Left + margin;
        int y = _corner[0] switch
        {
            'b' => area.Bottom - height - margin,
            'm' => area.Top + (area.Height - height) / 2,
            _ => area.Top + margin,
        };
        return new Point(x, y);
    }

    private static int DrawTag(Graphics g, string label, Font font, Color color, int right, int mid, float s)
    {
        var size = g.MeasureString(label, font);
        float x = right - size.Width;
        using var b = new SolidBrush(color);
        g.DrawString(label, font, b, x, mid - size.Height / 2);
        return (int)(x - 6 * s);
    }

    private static void DrawCross(Graphics g, float cx, float cy, float arm)
    {
        using var b = new SolidBrush(Color.White);
        float t = arm * 0.34f;
        g.FillRectangle(b, cx - t, cy - arm, 2 * t, 2 * arm);
        g.FillRectangle(b, cx - arm, cy - t, 2 * arm, 2 * t);
    }

    private void PresentLayered(Bitmap bmp, int width, int height)
    {
        // Pendant le placement, Windows déplace la fenêtre à la souris : on repart de sa position réelle.
        var at = _placing ? CurrentPositionOr(PlaceFor(width, height)) : PlaceFor(width, height);
        var screen = GetDC(IntPtr.Zero);
        var mem = CreateCompatibleDC(screen);
        IntPtr hBitmap = bmp.GetHbitmap(Color.FromArgb(0));
        IntPtr old = SelectObject(mem, hBitmap);
        try
        {
            var location = new Point32 { X = at.X, Y = at.Y };
            var size = new Size32 { W = width, H = height };
            var source = new Point32 { X = 0, Y = 0 };
            var blend = new BlendFunction { Op = AC_SRC_OVER, Flags = 0, SourceConstantAlpha = 255, AlphaFormat = AC_SRC_ALPHA };
            UpdateLayeredWindow(Handle, screen, ref location, ref size, mem, ref source, 0, ref blend, ULW_ALPHA);
        }
        finally
        {
            SelectObject(mem, old);
            DeleteObject(hBitmap);
            DeleteDC(mem);
            ReleaseDC(IntPtr.Zero, screen);
        }
    }

    private Point CurrentPositionOr(Point fallback)
    {
        if (!IsHandleCreated) return fallback;
        var (x, y) = CurrentPosition();
        return x == 0 && y == 0 && _fixed is null ? fallback : new Point(x, y);
    }

    protected override void Dispose(bool disposing)
    {
        if (disposing) _timer.Dispose();
        base.Dispose(disposing);
    }
}
