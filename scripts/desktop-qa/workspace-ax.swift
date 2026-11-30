// Out-of-process observation only. Do not request TCC, send keys or inspect credentials.
import ApplicationServices
import Foundation

let pid = pid_t(CommandLine.arguments[1])!
let expected = "Complete task: " + CommandLine.arguments[2]
guard AXIsProcessTrusted() else {
    fputs("Accessibility permission not granted; no prompt requested\n", stderr)
    exit(3)
}
func attribute(_ item: AXUIElement, _ key: CFString) -> CFTypeRef? {
    var value: CFTypeRef?
    guard AXUIElementCopyAttributeValue(item, key, &value) == .success else { return nil }
    return value
}
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 1)
let deadline = Date(timeIntervalSinceNow: 12)
while Date() < deadline {
    let windows = attribute(app, kAXWindowsAttribute as CFString) as? [AXUIElement] ?? []
    for window in windows {
        guard attribute(window, kAXTitleAttribute as CFString) as? String == "Junban",
              attribute(window, kAXMinimizedAttribute as CFString) as? Bool == false else { continue }
        var stack = [window]
        var count = 0
        while let item = stack.popLast(), count < 12000, Date() < deadline {
            count += 1
            if [kAXTitleAttribute, kAXDescriptionAttribute].contains(where: { attribute(item, $0 as CFString) as? String == expected }) {
                print("observed workspace task control")
                exit(0)
            }
            if let children = attribute(item, kAXChildrenAttribute as CFString) as? [AXUIElement] { stack += children }
        }
    }
    Thread.sleep(forTimeInterval: 0.2)
}
fputs("task control absent from non-minimized Junban AX window\n", stderr)
exit(4)
