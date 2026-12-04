import { matchesGlob } from "node:path";

import type { ModuleStatement, Rule } from "./oxlint-ast.ts";
import { resolveSource, subjectOf } from "./oxlint-ast.ts";

export type RestrictedModule = {
  files: string[];
  allowTypeImports?: boolean;
  message: string;
};

function typeOnly(statement: ModuleStatement): boolean {
  const kind =
    statement.importKind ??
    (statement as { readonly exportKind?: string }).exportKind;
  if (kind === "type") return true;
  const specifiers = statement.specifiers ?? [];
  return (
    specifiers.length > 0 &&
    specifiers.every(
      (specifier) =>
        specifier.importKind === "type" ||
        (specifier as { readonly exportKind?: string }).exportKind === "type",
    )
  );
}

export const noRestrictedModule: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report an import or re-export whose resolved file matches a restricted module glob, whatever specifier names it. A restricted module and its own test (X.test.ts beside X.ts) import the restricted modules.",
    },
    messages: {
      restricted: "`{{source}}` resolves to a restricted module. {{message}}",
    },
    schema: [
      {
        type: "object",
        properties: {
          modules: {
            type: "array",
            items: {
              type: "object",
              properties: {
                files: { type: "array", items: { type: "string" } },
                allowTypeImports: { type: "boolean" },
                message: { type: "string" },
              },
              required: ["files", "message"],
              additionalProperties: false,
            },
          },
        },
        required: ["modules"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { modules } = context.options[0] as {
      modules: RestrictedModule[];
    };
    const owner = subjectOf(context.filename);
    if (
      modules.some((module) =>
        module.files.some((glob) => matchesGlob(owner, glob)),
      )
    )
      return {};
    const check = (node: unknown) => {
      const statement = node as ModuleStatement;
      const source = statement.source?.value;
      if (typeof source !== "string") return;
      const path = resolveSource(source, context.filename);
      const restricted = modules.find(
        (module) =>
          module.files.some((glob) => matchesGlob(path, glob)) &&
          !(module.allowTypeImports && typeOnly(statement)),
      );
      if (restricted)
        context.report({
          node: node as never,
          messageId: "restricted",
          data: { source, message: restricted.message },
        });
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
    };
  },
};

export default {
  meta: { name: "zotlit-imports" },
  rules: { "no-restricted-module": noRestrictedModule },
};
