using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal sealed class DesktopSession
{
    public readonly Uri Address;
    public readonly string DataFolder;

    public DesktopSession(Uri address, string dataFolder)
    {
        Address = address;
        DataFolder = dataFolder;
    }
}

internal sealed class DesktopSettings
{
    public string Node { get; set; }
    public string Runtime { get; set; }
    public string State { get; set; }
    public string CodeProfile { get; set; }
}

internal sealed class DesktopStartupError : Exception
{
    public DesktopStartupError(string message) : base(message) { }
}

internal static class StationLink
{
    private const string Settings = "desktop-settings.json";

    public static async Task<DesktopSession> ConnectAsync()
    {
        var file = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, Settings);
        if (!File.Exists(file)) throw new DesktopStartupError("Install the desktop package before opening it.");
        var settings = new JavaScriptSerializer().Deserialize<DesktopSettings>(File.ReadAllText(file));
        if (settings == null || !Absolute(settings.Node) || !File.Exists(settings.Node) ||
            !string.Equals(Path.GetFileName(settings.Node), "node.exe", StringComparison.OrdinalIgnoreCase) ||
            !Absolute(settings.Runtime) || !Absolute(settings.State) || !Directory.Exists(settings.State))
        {
            throw new DesktopStartupError("Open Setup again and confirm the installed Station and its state folder.");
        }
        if (!string.IsNullOrEmpty(settings.CodeProfile) && (!Absolute(settings.CodeProfile) || !File.Exists(settings.CodeProfile)))
            throw new DesktopStartupError("Use Setup to select the approved development profile.");
        var dataFolder = Path.Combine(settings.State, "desktop-webview");
        var link = Path.Combine(settings.State, "operator-link.txt");
        using (var handler = new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false })
        using (var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(2) })
        {
            var ready = await ReadyLink(client, link);
            if (ready != null) return new DesktopSession(ready, dataFolder);

            var cli = Path.Combine(settings.Runtime, "src", "operator-cli.js");
            if (!File.Exists(cli)) throw new DesktopStartupError("Install the Station runtime using Setup.");
            var args = Quote(cli) + " serve --creator --port 0 --console-port 0 --state-dir " + Quote(settings.State);
            if (!string.IsNullOrEmpty(settings.CodeProfile)) args += " --workspace-code-profile " + Quote(settings.CodeProfile);

            using (var process = Process.Start(new ProcessStartInfo(settings.Node, args) {
                WorkingDirectory = settings.Runtime, UseShellExecute = false, CreateNoWindow = true,
                WindowStyle = ProcessWindowStyle.Hidden
            }))
            {
                var wait = Stopwatch.StartNew();
                while (wait.Elapsed < TimeSpan.FromSeconds(16))
                {
                    ready = await ReadyLink(client, link);
                    if (ready != null) return new DesktopSession(ready, dataFolder);
                    if (process == null || (process.HasExited && wait.Elapsed >= TimeSpan.FromSeconds(3))) break;
                    await Task.Delay(250);
                }
            }
        }
        throw new DesktopStartupError("The Station did not answer. Check that its state folder is available, then reopen SuperAgent.");
    }

    private static bool Absolute(string path)
    {
        if (string.IsNullOrWhiteSpace(path) || !Path.IsPathRooted(path)) return false;
        return Path.GetPathRoot(path).Length >= 3 && path == Path.GetFullPath(path);
    }

    private static string Quote(string value)
    {
        if (value.IndexOfAny(new[] { '"', '\r', '\n' }) >= 0) throw new DesktopStartupError("Use ordinary absolute paths in Setup.");
        var tail = value.Length - value.TrimEnd('\\').Length;
        return "\"" + value + new string('\\', tail) + "\"";
    }

    private static async Task<Uri> ReadyLink(HttpClient client, string file)
    {
        string raw;
        try { raw = File.ReadAllText(file).Trim(); }
        catch (IOException) { return null; }
        Uri address;
        if (!Uri.TryCreate(raw, UriKind.Absolute, out address) || address.Scheme != Uri.UriSchemeHttp ||
            address.Host != "127.0.0.1" || address.Port <= 0 || address.UserInfo.Length != 0 ||
            address.AbsolutePath != "/" || address.Query.Length != 0 || !Regex.IsMatch(address.Fragment, "^#[a-f0-9]{64}$"))
            return null;
        using (var request = new HttpRequestMessage(HttpMethod.Get, new Uri(address, "/api/state")))
        {
            request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", address.Fragment.Substring(1));
            try
            {
                using (var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead))
                    if (response.StatusCode == HttpStatusCode.OK && response.Content.Headers.ContentType != null &&
                        response.Content.Headers.ContentType.MediaType == "application/json") return address;
            }
            catch (HttpRequestException) { }
            catch (TaskCanceledException) { }
        }
        return null;
    }

    public static string StartupMessage(Exception error)
    {
        if (error is Microsoft.Web.WebView2.Core.WebView2RuntimeNotFoundException)
            return "Install the Microsoft Edge WebView2 Runtime and reopen SuperAgent.";
        return error is DesktopStartupError ? error.Message : "Check your Station and the WebView2 Runtime, then reopen SuperAgent.";
    }
}
