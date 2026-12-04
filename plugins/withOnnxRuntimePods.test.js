/* global describe, it, expect, __dirname */
const fs = require("fs");
const path = require("path");
const { addOnnxRuntimePods } = require("./withOnnxRuntimePods");

const PODFILE = "target 'dosyadev' do\n  use_expo_modules!\n  config = use_native_modules!\nend\n";

describe("withOnnxRuntimePods", () => {
  it("points both onnxruntime pods at vendor/onnxruntime inside the app target", () => {
    const out = addOnnxRuntimePods(PODFILE);
    expect(out).toContain(
      "  use_expo_modules!\n  # onnxruntime pods from vendor/onnxruntime (withOnnxRuntimePods)\n" +
        "  pod 'onnxruntime-c', :podspec => File.join(__dir__, '..', 'vendor', 'onnxruntime', 'onnxruntime-c.podspec.json')\n" +
        "  pod 'onnxruntime-objc', :path => File.join(__dir__, '..', 'vendor', 'onnxruntime', 'objc')\n",
    );
  });

  it("is idempotent", () => {
    const once = addOnnxRuntimePods(PODFILE);
    expect(addOnnxRuntimePods(once)).toBe(once);
  });

  it("fails loudly when the Podfile has no use_expo_modules! line", () => {
    expect(() => addOnnxRuntimePods("target 'x' do\nend\n")).toThrow(/use_expo_modules!/);
  });

  it("keeps the vendored pods on the version DosyaFaceReader asks for, with a pinned download", () => {
    const root = path.join(__dirname, "..");
    const c = JSON.parse(fs.readFileSync(path.join(root, "vendor/onnxruntime/onnxruntime-c.podspec.json"), "utf8"));
    const objc = JSON.parse(fs.readFileSync(path.join(root, "vendor/onnxruntime/objc/onnxruntime-objc.podspec.json"), "utf8"));
    const reader = fs.readFileSync(path.join(root, "modules/dosya-face-reader/ios/DosyaFaceReader.podspec"), "utf8");
    const wanted = reader.match(/'onnxruntime-objc', '([^']+)'/)[1];
    expect(objc.version).toBe(wanted);
    expect(c.version).toBe(wanted);
    expect(objc.subspecs.find((s) => s.name === "Core").dependencies["onnxruntime-c"]).toEqual([wanted]);
    expect(c.source.http).toContain(`/Microsoft.ML.OnnxRuntime/${wanted}`);
    expect(c.source.sha256).toMatch(/^[0-9a-f]{64}$/);
  });
});
