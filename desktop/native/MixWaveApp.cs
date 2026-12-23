using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Net;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace MixWaveDesktop
{
    [Flags]
    internal enum ThumbButtonMask : uint
    {
        Bitmap = 0x1,
        Icon = 0x2,
        Tooltip = 0x4,
        Flags = 0x8,
    }

    [Flags]
    internal enum ThumbButtonFlags : uint
    {
        Enabled = 0x0,
        Disabled = 0x1,
        DismissOnClick = 0x2,
        NoBackground = 0x4,
        Hidden = 0x8,
        NonInteractive = 0x10,
    }

    [StructLayout(LayoutKind.Sequential, Pack = 8, CharSet = CharSet.Unicode)]
    internal struct ThumbButton
    {
        public ThumbButtonMask Mask;
        public uint Id;
        public uint Bitmap;
        public IntPtr Icon;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)]
        public string Tip;
        public ThumbButtonFlags Flags;
    }

    [ComImport]
    [Guid("EA1AFB91-9E28-4B86-90E9-9E9F8A5EEFAF")]
    [InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    internal interface ITaskbarList3
    {
        // ITaskbarList
        [PreserveSig] int HrInit();
        [PreserveSig] int AddTab(IntPtr hwnd);
        [PreserveSig] int DeleteTab(IntPtr hwnd);
        [PreserveSig] int ActivateTab(IntPtr hwnd);
        [PreserveSig] int SetActiveAlt(IntPtr hwnd);
        // ITaskbarList2
        [PreserveSig] int MarkFullscreenWindow(IntPtr hwnd, [MarshalAs(UnmanagedType.Bool)] bool fFullscreen);
        // ITaskbarList3
        [PreserveSig] int SetProgressValue(IntPtr hwnd, ulong ullCompleted, ulong ullTotal);
        [PreserveSig] int SetProgressState(IntPtr hwnd, int tbpFlags);
        [PreserveSig] int RegisterTab(IntPtr hwndTab, IntPtr hwndMDI);
        [PreserveSig] int UnregisterTab(IntPtr hwndTab);
        [PreserveSig] int SetTabOrder(IntPtr hwndTab, IntPtr hwndInsertBefore);
        [PreserveSig] int SetTabActive(IntPtr hwndTab, IntPtr hwndMDI, uint dwReserved);
        [PreserveSig] int ThumbBarAddButtons(IntPtr hwnd, uint cButtons, [MarshalAs(UnmanagedType.LPArray)] ThumbButton[] pButtons);
        [PreserveSig] int ThumbBarUpdateButtons(IntPtr hwnd, uint cButtons, [MarshalAs(UnmanagedType.LPArray)] ThumbButton[] pButtons);
        [PreserveSig] int ThumbBarSetImageList(IntPtr hwnd, IntPtr himl);
        [PreserveSig] int SetOverlayIcon(IntPtr hwnd, IntPtr hIcon, [MarshalAs(UnmanagedType.LPWStr)] string pszDescription);
        [PreserveSig] int SetThumbnailTooltip(IntPtr hwnd, [MarshalAs(UnmanagedType.LPWStr)] string pszTip);
        [PreserveSig] int SetThumbnailClip(IntPtr hwnd, IntPtr prcClip);
    }

    [ComImport]
    [Guid("56FDF344-FD6D-11d0-958A-006097C9A090")]
    [ClassInterface(ClassInterfaceType.None)]
    internal class TaskbarList
    {
    }

    internal sealed class SplashPanel : Panel
    {
        private readonly System.Windows.Forms.Timer _timer;
        private readonly Stopwatch _stopwatch;
        private readonly Func<double> _getDpiScale;

        public SplashPanel(Func<double> getDpiScale)
        {
            _getDpiScale = getDpiScale;
            DoubleBuffered = true;
            SetStyle(
                ControlStyles.AllPaintingInWmPaint |
                ControlStyles.UserPaint |
                ControlStyles.OptimizedDoubleBuffer |
                ControlStyles.ResizeRedraw,
                true
            );
            BackColor = Color.FromArgb(242, 242, 247);
            _stopwatch = Stopwatch.StartNew();
            _timer = new System.Windows.Forms.Timer { Interval = 16 };
            _timer.Tick += (s, e) => Invalidate();
            _timer.Start();
        }

        public void StopAnimation()
        {
            if (_timer.Enabled)
            {
                _timer.Stop();
            }
            _stopwatch.Stop();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _timer.Stop();
                _timer.Dispose();
            }
            base.Dispose(disposing);
        }

        private static GraphicsPath CreateRoundedRect(RectangleF rect, float radius)
        {
            var path = new GraphicsPath();
            float d = radius * 2f;
            if (d > rect.Width) d = rect.Width;
            if (d > rect.Height) d = rect.Height;
            path.AddArc(rect.X, rect.Y, d, d, 180, 90);
            path.AddArc(rect.Right - d, rect.Y, d, d, 270, 90);
            path.AddArc(rect.Right - d, rect.Bottom - d, d, d, 0, 90);
            path.AddArc(rect.X, rect.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            base.OnPaint(e);
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;

            float scale = 1f;
            try
            {
                scale = (float)Math.Max(1.0, _getDpiScale());
            }
            catch { }

            double t = _stopwatch.Elapsed.TotalSeconds;
            float cx = ClientSize.Width / 2f;
            float cy = ClientSize.Height / 2f;

            // Soft breathing pulse halo behind the icon
            float pulse = (float)(0.5 + 0.5 * Math.Sin(t * 2.4));
            float haloSize = (88f + pulse * 18f) * scale;
            var haloRect = new RectangleF(cx - haloSize / 2f, cy - haloSize / 2f, haloSize, haloSize);
            int haloAlpha = (int)(18 + pulse * 16);
            using (var haloPath = CreateRoundedRect(haloRect, 24f * scale))
            using (var haloBrush = new SolidBrush(Color.FromArgb(haloAlpha, 250, 35, 59)))
            {
                g.FillPath(haloBrush, haloPath);
            }

            // Soft drop shadow
            float iconSize = 72f * scale;
            float iconRadius = 18f * scale;
            var shadowRect = new RectangleF(cx - iconSize / 2f, cy - iconSize / 2f + 4f * scale, iconSize, iconSize);
            using (var shadowPath = CreateRoundedRect(shadowRect, iconRadius))
            using (var shadowBrush = new SolidBrush(Color.FromArgb(26, 180, 20, 40)))
            {
                g.FillPath(shadowBrush, shadowPath);
            }

            // Rounded brand gradient square
            var iconRect = new RectangleF(cx - iconSize / 2f, cy - iconSize / 2f, iconSize, iconSize);
            using (var iconPath = CreateRoundedRect(iconRect, iconRadius))
            using (var bgBrush = new LinearGradientBrush(
                iconRect,
                Color.FromArgb(255, 62, 82),
                Color.FromArgb(228, 22, 48),
                LinearGradientMode.ForwardDiagonal))
            {
                g.FillPath(bgBrush, iconPath);
            }

            // Subtle top highlight sheen
            var sheenRect = new RectangleF(iconRect.X, iconRect.Y, iconRect.Width, iconRect.Height * 0.48f);
            using (var sheenPath = CreateRoundedRect(sheenRect, iconRadius))
            using (var sheenBrush = new LinearGradientBrush(
                sheenRect,
                Color.FromArgb(46, 255, 255, 255),
                Color.FromArgb(0, 255, 255, 255),
                LinearGradientMode.Vertical))
            {
                g.FillPath(sheenBrush, sheenPath);
            }

            // 5 animated soundwave bars inside the icon
            const int barCount = 5;
            float barWidth = 4.6f * scale;
            float barGap = 4.6f * scale;
            float totalW = barCount * barWidth + (barCount - 1) * barGap;
            float startX = cx - totalW / 2f;
            float[] baseHeights = { 0.34f, 0.62f, 0.86f, 0.56f, 0.36f };
            float[] phases = { 0.0f, 0.9f, 1.8f, 2.7f, 3.6f };
            float maxBarH = iconSize * 0.56f;
            float minBarH = iconSize * 0.16f;

            using (var barBrush = new SolidBrush(Color.White))
            {
                for (int i = 0; i < barCount; i++)
                {
                    float wave = (float)(0.5 + 0.5 * Math.Sin(t * 4.4 - phases[i]));
                    float ratio = baseHeights[i] * (0.45f + 0.55f * wave);
                    float h = Math.Max(minBarH, Math.Min(maxBarH, maxBarH * ratio));
                    float x = startX + i * (barWidth + barGap);
                    float y = cy - h / 2f;
                    var barRect = new RectangleF(x, y, barWidth, h);
                    using (var barPath = CreateRoundedRect(barRect, barWidth / 2f))
                    {
                        g.FillPath(barBrush, barPath);
                    }
                }
            }
        }
    }

    internal sealed class MainForm : Form
    {
        private const int WM_COMMAND = 0x0111;
        private const int WM_DPICHANGED = 0x02E0;
        private const int THBN_CLICKED = 0x1800;
        private const uint BTN_PREV = 1001;
        private const uint BTN_PLAY_PAUSE = 1002;
        private const uint BTN_NEXT = 1003;
        private const int BASE_MIN_WIDTH = 900;
        private const int BASE_MIN_HEIGHT = 620;

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern uint RegisterWindowMessage(string lpString);

        [DllImport("user32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool DestroyIcon(IntPtr hIcon);

        [DllImport("user32.dll")]
        private static extern uint GetDpiForWindow(IntPtr hwnd);

        private readonly WebView2 _webView;
        private readonly SplashPanel _splashPanel;
        private readonly string _baseDir;
        private readonly string _serverUrl;
        private readonly int _port;
        private readonly uint _wmTaskbarCreated;
        private Process _serverProcess;
        private bool _isFullscreen;
        private FormBorderStyle _prevBorderStyle = FormBorderStyle.Sizable;
        private FormWindowState _prevWindowState = FormWindowState.Maximized;
        private ITaskbarList3 _taskbarList;
        private bool _thumbButtonsAdded;
        private bool _isPlaying;
        private IntPtr _prevHIcon = IntPtr.Zero;
        private IntPtr _playHIcon = IntPtr.Zero;
        private IntPtr _pauseHIcon = IntPtr.Zero;
        private IntPtr _nextHIcon = IntPtr.Zero;

        public MainForm(string baseDir, int port)
        {
            _baseDir = baseDir;
            _port = port;
            _serverUrl = string.Format("http://127.0.0.1:{0}", port);
            _wmTaskbarCreated = RegisterWindowMessage("TaskbarButtonCreated");
            InitThumbIcons();

            Text = "MixWave";
            BackColor = Color.FromArgb(242, 242, 247);
            ApplyDpiMinimumSize();
            StartPosition = FormStartPosition.CenterScreen;
            WindowState = FormWindowState.Maximized;
            KeyPreview = true;

            try
            {
                Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            }
            catch
            {
                // Ignore icon extraction errors.
            }

            _splashPanel = new SplashPanel(GetCurrentDpiScale)
            {
                Dock = DockStyle.Fill,
            };
            Controls.Add(_splashPanel);

            _webView = new WebView2
            {
                Dock = DockStyle.Fill,
                Visible = false,
                DefaultBackgroundColor = Color.FromArgb(242, 242, 247),
            };
            Controls.Add(_webView);

            KeyDown += OnMainKeyDown;
            Shown += OnMainShown;
            FormClosing += OnMainFormClosing;
        }

        private double GetCurrentDpiScale()
        {
            try
            {
                if (IsHandleCreated)
                {
                    uint dpi = GetDpiForWindow(Handle);
                    if (dpi >= 96 && dpi <= 480)
                    {
                        return dpi / 96.0;
                    }
                }
            }
            catch
            {
                // Fallback to GDI DPI on older Windows builds.
            }

            try
            {
                using (Graphics g = CreateGraphics())
                {
                    if (g.DpiX >= 96f)
                    {
                        return g.DpiX / 96.0;
                    }
                }
            }
            catch
            {
                // Ignore DPI query failures.
            }

            return 1.0;
        }

        private void ApplyDpiMinimumSize()
        {
            double scale = GetCurrentDpiScale();
            int targetW = (int)Math.Round(BASE_MIN_WIDTH * scale);
            int targetH = (int)Math.Round(BASE_MIN_HEIGHT * scale);

            try
            {
                Rectangle area = IsHandleCreated
                    ? Screen.FromHandle(Handle).WorkingArea
                    : Screen.PrimaryScreen.WorkingArea;
                if (area.Width > 0 && area.Height > 0)
                {
                    targetW = Math.Min(targetW, area.Width);
                    targetH = Math.Min(targetH, area.Height);
                }
            }
            catch
            {
                // Ignore screen query errors.
            }

            MinimumSize = new Size(Math.Max(480, targetW), Math.Max(360, targetH));
        }

        private void OnMainKeyDown(object sender, KeyEventArgs e)
        {
            if (e.KeyCode == Keys.F11)
            {
                ToggleFullscreen();
                e.Handled = true;
            }
            else if (e.KeyCode == Keys.Escape && _isFullscreen)
            {
                ToggleFullscreen();
                e.Handled = true;
            }
        }

        private void ToggleFullscreen()
        {
            if (!_isFullscreen)
            {
                _prevBorderStyle = FormBorderStyle;
                _prevWindowState = WindowState;
                FormBorderStyle = FormBorderStyle.None;
                WindowState = FormWindowState.Normal;
                WindowState = FormWindowState.Maximized;
                _isFullscreen = true;
            }
            else
            {
                FormBorderStyle = _prevBorderStyle;
                WindowState = _prevWindowState;
                _isFullscreen = false;
            }
        }

        private void Log(string msg)
        {
            try
            {
                string dir = Path.Combine(_baseDir, "data");
                Directory.CreateDirectory(dir);
                File.AppendAllText(
                    Path.Combine(dir, "startup.log"),
                    string.Format("[{0:HH:mm:ss.fff}] {1}\r\n", DateTime.Now, msg)
                );
            }
            catch { }
        }

        private async void OnMainShown(object sender, EventArgs e)
        {
            try
            {
                Log("OnMainShown start");
                bool ready = await EnsureServerRunningAsync();
                Log("Server ready=" + ready);
                if (!ready)
                {
                    MessageBox.Show(
                        "本地音乐服务启动超时，请确认本机已安装 Node.js 且端口未被拦截。",
                        "MixWave 启动失败",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    Close();
                    return;
                }

                string userDataDir = Path.Combine(_baseDir, "data", "webview2");
                Directory.CreateDirectory(userDataDir);
                Log("Creating WebView2 env at " + userDataDir);

                var envOptions = new CoreWebView2EnvironmentOptions("--autoplay-policy=no-user-gesture-required");
                var env = await CoreWebView2Environment.CreateAsync(null, userDataDir, envOptions);
                Log("EnsureCoreWebView2Async...");
                await _webView.EnsureCoreWebView2Async(env);
                Log("CoreWebView2 ready");

                _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                _webView.CoreWebView2.Settings.AreDevToolsEnabled = false;
                _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                _webView.CoreWebView2.Settings.IsZoomControlEnabled = true;

                _webView.CoreWebView2.WebMessageReceived += OnWebMessageReceived;

                _webView.CoreWebView2.NewWindowRequested += (s, args) =>
                {
                    args.Handled = true;
                    if (!string.IsNullOrEmpty(args.Uri))
                    {
                        try { Process.Start(new ProcessStartInfo(args.Uri) { UseShellExecute = true }); } catch { }
                    }
                };

                _webView.NavigationCompleted += (s, args) =>
                {
                    Log("NavigationCompleted success=" + args.IsSuccess + " status=" + args.WebErrorStatus);
                    _webView.Visible = true;
                    _splashPanel.StopAnimation();
                    _splashPanel.Visible = false;
                };

                EnsureTaskbarThumbButtons();
                Log("Navigating to " + _serverUrl);
                _webView.CoreWebView2.Navigate(_serverUrl);
            }
            catch (Exception ex)
            {
                Log("ERROR: " + ex.ToString());
                MessageBox.Show(
                    "初始化桌面窗口失败：\n" + ex.Message,
                    "MixWave 错误",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                Close();
            }
        }

        private string ResolveServerScript()
        {
            string local = Path.Combine(_baseDir, "server.mjs");
            if (File.Exists(local)) return local;
            string parentDesktop = Path.GetFullPath(Path.Combine(_baseDir, "..", "..", "desktop", "server.mjs"));
            if (File.Exists(parentDesktop)) return parentDesktop;
            return local;
        }

        private string ResolveDistDir()
        {
            string local = Path.Combine(_baseDir, "dist-web");
            if (Directory.Exists(local)) return local;
            string parentDist = Path.GetFullPath(Path.Combine(_baseDir, "..", "..", "dist-web"));
            if (Directory.Exists(parentDist)) return parentDist;
            return local;
        }

        private static string FindNodeExecutable()
        {
            string[] candidates =
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe"),
                "node.exe",
            };
            foreach (string path in candidates)
            {
                if (path == "node.exe" || File.Exists(path)) return path;
            }
            return "node.exe";
        }

        private async Task<bool> CheckHealthAsync()
        {
            return await Task.Run(() =>
            {
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(_serverUrl + "/__health");
                    req.Timeout = 800;
                    req.ReadWriteTimeout = 800;
                    req.Proxy = null;
                    using (var res = (HttpWebResponse)req.GetResponse())
                    {
                        return res.StatusCode == HttpStatusCode.OK;
                    }
                }
                catch
                {
                    return false;
                }
            });
        }

        private async Task<bool> EnsureServerRunningAsync()
        {
            if (await CheckHealthAsync()) return true;

            string serverScript = ResolveServerScript();
            string distDir = ResolveDistDir();
            if (!File.Exists(serverScript))
            {
                throw new FileNotFoundException("找不到本地服务文件: " + serverScript);
            }

            var startInfo = new ProcessStartInfo
            {
                FileName = FindNodeExecutable(),
                Arguments = "\"" + serverScript + "\"",
                WorkingDirectory = _baseDir,
                UseShellExecute = false,
                CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden,
            };
            startInfo.EnvironmentVariables["MIXWAVE_PORT"] = _port.ToString();
            startInfo.EnvironmentVariables["MIXWAVE_DIST_DIR"] = distDir;

            _serverProcess = Process.Start(startInfo);

            for (int i = 0; i < 60; i++)
            {
                if (await CheckHealthAsync()) return true;
                if (_serverProcess != null && _serverProcess.HasExited) return false;
                await Task.Delay(150);
            }
            return false;
        }

        private void InitThumbIcons()
        {
            _prevHIcon = CreateSymbolIcon("prev");
            _playHIcon = CreateSymbolIcon("play");
            _pauseHIcon = CreateSymbolIcon("pause");
            _nextHIcon = CreateSymbolIcon("next");
        }

        private static IntPtr CreateSymbolIcon(string kind)
        {
            using (var bmp = new Bitmap(32, 32, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
            using (var g = Graphics.FromImage(bmp))
            using (var brush = new SolidBrush(Color.White))
            {
                g.Clear(Color.Transparent);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.PixelOffsetMode = PixelOffsetMode.HighQuality;

                if (kind == "prev")
                {
                    // Vertical bar on left + left-pointing triangle
                    g.FillRectangle(brush, 7f, 7f, 3.2f, 18f);
                    PointF[] tri =
                    {
                        new PointF(11.5f, 16f),
                        new PointF(24.5f, 7.5f),
                        new PointF(24.5f, 24.5f),
                    };
                    g.FillPolygon(brush, tri);
                }
                else if (kind == "next")
                {
                    // Right-pointing triangle + vertical bar on right
                    PointF[] tri =
                    {
                        new PointF(20.5f, 16f),
                        new PointF(7.5f, 7.5f),
                        new PointF(7.5f, 24.5f),
                    };
                    g.FillPolygon(brush, tri);
                    g.FillRectangle(brush, 21.8f, 7f, 3.2f, 18f);
                }
                else if (kind == "pause")
                {
                    // Two clean vertical bars
                    g.FillRectangle(brush, 9f, 7f, 4.5f, 18f);
                    g.FillRectangle(brush, 18.5f, 7f, 4.5f, 18f);
                }
                else
                {
                    // Play: right-pointing triangle
                    PointF[] tri =
                    {
                        new PointF(10f, 6.5f),
                        new PointF(25f, 16f),
                        new PointF(10f, 25.5f),
                    };
                    g.FillPolygon(brush, tri);
                }

                return bmp.GetHicon();
            }
        }

        private void EnsureTaskbarThumbButtons()
        {
            if (_thumbButtonsAdded || !IsHandleCreated) return;
            try
            {
                if (_taskbarList == null)
                {
                    _taskbarList = (ITaskbarList3)new TaskbarList();
                    _taskbarList.HrInit();
                }

                var buttons = new ThumbButton[3];
                buttons[0] = new ThumbButton
                {
                    Id = BTN_PREV,
                    Mask = ThumbButtonMask.Icon | ThumbButtonMask.Tooltip | ThumbButtonMask.Flags,
                    Icon = _prevHIcon,
                    Tip = "上一首",
                    Flags = ThumbButtonFlags.Enabled,
                };
                buttons[1] = new ThumbButton
                {
                    Id = BTN_PLAY_PAUSE,
                    Mask = ThumbButtonMask.Icon | ThumbButtonMask.Tooltip | ThumbButtonMask.Flags,
                    Icon = _isPlaying ? _pauseHIcon : _playHIcon,
                    Tip = _isPlaying ? "暂停" : "播放",
                    Flags = ThumbButtonFlags.Enabled,
                };
                buttons[2] = new ThumbButton
                {
                    Id = BTN_NEXT,
                    Mask = ThumbButtonMask.Icon | ThumbButtonMask.Tooltip | ThumbButtonMask.Flags,
                    Icon = _nextHIcon,
                    Tip = "下一首",
                    Flags = ThumbButtonFlags.Enabled,
                };

                int hr = _taskbarList.ThumbBarAddButtons(Handle, (uint)buttons.Length, buttons);
                if (hr >= 0)
                {
                    _thumbButtonsAdded = true;
                }
            }
            catch (Exception ex)
            {
                Log("Taskbar thumb init failed: " + ex.Message);
            }
        }

        private void UpdatePlayPauseThumbButton(bool playing)
        {
            _isPlaying = playing;
            if (!_thumbButtonsAdded || _taskbarList == null || !IsHandleCreated) return;
            try
            {
                var btn = new ThumbButton
                {
                    Id = BTN_PLAY_PAUSE,
                    Mask = ThumbButtonMask.Icon | ThumbButtonMask.Tooltip | ThumbButtonMask.Flags,
                    Icon = playing ? _pauseHIcon : _playHIcon,
                    Tip = playing ? "暂停" : "播放",
                    Flags = ThumbButtonFlags.Enabled,
                };
                _taskbarList.ThumbBarUpdateButtons(Handle, 1, new[] { btn });
            }
            catch
            {
                // Ignore taskbar update errors.
            }
        }

        private void SendTaskbarControlToWeb(string action)
        {
            try
            {
                if (_webView != null && _webView.CoreWebView2 != null)
                {
                    string json = string.Format("{{\"type\":\"taskbarControl\",\"action\":\"{0}\"}}", action);
                    _webView.CoreWebView2.PostWebMessageAsJson(json);
                }
            }
            catch
            {
                // Ignore if WebView2 is not ready.
            }
        }

        private void OnWebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            try
            {
                string raw = e.TryGetWebMessageAsString();
                if (string.IsNullOrEmpty(raw)) return;
                if (raw.IndexOf("\"playbackState\"", StringComparison.Ordinal) < 0) return;

                bool playing = raw.IndexOf("\"isPlaying\":true", StringComparison.Ordinal) >= 0;
                if (InvokeRequired)
                {
                    BeginInvoke((Action)(() => UpdatePlayPauseThumbButton(playing)));
                }
                else
                {
                    UpdatePlayPauseThumbButton(playing);
                }
            }
            catch
            {
                // Ignore malformed messages.
            }
        }

        protected override void OnHandleCreated(EventArgs e)
        {
            base.OnHandleCreated(e);
            ApplyDpiMinimumSize();
        }

        protected override void WndProc(ref Message m)
        {
            if (_wmTaskbarCreated != 0 && (uint)m.Msg == _wmTaskbarCreated)
            {
                _thumbButtonsAdded = false;
                EnsureTaskbarThumbButtons();
            }
            else if (m.Msg == WM_DPICHANGED)
            {
                BeginInvoke((Action)ApplyDpiMinimumSize);
            }
            else if (m.Msg == WM_COMMAND)
            {
                long wp = m.WParam.ToInt64();
                int hi = (int)((wp >> 16) & 0xFFFF);
                if (hi == THBN_CLICKED)
                {
                    uint btnId = (uint)(wp & 0xFFFF);
                    if (btnId == BTN_PREV) SendTaskbarControlToWeb("prev");
                    else if (btnId == BTN_PLAY_PAUSE) SendTaskbarControlToWeb("toggle");
                    else if (btnId == BTN_NEXT) SendTaskbarControlToWeb("next");
                    return;
                }
            }
            base.WndProc(ref m);
        }

        private void OnMainFormClosing(object sender, FormClosingEventArgs e)
        {
            try
            {
                if (_prevHIcon != IntPtr.Zero) { DestroyIcon(_prevHIcon); _prevHIcon = IntPtr.Zero; }
                if (_playHIcon != IntPtr.Zero) { DestroyIcon(_playHIcon); _playHIcon = IntPtr.Zero; }
                if (_pauseHIcon != IntPtr.Zero) { DestroyIcon(_pauseHIcon); _pauseHIcon = IntPtr.Zero; }
                if (_nextHIcon != IntPtr.Zero) { DestroyIcon(_nextHIcon); _nextHIcon = IntPtr.Zero; }
            }
            catch { }

            try
            {
                if (_serverProcess != null && !_serverProcess.HasExited)
                {
                    _serverProcess.Kill();
                    _serverProcess.WaitForExit(1500);
                }
            }
            catch
            {
                // Ignore cleanup errors on exit.
            }
        }
    }

    internal static class Program
    {
        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        [STAThread]
        private static void Main()
        {
            try { SetProcessDPIAware(); } catch { }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            Application.Run(new MainForm(baseDir, 37421));
        }
    }
}
