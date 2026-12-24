// Test-only observation. Read the installed app's real window, never press buttons.
import AppKit
import CoreGraphics
import Foundation
let target = URL(fileURLWithPath: CommandLine.arguments[1]).standardizedFileURL
let title = CommandLine.arguments[2]
for _ in 0..<90 {
    if let app = NSWorkspace.shared.runningApplications.first(where: {$0.bundleURL?.standardizedFileURL == target}),
       let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements], kCGNullWindowID) as? [[String:Any]] {
        for w in info where (w[kCGWindowOwnerPID as String] as? Int32) == app.processIdentifier &&
            (w[kCGWindowLayer as String] as? Int) == 0 {
            guard let id=w[kCGWindowNumber as String] as? NSNumber,
                  let rect=w[kCGWindowBounds as String] as? [String:Any],
                  let width=rect["Width"] as? NSNumber, let height=rect["Height"] as? NSNumber,
                  width.doubleValue >= 440, height.doubleValue >= 550 else {continue}
            // Window title can be redacted on a hosted VM without screen-recording
            // consent. Do not silently label a redacted or erroneous window as passed.
            if (w[kCGWindowName as String] as? String)==title {
                print("\(app.processIdentifier) \(id)");exit(0)
            }
        }
    }
    Thread.sleep(forTimeInterval:0.5)
}
fputs("No matching visible installed application window and title.\n",stderr);exit(1)
