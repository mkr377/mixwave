using System;
using System.Diagnostics;
using System.Drawing;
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
    internal sealed class MainForm : Form
    {
        private readonly WebView2 _webView;
        private readonly Label _loadingLabel;
        private readonly string _baseDir;
        private readonly string _serverUrl;
        private readonly int _port;
        private Process _serverProcess;
        private bool _isFullscreen;
        private FormBorderStyle _prevBorderStyle = FormBorderStyle.Sizable;
        private FormWindowState _prevWindowState = FormWindowState.Maximized;

        public MainForm(string baseDir, int port)
        {
            _baseDir = baseDir;
            _port = port;
            _serverUrl = string.Format("http://127.0.0.1:{0}", port);

            Text = "MixWave";
            BackColor = Color.FromArgb(242, 242, 247);
            MinimumSize = new Size(900, 620);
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

            _loadingLabel = new Label
            {
                Text = "MixWave 正在启动…",
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleCenter,
                Font = new Font("Microsoft YaHei UI", 14f, FontStyle.Regular),
                ForeColor = Color.FromArgb(60, 60, 67),
                BackColor = Color.FromArgb(242, 242, 247),
            };
            Controls.Add(_loadingLabel);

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
                    _loadingLabel.Visible = false;
                };

                _webView.Visible = true;
                _loadingLabel.Visible = false;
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

        private void OnMainFormClosing(object sender, FormClosingEventArgs e)
        {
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
