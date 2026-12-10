import type { RuleTester } from "oxlint/plugins-dev";

import {
  isObsidianClass,
  widgetPrefixes,
  wordClasses,
} from "./oxlint-host-classes.ts";

type Rule = Parameters<RuleTester["run"]>[1];
type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type Node =
  | Parameters<NonNullable<Visitor["Literal"]>>[0]
  | Parameters<NonNullable<Visitor["TemplateElement"]>>[0];

const classListCalls = new Set(["cn", "cva"]);

function inClassList(node: Node): boolean {
  for (let at: Node["parent"] | null = node.parent; at; at = at.parent) {
    if (
      at.type === "JSXAttribute" &&
      at.name.type === "JSXIdentifier" &&
      at.name.name === "className"
    )
      return true;
    if (
      at.type === "CallExpression" &&
      at.callee.type === "Identifier" &&
      classListCalls.has(at.callee.name)
    )
      return true;
  }
  return false;
}

export const noObsidianClass: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Reach Obsidian's control classes through @zotlit/obsidian-kit/components/obsidian.",
    },
    messages: {
      obsidianClass:
        'Draw "{{name}}" with zt: utilities over Obsidian\'s variables, or use the wrapper in packages/obsidian-kit/src/components/obsidian/ (see the obsidian-css skill).',
    },
    schema: [],
  },
  create(context) {
    const check = (node: Node, text: string) => {
      for (const name of text.split(/\s+/))
        if (
          isObsidianClass(name) ||
          ((wordClasses.has(name) ||
            widgetPrefixes.some((prefix) => name.startsWith(prefix))) &&
            inClassList(node))
        )
          context.report({ node, messageId: "obsidianClass", data: { name } });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? "");
      },
    };
  },
};

const classListCallees = new Set(["cn", "cva", "cx"]);

const zotlitClass = /(?:^|\s)zt:\S/;

function insideClassCall(node: Node): boolean {
  let child: Node["parent"] | Node = node;
  for (let at: Node["parent"] | null = node.parent; at; at = at.parent) {
    if (
      at.type === "JSXAttribute" &&
      at.name.type === "JSXIdentifier" &&
      at.name.name === "className"
    )
      return true;
    if (
      at.type === "CallExpression" &&
      at.callee !== child &&
      at.callee.type === "Identifier" &&
      classListCallees.has(at.callee.name)
    )
      return true;
    child = at;
  }
  return false;
}

export const classInCn: Rule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Keep zt: class strings inside cn(…) or cva(…), where the class lint reads them.",
    },
    messages: {
      classOutsideCn:
        "The class lint reads class strings only inside cn(…) and cva(…); wrap the class string in cn(…) or declare it with cva(…) (see the obsidian-css skill).",
    },
    schema: [],
  },
  create(context) {
    const check = (node: Node, text: string) => {
      if (zotlitClass.test(text) && !insideClassCall(node))
        context.report({ node, messageId: "classOutsideCn" });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? "");
      },
    };
  },
};

const ancestorHasVariant = /(?:^|:)(?:group-has-\S*:\S|in-\[[^\]]*:has\()/;

export const noAncestorHasVariant: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow a group-has-* variant and an in-[…:has()] variant, which compile to :has() inside :is() before a descendant.",
    },
    messages: {
      ancestorHas:
        '"{{name}}" compiles to ":has()" inside ":is()", and Chromium then recalculates the whole document after each insert. Name the ancestor in an arbitrary variant, zt:[:where(.zt-owner):has(…)_&]:…, or read a state the owner sets, such as group-data-*: (apps/obsidian/policies/tailwind-first.md).',
    },
    schema: [],
  },
  create(context) {
    const check = (node: Node, text: string) => {
      for (const name of text.split(/\s+/))
        if (ancestorHasVariant.test(name))
          context.report({ node, messageId: "ancestorHas", data: { name } });
    };
    return {
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateElement(node) {
        check(node, node.value.cooked ?? "");
      },
    };
  },
};

export const noSettingInReact: Rule = {
  meta: {
    type: "suggestion",
    docs: { description: "Build form rows in React from JSX." },
    messages: {
      setting:
        "Build the row in JSX: a label, the control from packages/obsidian-kit/src/components/obsidian/, and zt: utilities (see the obsidian-css skill).",
    },
    schema: [],
  },
  create(context) {
    return {
      NewExpression(node) {
        if (node.callee.type === "Identifier" && node.callee.name === "Setting")
          context.report({ node, messageId: "setting" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-css" },
  rules: {
    "class-in-cn": classInCn,
    "no-ancestor-has-variant": noAncestorHasVariant,
    "no-obsidian-class": noObsidianClass,
    "no-setting-in-react": noSettingInReact,
  },
};
