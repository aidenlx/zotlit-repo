import { sep } from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

import { resolveSource } from "./oxlint-ast.ts";

type Rule = Parameters<RuleTester["run"]>[1];
type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type Member = Parameters<NonNullable<Visitor["MemberExpression"]>>[0];

const FACADE =
  /(?:^@zotlit\/[\w-]+-messages\/messages\.ts|(?:^#|\/)paraglide\/messages(?:\.js)?)$/;

type Wrapped = Member["object"] | Member["property"];

function unwrapped<T extends Wrapped>(node: T): T {
  let current: Wrapped = node;
  while (
    current.type === "TSAsExpression" ||
    current.type === "TSSatisfiesExpression" ||
    current.type === "TSNonNullExpression" ||
    current.type === "ParenthesizedExpression"
  )
    current = current.expression;
  return current as T;
}

function staticKey(property: Member["property"]): boolean {
  const node = unwrapped(property);
  if (node.type === "Literal") return typeof node.value === "string";
  return node.type === "TemplateLiteral" && node.expressions.length === 0;
}

export const noComputedMessage: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a message of the generated facade looked up by a computed key.",
    },
    schema: [],
    messages: {
      computed:
        "`{{name}}[…]` keeps every message of the facade in the bundle. Look the key up in a static table of message functions, such as `const LABELS = { key: {{name}}.key }`, or call `{{name}}.key()` by name.",
    },
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (!node.computed || staticKey(node.property)) return;
        const object = unwrapped(node.object);
        if (object.type !== "Identifier") return;
        for (
          let scope = context.sourceCode.getScope(node);
          scope != null;
          scope = scope.upper!
        ) {
          const variable = scope.set.get(object.name);
          if (!variable) continue;
          const definition = variable.defs[0];
          if (
            definition?.node.type === "ImportNamespaceSpecifier" &&
            definition.parent?.type === "ImportDeclaration" &&
            FACADE.test(String(definition.parent.source.value))
          )
            context.report({
              node,
              messageId: "computed",
              data: { name: object.name },
            });
          return;
        }
      },
    };
  },
};

type ImportNode = Parameters<NonNullable<Visitor["ImportDeclaration"]>>[0];

const CLI_PATH = /\/cli\/|\/(?:[\w-]+-)?cli(?:-[\w-]+)?\.tsx?$/;
const CLI_MODULE =
  /\/obsidian-kit\/src\/(?:cli-command|worker\/cli-params)\.ts$/;
const TEST_SUPPORT = /\.test\.tsx?$|\/__fixtures__\//;
const REGISTRARS = new Set(["registerCliCommand", "registerCliHandler"]);

export const noMessageInCli: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report an import of the message facade in a zotlit:* CLI module: a file under cli/, a cli file, a file that registers a CLI command, or a file that imports cli-command or cli-params of @zotlit/obsidian-kit.",
    },
    schema: [],
    messages: {
      cli: "CLI output is English text that agents parse: write each command description, guide body and diagnostic as a literal in source, and keep the Language Pack facade (m.*) for the UI.",
    },
  },
  create(context) {
    const filename = context.filename.split(sep).join("/");
    if (TEST_SUPPORT.test(filename)) return {};
    let cli = CLI_PATH.test(filename);
    const facades: ImportNode[] = [];
    return {
      ImportDeclaration(node) {
        const source = String(node.source.value);
        if (FACADE.test(source)) facades.push(node);
        else if (CLI_MODULE.test(resolveSource(source, context.filename)))
          cli = true;
      },
      CallExpression(node) {
        const { callee } = node;
        const name =
          callee.type === "Identifier"
            ? callee.name
            : callee.type === "MemberExpression" &&
                callee.property.type === "Identifier"
              ? callee.property.name
              : undefined;
        if (name !== undefined && REGISTRARS.has(name)) cli = true;
      },
      "Program:exit"() {
        if (!cli) return;
        for (const node of facades) context.report({ node, messageId: "cli" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-messages" },
  rules: {
    "no-computed-message": noComputedMessage,
    "no-message-in-cli": noMessageInCli,
  },
};
