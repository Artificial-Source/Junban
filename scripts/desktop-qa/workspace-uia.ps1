param([Parameter(Mandatory)][int]$AppPid, [Parameter(Mandatory)][string]$TaskTitle)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$end = [datetime]::UtcNow.AddSeconds(12)
$name = [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty, "Complete task: $TaskTitle")
while ([datetime]::UtcNow -lt $end) {
    $process = Get-Process -Id $AppPid
    $handle = $process.MainWindowHandle
    if ($handle -ne [IntPtr]::Zero -and $process.MainWindowTitle -eq 'Junban') {
        $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
        $control = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $name)
        if ($null -ne $control -and -not $control.Current.IsOffscreen -and -not $control.Current.BoundingRectangle.IsEmpty) {
            Write-Output 'observed workspace task control'
            exit 0
        }
    }
    Start-Sleep -Milliseconds 200
}
[Console]::Error.WriteLine('Task control absent from visible Junban UIA window (or no interactive desktop).')
exit 4
