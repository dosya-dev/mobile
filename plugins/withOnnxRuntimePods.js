const { withPodfile } = require("expo/config-plugins");

// onnxruntime-objc / onnxruntime-c (face grouping, modules/dosya-face-reader)
// are published to CocoaPods trunk with sources on download.onnxruntime.ai.
// Since about 2026-11-20 that host serves an *.azureedge.net certificate (and
// its origin 404s), so a clean `pod install` - every EAS build - fails.
//
// So both pods come from vendor/onnxruntime instead:
// - onnxruntime-c: the same 1.29.0 static xcframework from Microsoft's own
//   NuGet package (Microsoft.ML.OnnxRuntime), pinned by sha256. Headers are
//   identical to the trunk pod's.
// - onnxruntime-objc: the trunk pod's 1.29.0 Objective-C sources (MIT),
//   vendored as-is minus its unit tests.
// Bumping onnxruntime means updating both podspecs, the sha256 and the
// version in DosyaFaceReader.podspec / android build.gradle together.

const MARKER = "# onnxruntime pods from vendor/onnxruntime (withOnnxRuntimePods)";
const LINES = [
  MARKER,
  "pod 'onnxruntime-c', :podspec => File.join(__dir__, '..', 'vendor', 'onnxruntime', 'onnxruntime-c.podspec.json')",
  "pod 'onnxruntime-objc', :path => File.join(__dir__, '..', 'vendor', 'onnxruntime', 'objc')",
];

function addOnnxRuntimePods(podfile) {
  if (podfile.includes(MARKER)) return podfile;
  const anchor = /^(\s*)use_expo_modules!.*$/m;
  if (!anchor.test(podfile)) {
    throw new Error("withOnnxRuntimePods: no use_expo_modules! line in the Podfile");
  }
  return podfile.replace(anchor, (line, indent) => [line, ...LINES.map((l) => indent + l)].join("\n"));
}

const withOnnxRuntimePods = (config) =>
  withPodfile(config, (cfg) => {
    cfg.modResults.contents = addOnnxRuntimePods(cfg.modResults.contents);
    return cfg;
  });

module.exports = withOnnxRuntimePods;
module.exports.addOnnxRuntimePods = addOnnxRuntimePods;
