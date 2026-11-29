import AppKit
import WidgetKit

private func dialog(_ title: String, _ message: String, _ buttons: [String]) -> Int {
  let alert = NSAlert()
  alert.messageText = title
  alert.informativeText = message
  for button in buttons { alert.addButton(withTitle: button) }
  NSApp.activate(ignoringOtherApps: true)
  return alert.runModal().rawValue - NSApplication.ModalResponse.alertFirstButtonReturn.rawValue
}

final class HostDelegate: NSObject, NSApplicationDelegate {
  func applicationDidFinishLaunching(_ notification: Notification) {
    if CourseHost.isPackaged {
      do {
        try CourseHost.enableBackgroundRefresh()
      } catch {
        _ = dialog("Background refresh unavailable", error.localizedDescription, ["OK"])
      }
      let answer = dialog(
        "Reichman Courses",
        "Connect your own Reichman account. Piazza is optional. To place the widget, open Edit Widgets on the desktop and search for Reichman Courses.",
        ["Connect accounts…", "Refresh now", "Close"])
      if answer == 2 {
        NSApp.terminate(nil)
        return
      }
      if answer == 0 {
        do {
          try CourseHost.connect()
        } catch {
          _ = dialog("Could not open the sign-in page", error.localizedDescription, ["OK"])
          NSApp.terminate(nil)
          return
        }
      }
    }
    DispatchQueue.global(qos: .utility).async {
      let success = CourseHost.refresh()
      DispatchQueue.main.async {
        if CourseHost.isPackaged && !success {
          _ = dialog(
            "Refresh did not finish",
            "Check your connection, then open Reichman Courses to try again.", ["OK"])
        }
        NSApp.terminate(nil)
      }
    }
  }
  func application(_ application: NSApplication, open urls: [URL]) {
    for url in urls where url.scheme == "https" && url.host == "moodle.runi.ac.il" {
      NSWorkspace.shared.open(url)
    }
  }
}

@main
struct CourseHost {
  static let helper = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/widget-feed")
  static var isPackaged: Bool { FileManager.default.isExecutableFile(atPath: helper.path) }

  static func worker(_ args: [String] = []) -> Process {
    let proc = Process()
    if isPackaged {
      proc.executableURL = helper
      proc.arguments = args
    } else {
      proc.executableURL = URL(fileURLWithPath: "/usr/bin/python3")
      proc.arguments =
        [Bundle.main.bundleURL.appendingPathComponent("Contents/Resources/refresh.py").path] + args
    }
    proc.standardError = FileHandle.nullDevice
    return proc
  }

  static func connect() throws {
    let proc = worker(["--connect"])
    let output = Pipe()
    let input = Pipe()
    proc.standardOutput = output
    proc.standardInput = input
    try proc.run()
    defer {
      input.fileHandleForWriting.closeFile()
      proc.waitUntilExit()
    }
    // The worker writes one loopback URL and waits for EOF while the browser is open.
    var line = Data()
    while line.count < 256 {
      let byte = output.fileHandleForReading.readData(ofLength: 1)
      if byte.isEmpty || byte.first == 10 { break }
      line.append(byte)
    }
    guard let url = URL(string: String(decoding: line, as: UTF8.self)),
      url.scheme == "http", url.host == "127.0.0.1", url.port != nil,
      NSWorkspace.shared.open(url)
    else { throw URLError(.cannotConnectToHost) }
    _ = dialog(
      "Finish connecting in your browser",
      "After signing in and choosing whether to add Piazza, return here to refresh your widget.",
      ["Done"])
  }

  static func enableBackgroundRefresh() throws {
    let label = "local.reichman.widget-refresh"
    let agentFolder = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent(
      "Library/LaunchAgents")
    let plist = agentFolder.appendingPathComponent(label + ".plist")
    guard let exec = Bundle.main.executableURL else { throw CocoaError(.fileNoSuchFile) }
    let job: [String: Any] = [
      "Label": label, "ProgramArguments": [exec.path, "--if-added"],
      "StartInterval": 1800, "LimitLoadToSessionType": "Aqua",
    ]
    let data = try PropertyListSerialization.data(fromPropertyList: job, format: .xml, options: 0)
    let domain = "gui/" + String(getuid())
    func launchctl(_ args: [String]) throws -> Bool {
      let proc = Process()
      proc.executableURL = URL(fileURLWithPath: "/bin/launchctl")
      proc.arguments = args
      proc.standardOutput = FileHandle.nullDevice
      proc.standardError = FileHandle.nullDevice
      try proc.run()
      proc.waitUntilExit()
      return proc.terminationStatus == 0
    }
    try FileManager.default.createDirectory(at: agentFolder, withIntermediateDirectories: true)
    let changed = (try? Data(contentsOf: plist)) != data
    if changed { try data.write(to: plist, options: .atomic) }
    let id = domain + "/" + label
    if try launchctl(["print", id]) {
      if !changed { return }
      guard try launchctl(["bootout", id]) else { throw CocoaError(.executableLoad) }
    }
    guard try launchctl(["bootstrap", domain, plist.path]) else {
      throw CocoaError(.executableLoad)
    }
  }

  static func refresh() -> Bool {
    let proc = worker()
    let pipe = Pipe()
    proc.standardOutput = pipe
    do {
      try proc.run()
      let data = pipe.fileHandleForReading.readDataToEndOfFile()
      proc.waitUntilExit()
      guard proc.terminationStatus == 0 else { return false }
      let snap = try JSONDecoder().decode(Summary.self, from: data)
      let folder = Summary.file.deletingLastPathComponent()
      try FileManager.default.createDirectory(
        at: folder, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
      try JSONEncoder().encode(snap).write(to: Summary.file, options: .atomic)
      WidgetCenter.shared.reloadTimelines(ofKind: widgetKind)
      return true
    } catch { return false }
  }
  static func main() {
    if CommandLine.arguments.contains("--refresh") { exit(refresh() ? 0 : 1) }
    if !CommandLine.arguments.contains("--if-added") {
      let application = NSApplication.shared
      let delegate = HostDelegate()
      application.delegate = delegate
      application.setActivationPolicy(.accessory)
      withExtendedLifetime(delegate) { application.run() }
      return
    }
    WidgetCenter.shared.getCurrentConfigurations { result in
      switch result {
      case .success(let widgets):
        if widgets.contains(where: { $0.kind == widgetKind }) {
          DispatchQueue.global().async { exit(refresh() ? 0 : 1) }
        } else {
          exit(0)
        }
      case .failure: exit(1)
      }
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + 200) { exit(1) }
    dispatchMain()
  }
}
