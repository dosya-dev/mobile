// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require("eslint-config-expo/flat");
const a11y = require("eslint-plugin-react-native-a11y");
const touchableNeedsName = require("./eslint-rules/touchable-needs-name");

// has-valid-accessibility-actions evaluates the accessibilityActions array
// statically and crashes on a spread entry (`...extra.map(...)`), which it
// cannot evaluate. Skip just those elements; every literal array is checked.
const actionsRule = a11y.rules["has-valid-accessibility-actions"];
const safeActionsRule = {
  ...actionsRule,
  create(context) {
    const visitors = actionsRule.create(context);
    const inner = visitors.JSXOpeningElement;
    return {
      ...visitors,
      JSXOpeningElement(node) {
        const prop = node.attributes.find(
          (a) => a.type === "JSXAttribute" && a.name.name === "accessibilityActions",
        );
        const expr = prop && prop.value && prop.value.expression;
        if (expr && expr.type === "ArrayExpression" && expr.elements.some((e) => !e || e.type !== "ObjectExpression")) return;
        inner(node);
      },
    };
  },
};

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ["dist/*", "vendor/e2ee-core/*", "vendor/e2ee-client/*"],
  },
  {
    // Accessibility gate. The has-valid-* rules catch props a screen reader
    // cannot use (an unknown role, a malformed state or value); the local
    // touchable-needs-name rule catches buttons with nothing to announce.
    files: ["app/**/*.{ts,tsx}", "src/**/*.{ts,tsx}"],
    ignores: ["**/*.test.{ts,tsx}", "src/test-support/**"],
    plugins: {
      "react-native-a11y": a11y,
      dosya: {
        rules: {
          "touchable-needs-name": touchableNeedsName,
          "has-valid-accessibility-actions": safeActionsRule,
        },
      },
    },
    rules: {
      "dosya/has-valid-accessibility-actions": "error",
      "react-native-a11y/has-valid-accessibility-role": "error",
      "react-native-a11y/has-valid-accessibility-state": "error",
      "react-native-a11y/has-valid-accessibility-value": "error",
      "react-native-a11y/has-valid-accessibility-live-region": "error",
      "react-native-a11y/has-valid-important-for-accessibility": "error",
      "react-native-a11y/has-valid-accessibility-ignores-invert-colors": "error",
      "react-native-a11y/no-nested-touchables": "error",
      "dosya/touchable-needs-name": "error",
    },
  },
]);
