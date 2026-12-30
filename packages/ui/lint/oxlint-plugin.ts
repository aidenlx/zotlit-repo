import type { AstNode, Rule } from "@zotlit/config/oxlint-ast";
import { constOf, definitionOf } from "@zotlit/config/oxlint-ast";

type Operand = "expression" | "left" | "right" | "consequent" | "alternate";

interface ValueNode extends AstNode {
  readonly operator?: string;
  readonly expression?: ValueNode;
  readonly left?: ValueNode;
  readonly right?: ValueNode;
  readonly consequent?: ValueNode;
  readonly alternate?: ValueNode;
}

const VALUE_OPERANDS: Partial<Record<string, readonly Operand[]>> = {
  AssignmentPattern: ["right"],
  BinaryExpression: ["left", "right"],
  ConditionalExpression: ["consequent", "alternate"],
  JSXExpressionContainer: ["expression"],
  LogicalExpression: ["left", "right"],
  TSAsExpression: ["expression"],
  TSSatisfiesExpression: ["expression"],
};

const PLUGIN_CLASS = /(?:^|\s)!?(?:zt|zpr):/u;
const CLASS_PROPS = new Set<unknown>(["className", "class"]);
const CLASS_JOINERS = new Set<unknown>(["cx", "cn", "cva"]);

function isOwnClass(node: AstNode): boolean {
  return (
    node.type === "TemplateLiteral" ||
    (node.type === "Literal" && typeof node.value === "string") ||
    (node.type === "CallExpression" && CLASS_JOINERS.has(node.callee?.name))
  );
}

export const noClass: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Forbid a class of its own in a headless part: a string with a plugin prefix, a className that the part writes or joins, and a literal in classList.",
    },
    messages: {
      ownClass:
        "Take className from the props of the part and pass it on unchanged. The skin of each plugin holds the classes: zt: in packages/obsidian-kit, zpr: in packages/pdf-reader. Show a state as a data-* attribute, which the skin reads.",
    },
    schema: [],
  },
  create(context) {
    const reported = new Set<AstNode>();
    const report = (node: AstNode) => {
      if (reported.has(node)) return;
      reported.add(node);
      context.report({ node: node as never, messageId: "ownClass" });
    };

    function checkClassValue(node: ValueNode | null | undefined): void {
      if (!node) return;
      if (isOwnClass(node)) report(node);
      else if (node.type === "Identifier")
        checkClassValue(constOf(definitionOf(context, node))?.init);
      else if (node.type !== "BinaryExpression" || node.operator === "+")
        for (const operand of VALUE_OPERANDS[node.type] ?? [])
          checkClassValue(node[operand]);
    }

    return {
      Literal(node) {
        if (typeof node.value === "string" && PLUGIN_CLASS.test(node.value))
          report(node);
      },
      TemplateElement(node) {
        if (PLUGIN_CLASS.test(node.value.cooked ?? "")) report(node.parent);
      },
      JSXAttribute(node) {
        if (CLASS_PROPS.has(node.name.name))
          checkClassValue(node.value as ValueNode | null);
      },
      Property(node) {
        const { key } = node;
        if (key.type === "Identifier" && CLASS_PROPS.has(key.name))
          checkClassValue(node.value as ValueNode);
      },
      AssignmentExpression({ left, right }) {
        if (
          left.type === "MemberExpression" &&
          left.property.type === "Identifier" &&
          left.property.name === "className"
        )
          checkClassValue(right as ValueNode);
      },
      CallExpression(node) {
        const { callee } = node;
        if (
          callee.type === "MemberExpression" &&
          callee.object.type === "MemberExpression" &&
          callee.object.property.type === "Identifier" &&
          callee.object.property.name === "classList" &&
          callee.property.type === "Identifier" &&
          (callee.property.name === "add" || callee.property.name === "toggle")
        )
          for (const argument of node.arguments)
            checkClassValue(argument as ValueNode);
      },
    };
  },
};

const plugin: { meta: { name: string }; rules: Record<string, Rule> } = {
  meta: { name: "zotlit-ui" },
  rules: { "no-class": noClass },
};

export default plugin;
