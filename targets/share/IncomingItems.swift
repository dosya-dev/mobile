import Foundation
import UIKit
import UniformTypeIdentifiers

struct IncomingFile: Identifiable, Equatable {
  let id = UUID()
  let url: URL
  let name: String
  let size: Int64
  let mime: String
  var isImage: Bool { mime.hasPrefix("image/") }
}

/// Turns what the share sheet hands over into files on disk. Each attachment is
/// copied out of its provider as a FILE (never loaded into memory: a 2 GB video
/// would kill the extension); only providers with no file representation, such
/// as an edited screenshot held as an image, are written out from data.
enum IncomingItems {
  struct Loaded {
    var files: [IncomingFile] = []
    /// Attachments with uploadable content that could not be copied out (an
    /// iCloud video while offline, a full disk), by suggested name. Shown, so
    /// the sheet never claims success for something it silently dropped.
    var unreadable: [String] = []
  }

  static func load(from items: [NSExtensionItem]) async -> Loaded {
    let providers = items.flatMap { $0.attachments ?? [] }
    var loaded = Loaded()
    for (index, provider) in providers.enumerated() {
      // A caption or link riding along with photos has nothing to upload.
      guard let type = IncomingType.preferred(from: provider.registeredTypeIdentifiers) else { continue }
      do {
        loaded.files.append(try await load(provider, type: type, index: index))
      } catch {
        loaded.unreadable.append(name(suggested: provider.suggestedName, fallback: nil, type: type, index: index))
      }
    }
    return loaded
  }

  private static func load(_ provider: NSItemProvider, type: UTType, index: Int) async throws -> IncomingFile {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("share-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)

    let destination: URL = try await withCheckedThrowingContinuation { continuation in
      _ = provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
        // `url` is deleted when this handler returns: copy it now.
        if let url {
          let name = name(suggested: provider.suggestedName, fallback: url.lastPathComponent, type: type, index: index)
          let target = dir.appendingPathComponent(name)
          do {
            try FileManager.default.copyItem(at: url, to: target)
            continuation.resume(returning: target)
          } catch {
            continuation.resume(throwing: error)
          }
          return
        }
        guard IncomingType.allowsDataFallback(type) else {
          continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown))
          return
        }
        _ = provider.loadDataRepresentation(forTypeIdentifier: type.identifier) { data, dataError in
          guard let data else {
            continuation.resume(throwing: dataError ?? error ?? CocoaError(.fileReadUnknown))
            return
          }
          let name = name(suggested: provider.suggestedName, fallback: nil, type: type, index: index)
          let target = dir.appendingPathComponent(name)
          do {
            try data.write(to: target)
            continuation.resume(returning: target)
          } catch {
            continuation.resume(throwing: error)
          }
        }
      }
    }
    let size = (try FileManager.default.attributesOfItem(atPath: destination.path)[.size] as? NSNumber)?.int64Value ?? 0
    let mime = UTType(filenameExtension: destination.pathExtension)?.preferredMIMEType
      ?? type.preferredMIMEType ?? "application/octet-stream"
    return IncomingFile(url: destination, name: destination.lastPathComponent, size: size, mime: mime)
  }

  /// A usable file name with an extension; Photos often suggests "IMG_0042"
  /// without one, and an in-memory image suggests nothing.
  static func name(suggested: String?, fallback: String?, type: UTType, index: Int) -> String {
    let fromFallback = fallback.flatMap { $0.isEmpty ? nil : $0 }
    var base = (suggested?.trimmingCharacters(in: .whitespaces)).flatMap { $0.isEmpty ? nil : $0 }
      ?? fromFallback ?? "Shared \(index + 1)"
    base = base.replacingOccurrences(of: "/", with: "-")
    if (base as NSString).pathExtension.isEmpty {
      let ext = fromFallback.map { ($0 as NSString).pathExtension }.flatMap { $0.isEmpty ? nil : $0 }
        ?? type.preferredFilenameExtension
      if let ext { base += ".\(ext)" }
    }
    return base
  }
}
