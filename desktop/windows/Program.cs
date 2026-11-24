using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

internal static class Program
{
    [STAThread]
    private static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new WorkspaceWindow());
    }
}

internal sealed class WorkspaceWindow : Form
{
    private readonly Color canvas = Color.FromArgb(23, 26, 32);
    private readonly Label status = new Label();
    private const int UseImmersiveDarkMode = 20;

    [DllImport("dwmapi.dll")]
    private static extern int DwmSetWindowAttribute(IntPtr window, int attribute, ref int value, int size);

    public WorkspaceWindow()
    {
        Text = "SuperAgent";
        StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.Dpi;
        MinimumSize = new Size(620, 480);
        Size = new Size(1320, 850);
        BackColor = canvas;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        status.Text = "Opening your workspace…";
        status.Dock = DockStyle.Fill;
        status.TextAlign = ContentAlignment.MiddleCenter;
        status.ForeColor = Color.FromArgb(239, 241, 245);
        Controls.Add(status);
        Shown += Connect;
    }

    protected override void OnHandleCreated(EventArgs args)
    {
        base.OnHandleCreated(args);
        if (!SystemInformation.HighContrast)
        {
            var dark = 1;
            DwmSetWindowAttribute(Handle, UseImmersiveDarkMode, ref dark, sizeof(int));
        }
    }

    private async void Connect(object sender, EventArgs args)
    {
        try
        {
            var session = await StationLink.ConnectAsync();
            WebView2 view = null;
            try
            {
                var address = session.Address.ToString();
                var approved = new Uri(address, UriKind.Absolute);
                var environment = await CoreWebView2Environment.CreateAsync(null, session.DataFolder);
                if (IsDisposed || Disposing)
                    return;

                view = new WebView2();
                view.Dock = DockStyle.Fill;
                view.DefaultBackgroundColor = canvas;
                view.Visible = false;
                Controls.Add(view);
                await view.EnsureCoreWebView2Async(environment);
                if (IsDisposed || Disposing)
                    return;

                var core = view.CoreWebView2;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.IsWebMessageEnabled = false;

                core.FrameNavigationStarting += (source, navigation) => navigation.Cancel = true;
                core.NewWindowRequested += (source, request) => request.Handled = true;
                core.PermissionRequested += (source, request) => request.State = CoreWebView2PermissionState.Deny;

                ulong? approvedNavigationId = null;
                bool workspaceLoaded = false;
                Action updateTitle = delegate
                {
                    var title = core.DocumentTitle;
                    Text = string.IsNullOrWhiteSpace(title) ||
                        title.IndexOf(address, StringComparison.OrdinalIgnoreCase) >= 0 ||
                        title.IndexOf(approved.AbsoluteUri, StringComparison.OrdinalIgnoreCase) >= 0
                        ? "SuperAgent" : title;
                };

                core.NavigationStarting += (source, navigation) =>
                {
                    Uri target;
                    var hasPlainAuthority = System.Text.RegularExpressions.Regex.IsMatch(
                        navigation.Uri, @"\A[a-zA-Z][a-zA-Z0-9+.-]*://[^@/\\?#]+(?:[/?#]|\z)");
                    if (!hasPlainAuthority ||
                        !Uri.TryCreate(navigation.Uri, UriKind.Absolute, out target) ||
                        target.UserInfo.Length != 0 ||
                        !string.Equals(target.Scheme, approved.Scheme, StringComparison.OrdinalIgnoreCase) ||
                        !string.Equals(target.IdnHost, approved.IdnHost, StringComparison.OrdinalIgnoreCase) ||
                        target.Port != approved.Port)
                    {
                        navigation.Cancel = true;
                        if (!workspaceLoaded)
                            status.Text = "Could not load SuperAgent. The workspace navigation was blocked.";
                        return;
                    }

                    approvedNavigationId = navigation.NavigationId;
                    workspaceLoaded = false;
                };

                core.DocumentTitleChanged += (source, change) =>
                {
                    if (workspaceLoaded)
                        updateTitle();
                };

                core.NavigationCompleted += (source, navigation) =>
                {
                    if (approvedNavigationId != navigation.NavigationId)
                        return;

                    workspaceLoaded = navigation.IsSuccess;
                    if (workspaceLoaded)
                    {
                        updateTitle();
                        status.Visible = false;
                        view.Visible = true;
                        view.BringToFront();
                    }
                    else
                    {
                        Text = "SuperAgent";
                        view.Visible = false;
                        status.Text = "Could not load the SuperAgent workspace.";
                        status.Visible = true;
                        status.BringToFront();
                    }
                };

                core.Navigate(address);
            }
            catch
            {
                if (view != null)
                    view.Dispose();
                throw;
            }
        }
        catch (Exception error)
        {
            if (!IsDisposed && !Disposing)
            {
                Text = "SuperAgent";
                status.Text = "Could not open SuperAgent.\n\n" + StationLink.StartupMessage(error);
                status.Visible = true;
            }
        }
    }
}
