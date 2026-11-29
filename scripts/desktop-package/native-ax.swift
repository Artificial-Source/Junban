import ApplicationServices
import Foundation

// AXPress exercises the app's published control. It does not inject keystrokes.
guard AXIsProcessTrusted() else {
    FileHandle.standardError.write(Data("macOS runner did not grant Accessibility (TCC) to the native test driver\n".utf8))
    exit(77)
}
let args = CommandLine.arguments
let pid = pid_t(args[1])!
let wanted = args[2]
let press = args[3] == "press"
let prefix = args[4] == "prefix"
let app = AXUIElementCreateApplication(pid)

func attribute(_ el: AXUIElement, _ name: String) -> CFTypeRef? {
    var result: CFTypeRef?
    guard AXUIElementCopyAttributeValue(el, name as CFString, &result) == .success else { return nil }
    return result
}

var nodes = attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []
var seen = Set<AXUIElement>()
var index = 0
while index < nodes.count && index < 20_000 {
    let node = nodes[index]
    index += 1
    if !seen.insert(node).inserted { continue }
    if attribute(node, kAXMinimizedAttribute) as? Bool == true { continue }
    let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute].compactMap { attribute(node, $0) as? String }
    if names.contains(where: { prefix ? $0.hasPrefix(wanted) : $0 == wanted }) {
        if !press { exit(0) }
        if attribute(node, kAXEnabledAttribute) as? Bool != false,
           AXUIElementPerformAction(node, kAXPressAction as CFString) == .success { exit(0) }
    }
    nodes.append(contentsOf: attribute(node, kAXChildrenAttribute) as? [AXUIElement] ?? [])
}
exit(3)
