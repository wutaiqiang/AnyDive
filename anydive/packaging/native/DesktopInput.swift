import AppKit
import Foundation

// Read-only mouse monitor. No key events, text fields, event suppression or
// input injection. Called on Electron's main thread while Live screen is on.
private var monitor: Any?
private var clicks: [[Double]] = []
private var sequence: Double = 0
private var down: (point: CGPoint, time: TimeInterval)?

@_cdecl("anydive_pointer_start")
public func pointerStart() -> Int32 {
    guard Thread.isMainThread else { return 0 }
    if monitor != nil { return 1 }
    monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp, .leftMouseDragged]) { event in
        guard let cg = event.cgEvent else { return }
        // Exclude this process's generated input, even though it targets
        // another app. Local AnyDive controls are not global monitor events.
        if cg.getIntegerValueField(.eventSourceUnixProcessID) == Int64(ProcessInfo.processInfo.processIdentifier) { return }
        let point = cg.location
        if event.type == .leftMouseDragged { down = nil; return }
        if event.type == .leftMouseDown { down = (point, event.timestamp); return }
        guard let prior = down else { return }
        down = nil
        guard event.timestamp >= prior.time, event.timestamp - prior.time <= 2,
              hypot(point.x - prior.point.x, point.y - prior.point.y) <= 5,
              let front = NSWorkspace.shared.frontmostApplication,
              front.processIdentifier != ProcessInfo.processInfo.processIdentifier else { return }
        sequence += 1
        clicks.append([sequence, event.timestamp * 1000, point.x, point.y,
                       Double(front.processIdentifier), Double(event.clickCount)])
        if clicks.count > 8 { clicks.removeFirst(clicks.count - 8) }
    }
    return monitor == nil ? 0 : 1
}

@_cdecl("anydive_pointer_stop")
public func pointerStop() {
    guard Thread.isMainThread else { return }
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = nil
    down = nil
    clicks.removeAll()
}

@_cdecl("anydive_pointer_read")
public func pointerRead(_ destination: UnsafeMutablePointer<Double>?, _ capacity: Int32) -> Int32 {
    guard Thread.isMainThread, let destination, capacity >= 6, !clicks.isEmpty else { return 0 }
    // Coalesce a burst, don't enqueue obsolete interactions behind the VLM.
    let newest = clicks.removeLast()
    clicks.removeAll()
    for i in 0..<6 { destination[i] = newest[i] }
    return 1
}

@_cdecl("anydive_pointer_time")
public func pointerTime() -> Double { ProcessInfo.processInfo.systemUptime * 1000 }

// Generation only: text remains in the existing Copy-scoped JS reader.
@_cdecl("anydive_clipboard_change_count")
public func clipboardChangeCount() -> Int64 {
    guard Thread.isMainThread else { return -1 }
    return Int64(NSPasteboard.general.changeCount)
}
