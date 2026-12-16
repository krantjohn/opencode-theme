// Native Windows desktop shell for OpenCode Theme Studio (WebView2).
// Compiled with the .NET Framework 4.x csc.exe by dev/scripts/build-exe.js; no .NET SDK required.
// WebView2 managed DLLs and WebView2Loader.dll are embedded into the single exe and loaded at runtime.
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

namespace OpenCodeThemeStudio
{
    static class Program
    {
        private const int StudioPort = 8326;
        private const string StudioUrl = "http://127.0.0.1:8326/";
        private static Process _node;
        private static Mutex _singleInstance;

        [STAThread]
        static void Main()
        {
            bool createdNew = true;
            _singleInstance = new Mutex(true, "OpenCodeThemeStudio.SingleInstance", out createdNew);
            if (!createdNew)
            {
                OpenInBrowser(StudioUrl);
                return;
            }

            AppDomain.CurrentDomain.AssemblyResolve += ResolveEmbeddedAssembly;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.ApplicationExit += delegate { StopNode(); };
            Run();
        }

        [MethodImpl(MethodImplOptions.NoInlining)]
        static void Run()
        {
            var projectRoot = FindProjectRoot();
            if (projectRoot == null)
            {
                MessageBox.Show(
                    "找不到 opencode-theme 项目目录（需要 core/theme_engine.js）。\n\n请把 OpenCodeThemeStudio.exe 放在项目根目录下运行，或设置环境变量 OPENCODE_THEME_ROOT 指向项目目录。",
                    "OpenCode Theme Studio",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }
            if (!ServerAlive())
            {
                _node = StartNode(projectRoot);
                if (_node == null)
                {
                    MessageBox.Show(
                        "无法启动内置的 Node.js 运行时。\n\n请确认 OpenCodeThemeStudio.exe 所在目录包含完整的 node\\node.exe（请使用完整的发行包，不要单独移动 exe）。",
                        "OpenCode Theme Studio",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Error
                    );
                    return;
                }
            }
            if (!WebView2RuntimeInstalled())
            {
                WaitForServerSync(12000);
                MessageBox.Show(
                    "未检测到 WebView2 Runtime，将使用默认浏览器打开 Studio 工作台。\n\n如需原生窗口，可安装 Microsoft Edge WebView2 Runtime 后重试。",
                    "OpenCode Theme Studio",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Information
                );
                _node = null; // keep the hidden Studio server alive for the browser tab
                OpenInBrowser(StudioUrl);
                return;
            }
            try
            {
                var loaderDir = ExtractLoader();
                WebView2Bootstrap.Prepare(loaderDir);
            }
            catch (Exception ex)
            {
                WaitForServerSync(8000);
                MessageBox.Show(
                    "WebView2 初始化失败，将在默认浏览器中打开 Studio：\n" + ex.Message,
                    "OpenCode Theme Studio",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                _node = null; // keep the hidden Studio server alive for the browser tab
                OpenInBrowser(StudioUrl);
                return;
            }
            Application.Run(new StudioForm());
        }

        static bool WebView2RuntimeInstalled()
        {
            try
            {
                var keys = new[]
                {
                    @"SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
                    @"SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}",
                };
                foreach (var path in keys)
                {
                    using (var key = Registry.LocalMachine.OpenSubKey(path))
                    {
                        if (HasPv(key)) return true;
                    }
                    using (var key = Registry.CurrentUser.OpenSubKey(path))
                    {
                        if (HasPv(key)) return true;
                    }
                }
            }
            catch { /* registry unavailable */ }
            return false;
        }

        static bool HasPv(RegistryKey key)
        {
            if (key == null) return false;
            var pv = key.GetValue("pv") as string;
            return !string.IsNullOrEmpty(pv) && pv != "0.0.0.0";
        }

        public static bool WaitForServerSync(int timeoutMs)
        {
            try
            {
                using (var http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(800) })
                {
                    var deadline = Environment.TickCount + timeoutMs;
                    while (Environment.TickCount < deadline)
                    {
                        try
                        {
                            var res = http.GetAsync("http://127.0.0.1:8326/api/theme").Result;
                            if (res.IsSuccessStatusCode) return true;
                        }
                        catch { /* retry */ }
                        Thread.Sleep(250);
                    }
                }
            }
            catch { /* ignore */ }
            return false;
        }

        static Assembly ResolveEmbeddedAssembly(object sender, ResolveEventArgs args)
        {
            var name = new AssemblyName(args.Name).Name;
            string resource = null;
            if (name == "Microsoft.Web.WebView2.Core") resource = "WebView2Core.dll";
            else if (name == "Microsoft.Web.WebView2.WinForms") resource = "WebView2WinForms.dll";
            if (resource == null) return null;
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource))
            {
                if (stream == null) return null;
                var bytes = new byte[stream.Length];
                int offset = 0;
                while (offset < bytes.Length)
                {
                    int read = stream.Read(bytes, offset, bytes.Length - offset);
                    if (read <= 0) break;
                    offset += read;
                }
                return Assembly.Load(bytes);
            }
        }

        static string ExtractLoader()
        {
            var dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OpenCodeThemeStudio");
            Directory.CreateDirectory(dir);
            var target = Path.Combine(dir, "WebView2Loader.dll");
            using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("WebView2Loader.dll"))
            {
                if (stream == null) throw new Exception("缺少内置 WebView2Loader.dll 资源");
                var bytes = new byte[stream.Length];
                int offset = 0;
                while (offset < bytes.Length)
                {
                    int read = stream.Read(bytes, offset, bytes.Length - offset);
                    if (read <= 0) break;
                    offset += read;
                }
                bool same = false;
                try
                {
                    if (File.Exists(target) && new FileInfo(target).Length == bytes.Length) same = true;
                }
                catch { /* rewrite */ }
                if (!same)
                {
                    File.WriteAllBytes(target, bytes);
                }
            }
            return dir;
        }

        static string FindProjectRoot()
        {
            var env = Environment.GetEnvironmentVariable("OPENCODE_THEME_ROOT");
            if (!string.IsNullOrEmpty(env) && File.Exists(Path.Combine(env, "core", "theme_engine.js"))) return env;
            var starts = new[] { AppDomain.CurrentDomain.BaseDirectory, Environment.CurrentDirectory };
            foreach (var start in starts)
            {
                if (string.IsNullOrEmpty(start)) continue;
                var dir = new DirectoryInfo(start);
                while (dir != null)
                {
                    if (File.Exists(Path.Combine(dir.FullName, "core", "theme_engine.js"))) return dir.FullName;
                    dir = dir.Parent;
                }
            }
            return null;
        }

        static string FindNode(string projectRoot)
        {
            // Prefer the Node.js runtime bundled with the release package.
            var bundled = Path.Combine(projectRoot, "node", "node.exe");
            if (File.Exists(bundled)) return bundled;
            var env = Environment.GetEnvironmentVariable("NODE_EXE");
            if (!string.IsNullOrEmpty(env) && File.Exists(env)) return env;
            var candidates = new[]
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), "nodejs", "node.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "nodejs", "node.exe"),
            };
            foreach (var c in candidates)
            {
                if (File.Exists(c)) return c;
            }
            return "node";
        }

        static Process StartNode(string projectRoot)
        {
            try
            {
                var psi = new ProcessStartInfo(FindNode(projectRoot), "core/theme_engine.js --studio --no-open")
                {
                    WorkingDirectory = projectRoot,
                    UseShellExecute = false,
                    CreateNoWindow = true,
                    RedirectStandardOutput = true,
                    RedirectStandardError = true,
                };
                var process = new Process();
                process.StartInfo = psi;
                process.OutputDataReceived += delegate { };
                process.ErrorDataReceived += delegate { };
                process.Start();
                process.BeginOutputReadLine();
                process.BeginErrorReadLine();
                return process;
            }
            catch
            {
                return null;
            }
        }

        static bool ServerAlive()
        {
            try
            {
                using (var http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(800) })
                {
                    var res = http.GetAsync("http://127.0.0.1:8326/api/theme").Result;
                    return res.IsSuccessStatusCode;
                }
            }
            catch
            {
                return false;
            }
        }

        public static async Task WaitForServerAsync(int timeoutMs)
        {
            using (var http = new HttpClient { Timeout = TimeSpan.FromMilliseconds(800) })
            {
                var deadline = Environment.TickCount + timeoutMs;
                while (Environment.TickCount < deadline)
                {
                    try
                    {
                        var res = await http.GetAsync("http://127.0.0.1:8326/api/theme");
                        if (res.IsSuccessStatusCode) return;
                    }
                    catch { /* retry */ }
                    await Task.Delay(250);
                }
            }
        }

        static void StopNode()
        {
            try
            {
                if (_node != null && !_node.HasExited)
                {
                    _node.Kill();
                    _node.WaitForExit(2000);
                }
            }
            catch { /* ignore */ }
            _node = null;
        }

        public static void OpenInBrowser(string url)
        {
            try
            {
                Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
            }
            catch { /* ignore */ }
        }

        public static void DetachNode()
        {
            _node = null;
        }
    }

    static class WebView2Bootstrap
    {
        [MethodImpl(MethodImplOptions.NoInlining)]
        public static void Prepare(string loaderDir)
        {
            Microsoft.Web.WebView2.Core.CoreWebView2Environment.SetLoaderDllFolderPath(loaderDir);
        }
    }

    sealed class StudioForm : Form
    {
        private Microsoft.Web.WebView2.WinForms.WebView2 _web;

        public StudioForm()
        {
            Text = "OpenCode Theme Studio";
            try { Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); } catch { }
            Width = 1440;
            Height = 940;
            MinimumSize = new Size(1024, 680);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(8, 7, 15);
            _web = new Microsoft.Web.WebView2.WinForms.WebView2();
            _web.Dock = DockStyle.Fill;
            _web.DefaultBackgroundColor = Color.FromArgb(8, 7, 15);
            Controls.Add(_web);
            Load += async delegate { await InitAsync(); };
        }

        private async Task InitAsync()
        {
            try
            {
                var userData = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "OpenCodeThemeStudio", "WebView2");
                var env = await Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(null, userData);
                await _web.EnsureCoreWebView2Async(env);
                await Program.WaitForServerAsync(12000);
                _web.CoreWebView2.Settings.IsStatusBarEnabled = false;
                _web.CoreWebView2.Navigate("http://127.0.0.1:8326/");
            }
            catch (Exception ex)
            {
                Program.WaitForServerSync(8000);
                MessageBox.Show(
                    "桌面窗口初始化失败，已改用默认浏览器打开 Studio：\n" + ex.Message,
                    "OpenCode Theme Studio",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                Program.OpenInBrowser("http://127.0.0.1:8326/");
                Program.DetachNode();
                Close();
            }
        }
    }
}
