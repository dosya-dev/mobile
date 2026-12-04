import Foundation
import UniformTypeIdentifiers

/// Picks the representation of a shared attachment that dosya uploads.
///
/// Photos and videos win over anything else the provider offers. Otherwise the
/// first plain-data type is used. Links, text that is not a file and folder-shaped types (packages
/// such as .rtfd) are never chosen: public.url and public.plain-text conform to
/// public.data, so "first data type" alone would upload a caption as a .txt,
/// and a package arrives as a directory the upload cannot send.
enum IncomingType {
  /// Whether an attachment with no file copy may be read into memory instead.
  /// Only images: those are small in-memory objects (an edited screenshot); a
  /// video read whole could exceed the extension's memory limit.
  static func allowsDataFallback(_ type: UTType) -> Bool {
    type.conforms(to: .image)
  }

  static func preferred(from identifiers: [String]) -> UTType? {
    let types = identifiers.compactMap(UTType.init)
    if let media = types.first(where: { $0.conforms(to: .image) || $0.conforms(to: .movie) || $0.conforms(to: .audio) }) {
      return media
    }
    // A text type is a document when the provider is a file (it also offers a
    // file URL: a .txt or .csv from Files), and a caption or snippet otherwise.
    let isFile = identifiers.contains(UTType.fileURL.identifier)
    return types.first { type in
      type.conforms(to: .data)
        && !type.conforms(to: .url)
        && (isFile || !type.conforms(to: .text))
        && !type.conforms(to: .package)
        && !type.conforms(to: .directory)
    }
  }
}
