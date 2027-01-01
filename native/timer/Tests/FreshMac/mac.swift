// What fresh-mac.mjs asks macOS. Nothing here needs a permission or opens a window.
import AppKit
import Darwin

let arguments = CommandLine.arguments
switch arguments.count > 1 ? arguments[1] : "" {
case "windows":
  // One line for each window on the screen: its number, the program it belongs to and its layer. No titles.
  let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  for window in windows {
    print("\(window["kCGWindowNumber"] ?? 0)\t\(window["kCGWindowOwnerName"] ?? "?")\t\(window["kCGWindowLayer"] ?? 0)")
  }
case "quit":
  // The same request as Quit in the menu; the app ends itself.
  guard let app = NSRunningApplication(processIdentifier: pid_t(arguments[2])!), app.terminate() else { exit(1) }
case "cpu":
  // Processor time in seconds and memory in MiB of one process.
  var usage = rusage_info_v4()
  let result = withUnsafeMutablePointer(to: &usage) {
    $0.withMemoryRebound(to: rusage_info_t?.self, capacity: 1) { proc_pid_rusage(pid_t(arguments[2])!, RUSAGE_INFO_V4, $0) }
  }
  guard result == 0 else { exit(1) }
  var base = mach_timebase_info_data_t()
  mach_timebase_info(&base)
  let seconds = Double(usage.ri_user_time + usage.ri_system_time) * Double(base.numer) / Double(base.denom) / 1e9
  print("\(seconds) \(Double(usage.ri_phys_footprint) / 1_048_576)")
default:
  exit(2)
}
