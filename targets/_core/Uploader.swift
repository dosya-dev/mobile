import Foundation

/// Uploads a file from disk with the dosya.dev upload protocol: POST
/// /api/upload/init, then one PUT (up to 50 MB) or 10 MB parts plus complete.
/// Parts are read one at a time to stay inside an extension's memory limit.
enum Uploader {
  /// Every candidate name from `candidateNames` was taken.
  struct NameCollision: Error {}

  /// `name`, then "name 2.ext" ... "name 20.ext".
  static func candidateNames(_ name: String) -> [String] {
    let ns = name as NSString
    let ext = ns.pathExtension
    let stem = ext.isEmpty ? name : ns.deletingPathExtension
    return [name] + (2...20).map { ext.isEmpty ? "\(stem) \($0)" : "\(stem) \($0).\(ext)" }
  }

  /// Uploads a brand-new file. `expected_version: 0` makes the server refuse
  /// with version_conflict when the name is already taken, instead of silently
  /// turning this upload into a new version of the file that owns the name; the
  /// next candidate name is tried then.
  static func uploadNew(_ source: URL, name: String, mime: String, workspaceId: String, folderId: String?,
                        progress: ((Double) -> Void)? = nil) async throws -> FileDTO {
    for candidate in candidateNames(name) {
      do {
        return try await upload(source, name: candidate, mime: mime, workspaceId: workspaceId, folderId: folderId,
                                extra: ["expected_version": 0], progress: progress)
      } catch let error as APIError where error.isNameCollision {
        continue
      }
    }
    throw NameCollision()
  }

  /// `progress` receives 0...1 (0.95 once every part is sent, 1 when complete).
  static func upload(_ source: URL, name: String, mime: String, workspaceId: String, folderId: String?,
                     extra: [String: Any] = [:], progress: ((Double) -> Void)? = nil) async throws -> FileDTO {
    let api = APIClient.shared
    let size = (try FileManager.default.attributesOfItem(atPath: source.path)[.size] as? NSNumber)?.int64Value ?? 0
    var body: [String: Any] = [
      "workspace_id": workspaceId,
      "file_name": name,
      "file_size": size,
      "mime_type": mime,
      "folder_id": folderId.map { $0 as Any } ?? NSNull(),
    ]
    body.merge(extra) { _, new in new }
    let initData = try await api.send("POST", "/api/upload/init", json: body)
    let session = try JSONDecoder().decode(UploadInitResponse.self, from: initData)

    let resultData: Data
    if let parts = session.resumable {
      let handle = try FileHandle(forReadingFrom: source)
      defer { try? handle.close() }
      let total = max(parts.total_parts, 1)
      for part in 1...total {
        try Task.checkCancellation()
        try handle.seek(toOffset: UInt64(part - 1) * UInt64(parts.part_size))
        let chunk = try handle.read(upToCount: parts.part_size) ?? Data()
        // A dropped connection costs one part, not the whole upload.
        _ = try await Retry.run {
          try await api.send("PUT", "\(parts.part_upload_url)/\(part)", body: chunk,
                             contentType: "application/octet-stream")
        }
        progress?(0.95 * Double(part) / Double(total))
      }
      resultData = try await Retry.run { try await api.send("POST", parts.complete_url, json: [:]) }
    } else {
      resultData = try await api.send("PUT", session.upload_url, upload: source, contentType: mime,
                                      progress: progress.map { report in { report(0.95 * $0) } })
    }
    progress?(1)

    let uploaded = try JSONDecoder().decode(UploadedFileResponse.self, from: resultData).file
    let now = Date().timeIntervalSince1970
    return FileDTO(id: uploaded.id, name: uploaded.name, size_bytes: uploaded.size_bytes ?? size,
                   mime_type: uploaded.mime_type ?? mime, extension: nil, folder_id: folderId,
                   workspace_id: workspaceId, lock_mode: "none", current_version: uploaded.version ?? 1,
                   created_at: uploaded.created_at ?? now, updated_at: uploaded.created_at ?? now, source_modified_at: nil,
                   deleted_at: nil)
  }
}
