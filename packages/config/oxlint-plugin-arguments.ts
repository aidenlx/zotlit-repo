import type { AstNode, Rule } from "./oxlint-ast.ts";
import { isAstNode, isMemberOf } from "./oxlint-ast.ts";

const PROCESS = new Set(["process"]);
const UTIL = new Set(["node:util", "util"]);

function isAllowedRead(read: AstNode): boolean {
  const { parent } = read;
  if (parent?.type === "CallExpression")
    return (
      parent.callee?.type === "Identifier" && parent.callee.name === "hideBin"
    );
  return (
    parent?.type === "MemberExpression" &&
    parent.object === read &&
    parent.computed === true &&
    parent.property?.type === "Literal" &&
    parent.property.value === 1
  );
}

export const yargsArguments: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject parseArgs of node:util and a read of process.argv other than hideBin(process.argv) and process.argv[1].",
    },
    messages: {
      yargs:
        "Read the arguments of a script with yargs: `yargs(hideBin(process.argv))` with `.strict()`, so --help lists each argument and an unknown flag fails.",
    },
    schema: [],
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (!UTIL.has(node.source.value)) return;
        for (const specifier of node.specifiers)
          if (
            specifier.type === "ImportSpecifier" &&
            specifier.imported.type === "Identifier" &&
            specifier.imported.name === "parseArgs"
          )
            context.report({ node: specifier, messageId: "yargs" });
      },
      MemberExpression(node) {
        const read: unknown = node;
        if (
          isAstNode(read) &&
          isMemberOf(read, PROCESS, (name) => name === "argv") &&
          !isAllowedRead(read)
        )
          context.report({ node, messageId: "yargs" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-arguments" },
  rules: { yargs: yargsArguments },
};
