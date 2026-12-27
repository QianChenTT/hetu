import CoreGraphics
import Foundation
// post <click|key> <x> <y> <epoch ms>: one real click or Space through the window server at that moment
let a = CommandLine.arguments
let point = CGPoint(x: Double(a[2])!, y: Double(a[3])!), at = Double(a[4])!
let now = { Date().timeIntervalSince1970 * 1000 }
if a[1] == "click" { CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left)!.post(tap: .cghidEventTap) }
print("READY"); fflush(stdout)
while now() < at { usleep(500) }
if a[1] == "click" {
  let down = CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point, mouseButton: .left)!
  down.post(tap: .cghidEventTap); print("POSTED \(now())")
  usleep(40000)
  CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point, mouseButton: .left)!.post(tap: .cghidEventTap)
} else {
  CGEvent(keyboardEventSource: nil, virtualKey: 49, keyDown: true)!.post(tap: .cghidEventTap); print("POSTED \(now())")
  usleep(40000)
  CGEvent(keyboardEventSource: nil, virtualKey: 49, keyDown: false)!.post(tap: .cghidEventTap)
}
usleep(100000)
