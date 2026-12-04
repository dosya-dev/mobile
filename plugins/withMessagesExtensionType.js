const fs = require("fs");
const path = require("path");
const { withFinalizedMod } = require("expo/config-plugins");

// @bacons/apple-targets creates its "imessage" target (targets/imessage) as a
// plain com.apple.product-type.app-extension. Xcode only compiles an iMessage
// App Icon set into the 27x20 ... 74x55 icon files and CFBundleIcons when the
// target is a Messages extension, so App Store Connect rejected build 68
// (ITMS-90649, every iMessage icon size "missing"). This sets the product type
// Xcode's own iMessage Extension template uses.
//
// apple-targets writes the project in its own mod, which must be the last one
// added to that mod, so this edits the written project.pbxproj in the
// finalized step, which Expo runs after every other mod.

const MESSAGES_PRODUCT_TYPE = "com.apple.product-type.app-extension.messages";
const TARGET_NAME = "MessagesExtension";

function setMessagesProductType(pbxproj, targetName = TARGET_NAME) {
  // A PBXNativeTarget block: "<id> /* Name */ = { isa = PBXNativeTarget; ... };"
  const block = new RegExp(
    `(\\/\\* ${targetName} \\*\\/ = \\{\\s*isa = PBXNativeTarget;[\\s\\S]*?productType = )"[^"]+"(;[\\s\\S]*?\\n\\t\\t\\};)`,
  );
  if (!block.test(pbxproj)) {
    throw new Error(`withMessagesExtensionType: no ${targetName} native target in project.pbxproj`);
  }
  return pbxproj.replace(block, `$1"${MESSAGES_PRODUCT_TYPE}"$2`);
}

const withMessagesExtensionType = (config) =>
  withFinalizedMod(config, [
    "ios",
    (cfg) => {
      const root = cfg.modRequest.platformProjectRoot;
      const xcodeproj = fs.readdirSync(root).find((f) => f.endsWith(".xcodeproj") && f !== "Pods.xcodeproj");
      const file = path.join(root, xcodeproj, "project.pbxproj");
      fs.writeFileSync(file, setMessagesProductType(fs.readFileSync(file, "utf8")));
      return cfg;
    },
  ]);

module.exports = withMessagesExtensionType;
module.exports.setMessagesProductType = setMessagesProductType;
module.exports.MESSAGES_PRODUCT_TYPE = MESSAGES_PRODUCT_TYPE;
