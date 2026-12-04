// A remembered folder that was deleted or trashed must not break every upload.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, _ line: Int = #line) { if !ok { print("FAIL line \(line): \(what)"); failures += 1 } }

check(LastDestination.keepsFolder(lookupStatus: 200, isDeleted: false), "folder still there: keep it")
check(!LastDestination.keepsFolder(lookupStatus: 200, isDeleted: true), "folder in the trash: back to the root")
check(!LastDestination.keepsFolder(lookupStatus: 404, isDeleted: false), "folder gone: back to the root")
check(!LastDestination.keepsFolder(lookupStatus: 403, isDeleted: false), "no longer allowed in it: back to the root")
check(LastDestination.keepsFolder(lookupStatus: nil, isDeleted: false), "could not ask (offline): keep it, the upload will say why")
check(LastDestination.keepsFolder(lookupStatus: 503, isDeleted: false), "server trouble: keep it")

if failures > 0 { exit(1) }
print("PASS: last destination")
