$ErrorActionPreference = 'Stop'
$clock = [Diagnostics.Stopwatch]::StartNew()
function Trace($stage) {
    [Console]::Error.WriteLine(('uia-stage: {0}ms {1}' -f $clock.ElapsedMilliseconds, $stage))
    [Console]::Error.Flush()
}
Trace ("ready arch=$env:PROCESSOR_ARCHITECTURE wow64=$env:PROCESSOR_ARCHITEW6432 " +
       "64bit=$([Environment]::Is64BitProcess) apartment=$([Threading.Thread]::CurrentThread.ApartmentState)")
Trace "shell=$([Diagnostics.Process]::GetCurrentProcess().MainModule.FileName)"
# Bind the inbox .NET Framework assemblies by strong name instead of
# PowerShell's Add-Type module and partial-name resolution.
foreach ($assembly in @('UIAutomationTypes', 'UIAutomationClient')) {
    Trace "loading framework assembly $assembly"
    $loaded = [Reflection.Assembly]::Load("$assembly, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35")
    Trace "loaded $($loaded.GetName().Name)"
}
Trace 'checking interactive window station'
if (-not [Environment]::UserInteractive) { exit 77 }
Trace 'checking observer session ID'
if ([Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0) { exit 77 }
Trace 'looking up target process'
try {
    $p = [Diagnostics.Process]::GetProcessById([int]$env:JUNBAN_UI_PID)
} catch [ArgumentException] {
    Trace 'process unavailable'
    exit 3
}
Trace 'looking up target main window'
$handle = $p.MainWindowHandle
if ($handle -eq [IntPtr]::Zero) { Trace 'main window unavailable'; exit 3 }
Trace "selected hwnd=$($handle.ToInt64())"
if ($env:JUNBAN_UI_ACTION -eq 'press') {
    Trace 'compiling input driver'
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
Trace 'input driver ready'
Trace 'resolving UI Automation root'
$root = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
Trace 'resolved UI Automation root'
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
            Trace 'searching cached prefix candidates'
            $nodes = $root.FindAll($scope, [System.Windows.Automation.Condition]::TrueCondition)
        } finally {
            $active.Dispose()
        }
    } else {
        $condition = [System.Windows.Automation.PropertyCondition]::new($nameProperty, $env:JUNBAN_UI_TEXT)
        $nodes = if ($env:JUNBAN_UI_ACTION -eq 'observe') {
            $visible = [System.Windows.Automation.PropertyCondition]::new(
                [System.Windows.Automation.AutomationElement]::IsOffscreenProperty, $false)
            Trace 'searching first visible exact name'
            $root.FindFirst($scope, [System.Windows.Automation.AndCondition]::new($condition, $visible))
        } else {
            Trace 'searching exact name candidates'
            $root.FindAll($scope, $condition)
        }
    }
} catch [System.Windows.Automation.ElementNotAvailableException] { exit 3 }
Trace 'search completed; checking matching controls'
foreach ($node in $nodes) {
    try {
        $match = if ($prefix) {
            $name = $node.Cached.Name
            $name -and $name.StartsWith($env:JUNBAN_UI_TEXT, [StringComparison]::Ordinal)
        } else { $node.Current.Name -ceq $env:JUNBAN_UI_TEXT }
        if ($match) {
            Trace 'checking matched control visibility or action support'
            if ($env:JUNBAN_UI_ACTION -eq 'observe') {
                if (-not $node.Current.IsOffscreen) { exit 0 }
            } elseif ($node.Current.IsEnabled -and $node.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) {
                $pattern = $null
                if ($node.Current.IsOffscreen -and $node.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$pattern)) {
                    Trace 'scrolling matched control into view'
                    $pattern.ScrollIntoView()
                }
                if ($env:JUNBAN_UI_ACTION -eq 'invoke') {
                    $pattern = $null
                    if (-not $node.Current.IsOffscreen -and
                        $node.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                        Trace 'invoking matched control'
                        $pattern.Invoke()
                        exit 0
                    }
                    continue
                }
                Trace 'resolving click point and sending native mouse input'
                $point = [System.Windows.Point]::new(0.0, 0.0)
                if ($node.TryGetClickablePoint([ref]$point) -and
                    [JunbanNativeClick]::Press($handle, [int]$point.X, [int]$point.Y)) { exit 0 }
            }
        }
    } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
}
Trace 'no actionable visible match'
exit 3
