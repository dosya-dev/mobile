/* global describe, it, expect, __dirname */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { XcodeProject } = require("@bacons/xcode");
const xcodeJson = require("@bacons/xcode/json");
const { appVersion, configurePhotosUploadTarget, DEPLOYMENT_TARGET, PRODUCT_TYPE } = require("./withPhotosUploadTarget");

/** One native target the way apple-targets writes its "app-intent" type. */
const target = (id, name, productType = PRODUCT_TYPE) => ({
  [`${id}0`]: { isa: "PBXNativeTarget", name, productName: name, productType, productReference: `${id}1`, buildConfigurationList: `${id}2`, buildPhases: [`${id}5`], buildRules: [], dependencies: [] },
  [`${id}1`]: { isa: "PBXFileReference", explicitFileType: "wrapper.extensionkit-extension", includeInIndex: 0, path: `${name}.app`, sourceTree: "BUILT_PRODUCTS_DIR" },
  [`${id}2`]: { isa: "XCConfigurationList", buildConfigurations: [`${id}3`, `${id}4`], defaultConfigurationName: "Release" },
  [`${id}3`]: { isa: "XCBuildConfiguration", name: "Debug", buildSettings: { IPHONEOS_DEPLOYMENT_TARGET: "17.0" } },
  [`${id}4`]: { isa: "XCBuildConfiguration", name: "Release", buildSettings: { IPHONEOS_DEPLOYMENT_TARGET: "17.0" } },
  [`${id}5`]: { isa: "PBXFrameworksBuildPhase", files: [`${id}6`, `${id}7`], buildActionMask: 2147483647, runOnlyForDeploymentPostprocessing: 0 },
  [`${id}6`]: { isa: "PBXBuildFile", fileRef: "FF1" },
  [`${id}7`]: { isa: "PBXBuildFile", fileRef: "FF2" },
});
const framework = (name) => ({ isa: "PBXFileReference", lastKnownFileType: "wrapper.framework", name: `${name}.framework`, path: `System/Library/Frameworks/${name}.framework`, sourceTree: "SDKROOT" });

function open(ids, objects) {
  const json = {
    archiveVersion: 1, classes: {}, objectVersion: 77, rootObject: "AA0",
    objects: {
      AA0: { isa: "PBXProject", attributes: {}, buildConfigurationList: "AA2", mainGroup: "AA1", targets: ids.map((i) => `${i}0`) },
      AA1: { isa: "PBXGroup", children: ["FF1", "FF2"], sourceTree: "<group>" },
      AA2: { isa: "XCConfigurationList", buildConfigurations: [], defaultConfigurationName: "Release" },
      FF1: framework("AppIntents"),
      FF2: framework("Photos"),
      ...objects,
    },
  };
  const dir = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pbx-")), "app.xcodeproj");
  fs.mkdirSync(dir);
  const file = path.join(dir, "project.pbxproj");
  fs.writeFileSync(file, xcodeJson.build(json));
  return XcodeProject.open(file);
}

describe("withPhotosUploadTarget", () => {
  it("corrects the photos extension and leaves the other targets alone", () => {
    const project = open(["B", "C"], { ...target("B", "PhotosUpload"), ...target("C", "Other") });
    const { objects } = configurePhotosUploadTarget(project).toJSON();
    for (const id of ["B3", "B4"]) expect(objects[id].buildSettings.IPHONEOS_DEPLOYMENT_TARGET).toBe(DEPLOYMENT_TARGET);
    expect(objects.B1.path).toBe("PhotosUpload.appex");
    expect(objects.B5.files).toEqual(["B7"]);
    expect(objects.B6).toBeUndefined();
    expect(objects.C3.buildSettings.IPHONEOS_DEPLOYMENT_TARGET).toBe("17.0");
    expect(objects.C5.files).toEqual(["C6", "C7"]);
    expect(objects.FF1).toBeDefined();
  });

  it("carries the app's version and build number", () => {
    const config = { version: "1.3.0", ios: { buildNumber: "7" } };
    expect(appVersion(config, {})).toEqual({ version: "1.3.0", buildNumber: "7" });
    expect(appVersion(config, { EAS_BUILD_IOS_BUILD_NUMBER: "90" }).buildNumber).toBe("90");
    const project = open(["B", "C"], { ...target("B", "PhotosUpload"), ...target("C", "Other") });
    const { objects } = configurePhotosUploadTarget(project, { version: "1.3.0", buildNumber: "90" }).toJSON();
    for (const id of ["B3", "B4"]) expect(objects[id].buildSettings).toMatchObject({ MARKETING_VERSION: "1.3.0", CURRENT_PROJECT_VERSION: "90" });
    expect(objects.C3.buildSettings.MARKETING_VERSION).toBeUndefined();
  });

  it("is built with an Xcode that has the iOS 26.1 SDK", () => {
    // Without a name EAS takes the image of the Expo SDK, whose Xcode is older.
    const { build } = require("../eas.json");
    for (const profile of ["development", "preview", "production"]) {
      const [, major, minor] = /-xcode-(\d+)\.(\d+)$/.exec(build[profile].ios.image);
      expect(Number(major) * 100 + Number(minor)).toBeGreaterThanOrEqual(2601);
    }
  });

  it("fails loudly without the target, with two of them, and on another product type", () => {
    expect(() => configurePhotosUploadTarget(open(["C"], target("C", "Other")))).toThrow(/no PhotosUpload/);
    expect(() => configurePhotosUploadTarget(open(["B", "C"], { ...target("B", "PhotosUpload"), ...target("C", "PhotosUpload") }))).toThrow(/--clean/);
    expect(() => configurePhotosUploadTarget(open(["B"], target("B", "PhotosUpload", "com.apple.product-type.app-extension")))).toThrow(/expected/);
  });

  it("agrees with the target's own files", () => {
    const dir = path.join(__dirname, "../targets/photos-upload");
    const config = require(path.join(dir, "expo-target.config.js"));
    expect(config.deploymentTarget).toBe(DEPLOYMENT_TARGET);
    const plist = fs.readFileSync(path.join(dir, "Info.plist"), "utf8");
    expect(plist).toMatch(/<key>EXExtensionPointIdentifier<\/key>\s*<string>com\.apple\.photos\.background-upload<\/string>/);
    // The address the app hands the extension (src/backup/hostApi.ts), or iOS refuses every upload.
    const base = fs.readFileSync(path.join(__dirname, "../src/backup/hostApi.ts"), "utf8").match(/HOST_UPLOAD_BASE_URL = "([^"]+)"/)[1];
    expect(plist).toContain(`<key>BackgroundUploadURLBase</key>\n\t<string>${base}</string>`);
  });
});
