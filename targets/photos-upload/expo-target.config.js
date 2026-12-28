/** @type {import('@bacons/apple-targets').Config} */
module.exports = {
  // apple-targets has no type for the photo library's upload extension point.
  // "app-intent" is its only type with the ExtensionKit product type this one
  // needs; our own Info.plist names the real extension point, and
  // plugins/withPhotosUploadTarget.js corrects the settings the type fixes.
  type: "app-intent",
  name: "PhotosUpload",
  displayName: "dosya",
  // Must match the PhotosUpload entry in app.config.ts appExtensions.
  bundleIdentifier: ".photos-upload",
  deploymentTarget: "26.1",
  frameworks: ["ExtensionFoundation", "Photos", "Network", "UniformTypeIdentifiers"],
  entitlements: {
    // The ledger and the upload credentials are in the shared container.
    "com.apple.security.application-groups": ["group.dev.dosya.app"],
  },
};
