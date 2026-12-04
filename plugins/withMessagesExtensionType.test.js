/* global describe, it, expect, __dirname */
const fs = require("fs");
const path = require("path");
const { setMessagesProductType, MESSAGES_PRODUCT_TYPE } = require("./withMessagesExtensionType");

const target = (id, name) => `\t\t${id} /* ${name} */ = {
\t\t\tisa = PBXNativeTarget;
\t\t\tbuildConfigurationList = AA /* Build configuration list for PBXNativeTarget "${name}" */;
\t\t\tname = ${name};
\t\t\tproductName = ${name};
\t\t\tproductType = "com.apple.product-type.app-extension";
\t\t};
`;
const PBX = `/* Begin PBXNativeTarget section */\n${target("11", "ShareExtension")}${target("22", "MessagesExtension")}${target("33", "widget")}/* End PBXNativeTarget section */\n`;

describe("withMessagesExtensionType", () => {
  it("makes only MessagesExtension a Messages extension", () => {
    const out = setMessagesProductType(PBX);
    expect(out.match(/productType = "[^"]+"/g)).toEqual([
      'productType = "com.apple.product-type.app-extension"',
      `productType = "${MESSAGES_PRODUCT_TYPE}"`,
      'productType = "com.apple.product-type.app-extension"',
    ]);
    expect(setMessagesProductType(out)).toBe(out);
  });

  it("fails loudly when the target is missing", () => {
    expect(() => setMessagesProductType(target("11", "ShareExtension"))).toThrow(/MessagesExtension/);
  });

  it("keeps the iMessage icon set to the sizes Xcode's template uses (no 1024x1024)", () => {
    const set = path.join(__dirname, "../targets/imessage/Assets.xcassets/iMessage App Icon.stickersiconset");
    const { images } = JSON.parse(fs.readFileSync(path.join(set, "Contents.json"), "utf8"));
    const marketing = images.filter((i) => i.idiom === "ios-marketing").map((i) => i.size);
    expect(marketing).toEqual(["1024x768"]);
    for (const i of images) expect(fs.existsSync(path.join(set, i.filename))).toBe(true);
  });
});
