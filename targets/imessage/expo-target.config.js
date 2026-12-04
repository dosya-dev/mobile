/** @type {import('@bacons/apple-targets').Config} */
module.exports = {
  // apple-targets' "imessage" type is the Messages extension point
  // (com.apple.message-payload-provider). Its generated Info.plist names a
  // sticker browser; ours (targets/imessage/Info.plist) names our controller.
  type: "imessage",
  name: "MessagesExtension",
  displayName: "dosya",
  // Must match the MessagesExtension entry in app.config.ts appExtensions.
  bundleIdentifier: ".imessage",
  deploymentTarget: "15.1",
  frameworks: ["Messages", "SwiftUI"],
  entitlements: {
    // Shared container AND keychain access group for the linked session.
    "com.apple.security.application-groups": ["group.dev.dosya.app"],
  },
};
