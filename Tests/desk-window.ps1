# Windows accessibility helpers for an isolated, paused copy started by the test.
# Resolve the client window by that child process and never send global input.
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$desc = [System.Windows.Automation.TreeScope]::Descendants
$byName = [System.Windows.Automation.AutomationElement]::NameProperty
$byType = [System.Windows.Automation.AutomationElement]::ControlTypeProperty
$buttons = [System.Windows.Automation.PropertyCondition]::new($byType,[System.Windows.Automation.ControlType]::Button)
$invoke = [System.Windows.Automation.InvokePattern]::Pattern

function Get-DeskElement([string]$Label,[switch]$Button) {
    $name = [System.Windows.Automation.PropertyCondition]::new($byName,$Label)
    $condition = if ($Button) { [System.Windows.Automation.AndCondition]::new($name, $buttons) } else { $name }
    $window.FindFirst($desc,$condition)
}
function Wait-DeskElement([string]$Label,[switch]$Button,[int]$Seconds=45) {
    $clock = [Diagnostics.Stopwatch]::StartNew()
    do {
        if ($proc.HasExited) {throw 'Program closed unexpectedly'}
        $found = Get-DeskElement $Label -Button:$Button
        if ($found) {return $found}
        Start-Sleep -Milliseconds 120
    } while($clock.Elapsed.TotalSeconds -lt $Seconds)
    $names = @($window.FindAll($desc,$buttons) | ForEach-Object { $_.Current.Name })
    $names | Set-Content -LiteralPath "$root/buttons.txt"
    throw "Could not find $Label in the new Windows app. See buttons.txt"
}
function Invoke-DeskAction([string]$Label, $Element=$null) {
    if ($Label -match '^(Play|Listen|Pause)') { throw 'This check stays silent' }
    $el = if ($Element) { $Element } else { Wait-DeskElement $Label -Button }
    if ($el.Current.Name -ne $Label) {throw "Unexpected action for $Label"}
    if (!$el.Current.IsEnabled) {throw "Disabled action $Label"}
    if ($el.Current.IsOffscreen) {
        $scroll = $null
        if ($el.TryGetCurrentPattern([System.Windows.Automation.ScrollItemPattern]::Pattern,[ref]$scroll)) { $scroll.ScrollIntoView() }
    }
    $pattern = $null
    if ($el.TryGetCurrentPattern($invoke,[ref]$pattern)) {
        $pattern.Invoke()
    } elseif ($el.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern,[ref]$pattern)) {
        $pattern.Toggle()
    } else { throw "No Invoke or Toggle available for $Label" }
    Write-Output "Invoked $Label"
}
function Wait-DeskLaunch([string]$Title) {
    $window = $null
    $seen = [IntPtr]::Zero
    $lastRead = ''
    $stable = ''
    $checks = 0
    # IntPtr.Zero is an object in PowerShell. A handle can also exist
    # before the WebView exposes the toolbar. Check both on every launch.
    while ($sw.Elapsed.TotalSeconds -lt 90) {
        Start-Sleep -Milliseconds 160
        $proc.Refresh()
        if ($proc.HasExited) {throw "Unexpected exit of $($proc.Id)"}
        $handle = $proc.MainWindowHandle
        if ($seen -ne $handle) {
            $seen = $handle
            Write-Information -InformationAction Continue "Launch $attempt, process $($proc.Id), window $seen at $($sw.ElapsedMilliseconds) ms"
        }
        if ($handle -eq [IntPtr]::Zero -or $proc.MainWindowTitle -notmatch '^Selecta [0-9.]+$') {continue}
        try {
            $window = [System.Windows.Automation.AutomationElement]::FromHandle($handle)
            # WebView can expose the toolbar before the collection and
            # buttons on the first frame have settled. Do not send the
            # first action until two successive reads agree. Never retry
            # a button press, including a missed navigation or Play.
            $id = ''
            if ($window.Current.ProcessId -eq $proc.Id) {
                $toolbar = Get-DeskElement 'Recordings' -Button
                $listView = Get-DeskElement 'Track list'
                $track = Get-DeskElement "Track actions for $Title" -Button
                if ($toolbar -and $listView -and $track -and $toolbar.Current.IsEnabled -and !$toolbar.Current.IsOffscreen) {
                    $id = "$handle|" + ($toolbar.GetRuntimeId() -join '.') + '|' + ($listView.GetRuntimeId() -join '.') + '|' + ($track.GetRuntimeId() -join '.')
                    $checks++
                    if ($id -eq $stable) {
                        Write-Information -InformationAction Continue "Toolbar and library rows stable on read $checks at $($sw.ElapsedMilliseconds) ms"
                        break
                    }
                }
            }
            $stable = $id
        } catch {
            $stable = ''
            $lastRead = $_.Exception.Message
        }
        $window = $null
    }
    if (!$window -or $window.Current.ProcessId -ne $proc.Id) {throw "No owned Selecta toolbar for process $($proc.Id). $lastRead"}
    $window
}
function Close-DeskTestWindow {
    $closing = [Diagnostics.Stopwatch]::StartNew()
    while (!$proc.HasExited -and $closing.Elapsed.TotalSeconds -lt 90) {
        $proc.Refresh()
        if ($proc.MainWindowHandle -ne [IntPtr]::Zero -and $proc.MainWindowTitle -match '^Selecta [0-9.]+$') {
            [void]$proc.CloseMainWindow()
        }
        if ($proc.WaitForExit(1000)) {break}
    }
    if (!$proc.HasExited) { throw "Test window did not close. Test PID $($proc.Id)" }
}
