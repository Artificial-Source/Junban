$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
if (-not [Environment]::UserInteractive -or (Get-Process -Id $PID).SessionId -eq 0) {
    [Console]::Error.WriteLine('Windows runner has no interactive desktop in this session')
    exit 77
}
$p = Get-Process -Id ([int]$env:JUNBAN_UI_PID) -ErrorAction SilentlyContinue
if ($null -eq $p -or $p.MainWindowHandle -eq [IntPtr]::Zero) { exit 3 }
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
        if ($match -and -not $node.Current.IsOffscreen) {
            if ($env:JUNBAN_UI_ACTION -eq 'observe') { exit 0 }
            $pattern = $null
            if ($node.Current.IsEnabled -and $node.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
                $pattern.Invoke()
                exit 0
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
