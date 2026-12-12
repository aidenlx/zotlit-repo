import { matchesGlob, sep } from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];

export const noUnknownCast: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Declare a private Obsidian API in obsidian-ex.d.ts rather than cast to it.",
    },
    messages: {
      unknownCast:
        "Declare this surface as optional in src/typings/obsidian-ex.d.ts and keep the runtime guard, instead of casting through unknown.",
    },
    schema: [],
  },
  create(context) {
    return {
      TSAsExpression(node) {
        const inner = node.expression;
        if (
          inner.type === "TSAsExpression" &&
          inner.typeAnnotation.type === "TSUnknownKeyword"
        )
          context.report({ node, messageId: "unknownCast" });
      },
    };
  },
};

const GUARDED_MEMBERS = new Set(["embedRegistry", "replaceCode"]);

export const guardedMember: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Read Obsidian's private embedRegistry and replaceCode only in the guarded modules that the rule's options list.",
    },
    messages: {
      guardedMember:
        "`{{name}}` is a private Obsidian member that an update can change or remove (ADR 0068). Call its guarded module: registerEmbed (packages/query-views/src/obsidian/query-view/obsidian-private/embed-registry.ts), writeBlockCode (packages/query-views/src/obsidian/query-view/block-write.ts) or makeTakeover (packages/pdf-reader/src/obsidian/takeover.ts). A new guarded module, with its fallback for a missing member, goes into guardedPrivateMemberModules of packages/config/oxlint.repo.ts.",
    },
    schema: [
      {
        type: "object",
        properties: {
          modules: { type: "array", items: { type: "string" } },
        },
        required: ["modules"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { modules } = context.options[0] as { modules: string[] };
    const path = context.filename.split(sep).join("/");
    if (modules.some((glob) => matchesGlob(path, glob))) return {};
    const check = (
      node: NonNullable<Parameters<typeof context.report>[0]["node"]>,
      name: string,
    ) => {
      if (GUARDED_MEMBERS.has(name))
        context.report({ node, messageId: "guardedMember", data: { name } });
    };
    return {
      Identifier(node) {
        check(node, node.name);
      },
      Literal(node) {
        if (typeof node.value === "string") check(node, node.value);
      },
      TemplateLiteral(node) {
        if (node.expressions.length === 0)
          check(node, node.quasis[0]?.value.cooked ?? "");
      },
    };
  },
};

export default {
  meta: { name: "zotlit-private" },
  rules: {
    "guarded-member": guardedMember,
    "no-unknown-cast": noUnknownCast,
  },
};
