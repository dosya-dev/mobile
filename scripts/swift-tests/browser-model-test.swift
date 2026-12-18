// BrowserModel against a fake data source: stale loads, paging, recent cache.
import Foundation

var failures = 0
func check(_ ok: Bool, _ what: String, _ line: Int = #line) { if !ok { print("FAIL line \(line): \(what)"); failures += 1 } }
func file(_ id: String) -> FileDTO {
  FileDTO(id: id, name: id, size_bytes: 1, mime_type: nil, extension: nil, folder_id: nil, workspace_id: nil, lock_mode: nil,
          current_version: 1, created_at: nil, updated_at: nil, source_modified_at: nil, deleted_at: nil)
}
let wsA = WorkspaceDTO(id: "A", name: "A", slug: nil, e2ee_mode: 0, created_at: nil)
let wsB = WorkspaceDTO(id: "B", name: "B", slug: nil, e2ee_mode: 0, created_at: nil)

/// A delay that ignores cancellation, like a server answer already in flight.
func inFlight() async {
  await withCheckedContinuation { (c: CheckedContinuation<Void, Never>) in
    DispatchQueue.global().asyncAfter(deadline: .now() + 0.3) { c.resume() }
  }
}

final class Fake: BrowserFetching, @unchecked Sendable {
  var pages: [String: [[FileDTO]]] = [:]   // workspace -> pages
  var slow: Set<String> = []
  func workspaces() async throws -> [WorkspaceDTO] { [wsA, wsB] }
  func listing(workspaceId: String, folderId: String?, query: String?, page: Int) async throws -> ListingResponse {
    if slow.contains(workspaceId) { await inFlight() }
    let all = pages[workspaceId] ?? [[]]
    return ListingResponse(folders: [], files: all[page - 1], pagination: Pagination(page: page, total_pages: all.count))
  }
  func recent(workspaceId: String) async throws -> [FileDTO] {
    if slow.contains(workspaceId) { await inFlight() }
    return [file("recent-\(workspaceId)")]
  }
}

@MainActor func settle() async { for _ in 0..<40 { try? await Task.sleep(nanoseconds: 25_000_000) } }

@MainActor func run() async {
  // A slow load of A must not land after B was chosen.
  let fake = Fake()
  fake.pages = ["A": [[file("a1")]], "B": [[file("b1")]]]
  fake.slow = ["A"]
  let model = BrowserModel(fetcher: fake)
  model.start(workspaceId: "A")
  try? await Task.sleep(nanoseconds: 50_000_000)
  model.select(wsB)
  await settle()
  check(model.workspace?.id == "B", "B selected")
  check(model.files.map(\.id) == ["b1"], "files are B's, got \(model.files.map(\.id))")
  check(model.recent.map(\.id) == ["recent-B"], "recent is B's, got \(model.recent.map(\.id))")

  // Paging: more than one page loads on demand.
  let paged = Fake()
  paged.pages = ["A": [[file("p1")], [file("p2")]]]
  let m2 = BrowserModel(fetcher: paged)
  m2.start(workspaceId: "A")
  await settle()
  check(m2.files.map(\.id) == ["p1"] && m2.hasMore, "first page only, more to come")
  m2.loadMore()
  await settle()
  check(m2.files.map(\.id) == ["p1", "p2"] && !m2.hasMore, "second page appended, got \(m2.files.map(\.id))")

  // App lock closed (bounty 2026-12-11): nothing is fetched, nothing stays listed.
  final class Counting: BrowserFetching, @unchecked Sendable {
    var calls = 0
    func workspaces() async throws -> [WorkspaceDTO] { calls += 1; return [wsA] }
    func listing(workspaceId: String, folderId: String?, query: String?, page: Int) async throws -> ListingResponse {
      calls += 1
      return ListingResponse(folders: [], files: [[file("l1")], [file("l2")]][page - 1], pagination: Pagination(page: page, total_pages: 2))
    }
    func recent(workspaceId: String) async throws -> [FileDTO] { calls += 1; return [file("recent")] }
  }
  let counting = Counting()
  var appLocked = true
  let m3 = BrowserModel(fetcher: counting, isAppLocked: { appLocked })
  m3.start(workspaceId: "A")
  await settle()
  check(m3.state == .locked, "locked at start, got \(m3.state)")
  check(counting.calls == 0, "nothing fetched while locked, got \(counting.calls) calls")
  check(m3.workspaces.isEmpty && m3.files.isEmpty, "nothing listed while locked")

  // Unlocked in the app, then "Try again": starts over from the request it was given.
  appLocked = false
  m3.reload()
  await settle()
  check(m3.state == .ready && m3.workspace?.id == "A", "loads after the unlock, got \(m3.state)")
  check(m3.files.map(\.id) == ["l1"] && m3.recent.map(\.id) == ["recent"], "first page listed")

  // Locks again with a list on screen: the next page is refused and the list goes.
  appLocked = true
  let before = counting.calls
  m3.loadMore()
  await settle()
  check(m3.state == .locked, "next page locks, got \(m3.state)")
  check(counting.calls == before, "no request for the next page")
  check(m3.files.isEmpty && m3.recent.isEmpty && m3.folders.isEmpty, "the listing is dropped")
  appLocked = false
  m3.reload()
  await settle()
  check(m3.state == .ready && m3.files.map(\.id) == ["l1"], "back after the unlock")
  appLocked = true
  m3.select(wsA)
  await settle()
  check(m3.state == .locked && m3.files.isEmpty, "navigation locks too")
}

// Recent files cache: fresh for 5 minutes, per account.
func cacheTests() {
  let defaults = UserDefaults(suiteName: "test-\(UUID().uuidString)")!
  var now = Date(timeIntervalSince1970: 1_000_000)
  let cache = RecentCache(defaults: defaults, now: { now })
  check(cache.get(userId: "u1", workspaceId: "A") == nil, "empty at first")
  cache.put([file("r1")], userId: "u1", workspaceId: "A")
  check(cache.get(userId: "u1", workspaceId: "A")?.map(\.id) == ["r1"], "hit while fresh")
  check(cache.get(userId: "u2", workspaceId: "A") == nil, "another account never sees it")
  now = now.addingTimeInterval(RecentCache.ttl + 1)
  check(cache.get(userId: "u1", workspaceId: "A") == nil, "expired after the TTL")
}

cacheTests()
await run()
if failures > 0 { exit(1) }
print("PASS: browser model")
