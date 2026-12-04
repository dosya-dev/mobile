// Two processes take RefreshLock around a slow critical section; their
// start/end lines in the shared log must never interleave. Run via run.sh.
import Foundation

let args = CommandLine.arguments
let lockPath = ProcessInfo.processInfo.environment["DOSYA_LOCK_PATH"]!
let logPath = ProcessInfo.processInfo.environment["DOSYA_LOG_PATH"]!

func append(_ line: String) {
  let handle = FileHandle(forWritingAtPath: logPath)!
  handle.seekToEndOfFile()
  handle.write((line + "\n").data(using: .utf8)!)
  try? handle.close()
}

if args.count > 1 && args[1] == "child" {
  let pid = ProcessInfo.processInfo.processIdentifier
  try await RefreshLock.withLock(at: lockPath) {
    append("start \(pid)")
    try await Task.sleep(nanoseconds: 300_000_000)
    append("end \(pid)")
  }
  exit(0)
}

FileManager.default.createFile(atPath: logPath, contents: Data())
let children = (0..<2).map { _ -> Process in
  let p = Process()
  p.executableURL = URL(fileURLWithPath: args[0])
  p.arguments = ["child"]
  try! p.run()
  return p
}
children.forEach { $0.waitUntilExit() }
let lines = try String(contentsOfFile: logPath, encoding: .utf8).split(separator: "\n").map(String.init)
guard lines.count == 4 else { print("FAIL: expected 4 lines, got \(lines)"); exit(1) }
for i in stride(from: 0, to: 4, by: 2) {
  let a = lines[i].split(separator: " "), b = lines[i + 1].split(separator: " ")
  guard a[0] == "start", b[0] == "end", a[1] == b[1] else { print("FAIL: interleaved \(lines)"); exit(1) }
}
print("PASS: refresh lock serializes processes")
