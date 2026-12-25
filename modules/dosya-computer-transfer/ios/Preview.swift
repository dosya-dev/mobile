import Photos
import UIKit

/// A small square picture of a photo or video, for the walls on both screens.
enum Preview {
  private static let side: CGFloat = 144

  /// Base64 of a JPEG of a few kilobytes. Only from what is on the phone: a
  /// picture on a wall is not worth a download. Not for the main thread.
  static func jpeg(_ asset: PHAsset) -> String? {
    let options = PHImageRequestOptions()
    options.isSynchronous = true
    options.isNetworkAccessAllowed = false
    options.deliveryMode = .highQualityFormat
    options.resizeMode = .fast
    var found: UIImage?
    PHImageManager.default().requestImage(
      for: asset, targetSize: CGSize(width: side, height: side), contentMode: .aspectFill, options: options
    ) { image, _ in found = image }
    guard let image = found, image.size.width > 0, image.size.height > 0 else { return nil }
    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    let scale = max(side / image.size.width, side / image.size.height)
    let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
    return UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).jpegData(withCompressionQuality: 0.6) { _ in
      image.draw(in: CGRect(x: (side - size.width) / 2, y: (side - size.height) / 2, width: size.width, height: size.height))
    }.base64EncodedString()
  }

  static func jpeg(id: String) -> String? {
    PHAsset.fetchAssets(withLocalIdentifiers: [id], options: nil).firstObject.flatMap { jpeg($0) }
  }
}
