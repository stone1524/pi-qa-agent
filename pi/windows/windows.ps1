# One request per process. Only the configured app's main HWND is a UIA root.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

function Assert-Target {
    $app.Refresh()
    if ($app.HasExited -or $app.MainWindowHandle -ne $hwnd -or
        ![WindowQA]::Valid($hwnd, $request.pid) -or
        ![string]::Equals($app.MainWindowTitle, $request.title, [StringComparison]::Ordinal)) { throw 'target' }
}

function Read-Node($element, $depth, $chrome) {
    if ($depth -gt 32 -or ++$script:count -gt 256) { throw 'limit' }
    $info = $element.Current
    if ($info.ProcessId -ne $request.pid -or $info.IsPassword) { throw 'blocked' }
    $native = [IntPtr]$info.NativeWindowHandle
    if ($native -ne [IntPtr]::Zero -and ![WindowQA]::InScope($hwnd, $native, $request.pid)) { throw 'blocked' }
    $role = $info.ControlType.ProgrammaticName.Substring('ControlType.'.Length)
    if (($depth -gt 1 -and $role -eq 'Window') -or $info.ClassName -match $blockedClass) { throw 'blocked' }
    $id = $info.AutomationId
    $name = $info.Name
    if ($id -match $sensitive -or $name -match $sensitive -or $info.ClassName -match $sensitive) { throw 'blocked' }

    # Check the entire subtree for protected controls, but do not expose OS window chrome.
    $chrome = $chrome -or $role -in @('TitleBar', 'MenuBar')
    if (!$chrome) {
        if ($collect) {
            $rect = $info.BoundingRectangle
            $x = $y = $width = $height = 0
            if (!$rect.IsEmpty) {
                $x = [Math]::Round($rect.X - $bounds.X)
                $y = [Math]::Round($rect.Y - $bounds.Y)
                $width = [Math]::Round($rect.Width)
                $height = [Math]::Round($rect.Height)
            }
            $nodes.Add(@{role=$role; name=$name.Substring(0,[Math]::Min(512,$name.Length))
                id=$id.Substring(0,[Math]::Min(512,$id.Length)); x=$x; y=$y; width=$width; height=$height})
        }
        if ($step.action -ceq 'click' -and
            (($step.id -and $id.Equals($step.id)) -or
             ($step.role -ceq 'Button' -and $role -ceq 'Button' -and $name.Equals($step.name)))) {
            $found.Add($element)
        }
    }
    $child = $walker.GetFirstChild($element)
    while ($null -ne $child) {
        Read-Node $child ($depth + 1) $chrome
        $child = $walker.GetNextSibling($child)
    }
}

function Read-Window {
    Assert-Target
    $script:count = 0
    $root = [System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    Read-Node $root 1 $false
    Assert-Target
}

function Invoke-Button {
    if ($found.Count -ne 1) { throw 'selector' }
    $button = $found[0]
    $info = $button.Current
    if ($info.ProcessId -ne $request.pid -or $info.IsPassword -or !$info.IsEnabled -or $info.IsOffscreen -or
        $info.ControlType -ne [System.Windows.Automation.ControlType]::Button -or
        $info.Name -match $sensitive -or $info.AutomationId -match $sensitive -or
        ($step.id -and !$info.AutomationId.Equals($step.id)) -or
        (!$step.id -and !$info.Name.Equals($step.name))) { throw 'selector' }
    $pattern = $null
    if (!$button.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) { throw 'selector' }
    Assert-Target
    $pattern.Invoke()
    return @{clicked=$true}
}

function Save-Window {
    $file = $step.path
    if ($file -notmatch '^[a-z]:\\[^:*?"<>|]+\.png$' -or
        [IO.DriveInfo]::new($file.Substring(0,3)).DriveType -ne [IO.DriveType]::Fixed) { throw 'capture' }
    $directory = [IO.Directory]::GetParent($file)
    while ($directory) {
        if (!$directory.Exists -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'capture' }
        $directory = $directory.Parent
    }
    $w = $bounds.Width
    $h = $bounds.Height
    if ($w -le 0 -or $h -le 0 -or $w -gt 8192 -or $h -gt 8192 -or ($w*$h) -gt 16777216) { throw 'capture' }
    $bitmap = [Drawing.Bitmap]::new($w,$h,[Drawing.Imaging.PixelFormat]::Format24bppRgb)
    try {
        $g = [Drawing.Graphics]::FromImage($bitmap)
        try {
            $dc = $g.GetHdc()
            try {
                Assert-Target
                if (![WindowQA]::PrintWindow($hwnd,$dc,2)) { throw 'capture' }
            } finally { $g.ReleaseHdc($dc) }
        } finally { $g.Dispose() }
        # Never fall back to a desktop screenshot, even for unsupported renderers.
        Read-Window
        if ($bounds -ne [WindowQA]::Bounds($hwnd)) { throw 'capture' }
        try {
            $outFile = [IO.File]::Open($file,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
            try { $bitmap.Save($outFile,[Drawing.Imaging.ImageFormat]::Png) }
            finally { $outFile.Dispose() }
        } catch { throw 'capture' }
    } finally { $bitmap.Dispose() }
    return @{path=$file; width=$w; height=$h}
}

try {
    $request = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine())) | ConvertFrom-Json
    $step = $request.step
    $sensitive = 'password|passcode|credential|windows security|sign[ -]?in|log[ -]?in|\u5bc6[\u7801\u78bc]|\u51ed\u636e|\u6191\u8b49|\u767b[\u5f55\u5165]|\u9a8c\u8bc1\u7801|\u9a57\u8b49\u78bc|\u53e3\u4ee4'
    $blockedClass = '^(#32770|Shell_TrayWnd|Progman|WorkerW|Windows\.UI\.Core\.CoreWindow)$'
    if ($request.pid -le 4 -or [string]::IsNullOrWhiteSpace($request.title) -or
        $request.title -match $sensitive) { throw 'blocked' }
    try { $app = [Diagnostics.Process]::GetProcessById($request.pid) } catch { throw 'target' }
    if ($app.SessionId -eq 0 -or $app.SessionId -ne [Diagnostics.Process]::GetCurrentProcess().SessionId -or
        $app.ProcessName -match '^(explorer|logonui|winlogon|lsass|consent|credentialuibroker|systemsettings|securityhealthsystray|shellexperiencehost|startmenuexperiencehost|applicationframehost|windowssecurity|lockapp)$' -or
        $app.MainModule.FileName.StartsWith($env:SystemRoot + '\',[StringComparison]::OrdinalIgnoreCase)) { throw 'blocked' }
    $hwnd = $app.MainWindowHandle
    if ($hwnd -eq [IntPtr]::Zero) { throw 'target' }
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase,System.Drawing
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
public static class WindowQA {
    [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr h, out int pid);
    [DllImport("user32.dll")] static extern bool IsChild(IntPtr root, IntPtr child);
    [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr h);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [StructLayout(LayoutKind.Sequential)] struct RECT { public int L,T,R,B; }
    public static bool InScope(IntPtr root, IntPtr h, int pid) {
        int actual;
        return GetWindowThreadProcessId(h, out actual) != 0 && actual == pid && (h == root || IsChild(root,h));
    }
    public static bool Valid(IntPtr h, int pid) {
        return InScope(h,h,pid) && IsWindowVisible(h) && IsWindowEnabled(h) && !IsIconic(h);
    }
    public static Rectangle Bounds(IntPtr h) {
        RECT r;
        if (!GetWindowRect(h, out r)) throw new InvalidOperationException();
        return Rectangle.FromLTRB(r.L,r.T,r.R,r.B);
    }
}
'@
    [void][WindowQA]::SetProcessDPIAware()
    Assert-Target
    # Initialize the .NET proxy manager on this HWND first. Without the proxies below,
    # WinForms can report both buttons and password edits as generic panes.
    [void][System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    Add-Type -AssemblyName UIAutomationClientsideProviders
    $providers = [AppDomain]::CurrentDomain.GetAssemblies() | Where-Object { $_.GetName().Name -eq 'UIAutomationClientsideProviders' }
    [System.Windows.Automation.ClientSettings]::RegisterClientSideProviderAssembly($providers.GetName())
    $bounds = [WindowQA]::Bounds($hwnd)
    $walker = [System.Windows.Automation.TreeWalker]::RawViewWalker
    $collect = $step.action -ceq 'tree'
    $nodes = [Collections.Generic.List[object]]::new()
    $found = [Collections.Generic.List[object]]::new()
    Read-Window
    switch -CaseSensitive ($step.action) {
        'tree' { $result = @{nodes=$nodes.ToArray()} }
        'click' { $result = Invoke-Button }
        'capture' { $result = Save-Window }
        default { throw 'blocked' }
    }
    $reply = @{ok=$true; result=$result}
} catch {
    $code = $_.Exception.Message
    if ($code -notin @('target','blocked','limit','selector','capture')) { $code = 'unavailable' }
    $reply = @{ok=$false; code=$code}
}
[Console]::WriteLine(($reply | ConvertTo-Json -Depth 6 -Compress))
