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
    private static Input MouseInput(uint flags) {
        return new Input {
            type = 0,
            mouse = new Mouse { x = 0, y = 0, data = 0, flags = flags, timestamp = 0, extra = IntPtr.Zero }
        };
    }
    public static bool Press(IntPtr target, int x, int y) {
        SetForegroundWindow(target);
        if (GetForegroundWindow() != target || !SetCursorPos(x, y)) return false;
        var events = new Input[] { MouseInput(2), MouseInput(4) };
        return SendInput((uint)events.Length, events, Marshal.SizeOf(typeof(Input))) == events.Length;
    }
}
'@
}
$root = [System.Windows.Automation.AutomationElement]::FromHandle($p.MainWindowHandle)
$walk = [System.Windows.Automation.TreeWalker]::RawViewWalker
$nodes = [System.Collections.Generic.Queue[System.Windows.Automation.AutomationElement]]::new()
$nodes.Enqueue($root)
for ($seen = 0; $nodes.Count -gt 0 -and $seen -lt 20000; $seen++) {
    $node = $nodes.Dequeue()
    try {
        $name = $node.Current.Name
        $match = if ($env:JUNBAN_UI_MATCH -eq 'prefix') {
            $name -and $name.StartsWith($env:JUNBAN_UI_TEXT, [StringComparison]::Ordinal)
        } else { $name -ceq $env:JUNBAN_UI_TEXT }
        if ($match) {
            if ($env:JUNBAN_UI_ACTION -eq 'observe') {
                if (-not $node.Current.IsOffscreen) { exit 0 }
            } elseif ($node.Current.IsEnabled -and $node.Current.ControlType -eq [System.Windows.Automation.ControlType]::Button) {
                $pattern = $null
                if ($node.Current.IsOffscreen -and $node.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern, [ref]$pattern)) {
                    $pattern.ScrollIntoView()
                }
                $point = [System.Windows.Point]::new(0, 0)
                if ($node.TryGetClickablePoint([ref]$point) -and
                    [JunbanNativeClick]::Press($p.MainWindowHandle, [int]$point.X, [int]$point.Y)) { exit 0 }
            }
        }
        $child = $walk.GetFirstChild($node)
        while ($null -ne $child) {
            $nodes.Enqueue($child)
            $child = $walk.GetNextSibling($child)
        }
    } catch [System.Windows.Automation.ElementNotAvailableException] { continue }
}
exit 3
