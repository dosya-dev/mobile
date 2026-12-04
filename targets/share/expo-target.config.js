/** @type {import('@bacons/apple-targets').Config} */
module.exports = {
  type: "share",
  name: "ShareExtension",
  displayName: "dosya",
  // Must match the ShareExtension entry in app.config.ts appExtensions.
  bundleIdentifier: ".share",
  deploymentTarget: "15.1",
  frameworks: ["SwiftUI", "UniformTypeIdentifiers"],
  entitlements: {
    // Shared container AND keychain access group for the linked session.
    "com.apple.security.application-groups": ["group.dev.dosya.app"],
  },
};
