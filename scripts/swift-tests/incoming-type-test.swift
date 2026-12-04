// Which representation the Share Extension uploads for an attachment.
import Foundation
import UniformTypeIdentifiers

var failures = 0
func expect(_ ids: [String], _ want: String?, _ line: Int = #line) {
  let got = IncomingType.preferred(from: ids)?.identifier
  if got != want { print("FAIL line \(line): \(ids) -> \(got ?? "nil"), want \(want ?? "nil")"); failures += 1 }
}

expect(["public.url", "public.jpeg"], "public.jpeg")          // a link next to a photo
expect(["public.plain-text"], nil)                             // a caption alone: nothing to save
expect(["public.plain-text", "public.heic"], "public.heic")    // caption + photo: the photo
expect(["public.file-url", "com.adobe.pdf"], "com.adobe.pdf")  // a document from Files
expect(["com.apple.quicktime-movie"], "com.apple.quicktime-movie")
expect(["public.heic", "public.jpeg"], "public.heic")          // first image wins
expect(["com.apple.rtfd"], nil)                                 // a package/folder: not uploadable as one file
expect(["public.folder"], nil)
expect(["public.file-url", "public.comma-separated-values-text"], "public.comma-separated-values-text") // a CSV from Files is a document
expect(["public.file-url", "public.plain-text"], "public.plain-text") // so is a .txt file

// Loading into memory is only for in-memory images (an edited screenshot);
// a video or document without a file copy is skipped, never read whole.
for (id, ok) in [("public.png", true), ("public.heic", true), ("com.apple.quicktime-movie", false), ("com.adobe.pdf", false)] {
  if IncomingType.allowsDataFallback(UTType(id)!) != ok { print("FAIL: data fallback for \(id) should be \(ok)"); failures += 1 }
}

if failures > 0 { exit(1) }
print("PASS: incoming type selection")
