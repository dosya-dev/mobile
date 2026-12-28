const fs = require("fs");
const path = require("path");
const { withFinalizedMod } = require("expo/config-plugins");
const { XcodeProject } = require("@bacons/xcode");
const xcodeJson = require("@bacons/xcode/json");

// targets/photos-upload is the extension the photo library uploads through on
// iOS 26.1 and later. @bacons/apple-targets has no type for it, and lets none
// be named: its "app-intent" is the only type with the ExtensionKit product
// type (embedded in Extensions/, not PlugIns/), and it reads our own
// Info.plist. Three things that type fixes are wrong for us:
//   - the deployment target is 17.0, and our code needs 26.1;
//   - the product is named .app, where Xcode makes an .appex;
//   - it links AppIntents.
//
// Edited in the finalized step for the reason withMessagesExtensionType gives.

const TARGET_NAME = "PhotosUpload";
const DEPLOYMENT_TARGET = "26.1";
const PRODUCT_TYPE = "com.apple.product-type.extensionkit-extension";

/** The app's own numbers: iOS and App Store Connect want an extension to carry
 * the ones of the app it is in, and apple-targets writes 1.0 (1). The build
 * number comes from EAS there, and is in the config on a local build only. */
function appVersion(config, env = process.env) {
  return { version: config.version, buildNumber: env.EAS_BUILD_IOS_BUILD_NUMBER || config.ios?.buildNumber };
}

function configurePhotosUploadTarget(project, { version, buildNumber } = {}, targetName = TARGET_NAME) {
  const targets = project.rootObject.props.targets.filter((t) => t.props.name === targetName);
  if (targets.length === 0) throw new Error(`withPhotosUploadTarget: no ${targetName} target in the Xcode project`);
  // apple-targets does not recognise its own ExtensionKit targets, so a second
  // prebuild over the same ios folder adds the target again.
  if (targets.length > 1) throw new Error(`withPhotosUploadTarget: ${targets.length} ${targetName} targets, run prebuild with --clean`);
  const [target] = targets;
  if (target.props.productType !== PRODUCT_TYPE) {
    throw new Error(`withPhotosUploadTarget: ${targetName} is a ${target.props.productType}, expected ${PRODUCT_TYPE}`);
  }

  target.setBuildSetting("IPHONEOS_DEPLOYMENT_TARGET", DEPLOYMENT_TARGET);
  target.setBuildSetting("APPLICATION_EXTENSION_API_ONLY", "YES");
  if (version) target.setBuildSetting("MARKETING_VERSION", version);
  if (buildNumber) target.setBuildSetting("CURRENT_PROJECT_VERSION", buildNumber);
  target.props.productReference.props.path = `${targetName}.appex`;

  for (const file of [...target.getFrameworksBuildPhase().props.files]) {
    if (file.props.fileRef?.props.name === "AppIntents.framework") file.removeFromProject();
  }
  return project;
}

const withPhotosUploadTarget = (config) =>
  withFinalizedMod(config, [
    "ios",
    (cfg) => {
      const root = cfg.modRequest.platformProjectRoot;
      const xcodeproj = fs.readdirSync(root).find((f) => f.endsWith(".xcodeproj") && f !== "Pods.xcodeproj");
      const file = path.join(root, xcodeproj, "project.pbxproj");
      const project = configurePhotosUploadTarget(XcodeProject.open(file), appVersion(cfg));
      fs.writeFileSync(file, xcodeJson.build(project.toJSON()));
      return cfg;
    },
  ]);

module.exports = withPhotosUploadTarget;
module.exports.configurePhotosUploadTarget = configurePhotosUploadTarget;
module.exports.appVersion = appVersion;
module.exports.DEPLOYMENT_TARGET = DEPLOYMENT_TARGET;
module.exports.PRODUCT_TYPE = PRODUCT_TYPE;
