$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
    [Console]::Error.WriteLine('Windows runner has no interactive desktop in this session')
    exit 77
}
$p = Get-Process -Id ([int]$env:JUNBAN_UI_PID) -ErrorAction SilentlyContinue
if ($null -eq $p -or $p.MainWindowHandle -eq [IntPtr]::Zero) { exit 3 }
if ($env:JUNBAN_UI_ACTION -eq 'press') {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class JunbanNativeClick {
    [StructLayout(LayoutKind.Sequential)]
    private struct Mouse {
        public int x, y;
        public uint data, flags, timestamp;
        public IntPtr extra;
    }
    [StructLayout(LayoutKind.Sequential)]
    private struct Input {
        public uint type;
        public Mouse mouse;
    }
    [DllImport("user32.dll")] private static extern bool SetCursorPos(int x, int y);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] private static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] private static extern uint SendInput(uint count, Input[] inputs, int size);
    public static bool Press(IntPtr target, int x, int y) {
        SetForegroundWindow(target);
        if (GetForegroundWindow() != target || !SetCursorPos(x, y)) return false;
        var events = new Input[] {
            new Input { mouse = new Mouse { flags = 2 } },
            new Input { mouse = new Mouse { flags = 4 } }
        };
        return SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(Input))) == events.Length;
    }
}
'@
}
$root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
$scope = [System.Windows.Automation.TreeScope]::Descendants
$nameProperty = [System.Windows.Automation.AutomationElement]::NameProperty
$prefix = $env:JUNBAN_UI_MATCH -eq 'prefix'
try {
    if ($prefix) {
        # Fetch names in one request rather than making a UIA RPC for each
        # property and sibling in WebView2's tree.
        $cache = [System.Windows.Automation.CacheRequest]::new()
        $cache.Add($nameProperty)
        $active = $cache.Activate()
        try {
            $nodes = $root.FindAll($scope, [System.Windows.Automation.Condition]::TrueCondition)
        } finally {
            $active.Dispose()
        }
    } else {
        $condition = [System.Windows.Automation.PropertyCondition]::new($nameProperty, $env:JUNBAN_UI_TEXT)
        $nodes = if ($env:JUNBAN_UI_ACTION -eq 'observe') {
            $visible = [System.Windows.Automation.PropertyCondition]::new(
                [System.Windows.Automation.AutomationElement]::IsOffscreenProperty, $false)
            $root.FindFirst($scope, [System.Windows.Automation.AndCondition]::new($condition, $visible))
        } else {
            $root.FindAll($scope, $condition)
        }
    }
} catch [System.Windows.Automation.ElementNotAvailableException] { exit 3 }
foreach ($node in $nodes) {
    try {
        $match = if ($prefix) {
            $name = $node.Cached.Name
            $name -and $name.StartsWith($env:JUNBAN_UI_TEXT, [StringComparison]::Ordinal)
        } else { $node.Current.Name -ceq $env:JUNBAN_UI_TEXT }
        if ($match) {
            if ($env:JUNBAN_UI_ACTION -eq 'observe') {
                if (-not $node.Current.IsOffscreen) { exit 0 }
            } elseif ($node.Current.IsEnabled -and $node.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) {
                $pattern = $null
                if ($node.Current.IsOffscreen -and $node.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$pattern)) {
                    $pattern.ScrollIntoView()
                }
                if ($env:JUNBAN_UI_ACTION -eq 'invoke') {
                    $pattern = $null
                    if (-not $node.Current.IsOffscreen -and
                        $node.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                        $pattern.Invoke()
                        exit 0
                    }
                    continue
                }
                $point = [System.Windows.Point]::new(0.0, 0.0)
                if ($node.TryGetClickablePoint([ref]$point) -and
                    [JunbanNativeClick]::Press($p.MainWindowHandle, [int]$point.X, [int]$point.Y)) { exit 0 }
            }
        }
    } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
}
exit 3
