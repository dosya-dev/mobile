/**
 * A Pressable or Touchable* that a screen reader can name. VoiceOver and
 * TalkBack read a touchable's label, or else the text inside it; one with
 * neither (an icon-only button) is announced as just "button", or not at
 * all. Passes when the element has an accessibilityLabel / aria-label, an
 * accessibilityRole / role, accessible={false}, a spread (props are passed
 * through, the caller decides), or any text inside it: a <Text> (or a
 * component whose name ends in Text) or literal JSX text. For icon-only
 * buttons, use src/ui/IconButton, whose type requires the label.
 */
"use strict";

const TOUCHABLES = new Set([
  "Pressable",
  "TouchableOpacity",
  "TouchableHighlight",
  "TouchableWithoutFeedback",
  "TouchableNativeFeedback",
]);

const NAMING_PROPS = new Set([
  "accessibilityLabel",
  "aria-label",
  "accessibilityLabelledBy",
  "aria-labelledby",
  "accessibilityRole",
  "role",
  "accessible",
]);

function elementName(node) {
  const n = node.name;
  if (n.type === "JSXIdentifier") return n.name;
  if (n.type === "JSXMemberExpression") return n.property.name;
  return "";
}

function hasText(children) {
  for (const child of children) {
    if (child.type === "JSXText" && child.value.trim() !== "") return true;
    if (child.type === "JSXElement") {
      const name = elementName(child.openingElement);
      if (/Text$/.test(name)) return true;
      if (hasText(child.children)) return true;
    }
    if (child.type === "JSXFragment" && hasText(child.children)) return true;
    if (child.type === "JSXExpressionContainer") {
      const e = child.expression;
      // {cond && <Text/>}, {cond ? <Text/> : null}, {"literal"}
      const parts = [e];
      while (parts.length) {
        const p = parts.pop();
        if (!p) continue;
        if (p.type === "Literal" && typeof p.value === "string" && p.value.trim()) return true;
        if (p.type === "TemplateLiteral") return true;
        if (p.type === "LogicalExpression") parts.push(p.left, p.right);
        if (p.type === "ConditionalExpression") parts.push(p.consequent, p.alternate);
        if (p.type === "JSXElement" || p.type === "JSXFragment") {
          if (hasText([p])) return true;
        }
      }
    }
  }
  return false;
}

module.exports = {
  meta: {
    type: "problem",
    docs: { description: "Touchables must have an accessible name (label, role or text)" },
    schema: [],
    messages: {
      unnamed:
        "This {{name}} has no accessibilityLabel, accessibilityRole or text inside it, so a screen reader cannot name it. Use IconButton for icon-only buttons.",
    },
  },
  create(context) {
    return {
      JSXElement(node) {
        const opening = node.openingElement;
        const name = elementName(opening);
        if (!TOUCHABLES.has(name)) return;
        for (const attr of opening.attributes) {
          if (attr.type === "JSXSpreadAttribute") return;
          if (attr.type === "JSXAttribute" && NAMING_PROPS.has(attr.name.name)) return;
        }
        if (hasText(node.children)) return;
        context.report({ node: opening, messageId: "unnamed", data: { name } });
      },
    };
  },
};
