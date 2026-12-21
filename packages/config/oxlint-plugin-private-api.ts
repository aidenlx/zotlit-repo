import type { RuleTester } from "oxlint/plugins-dev";

import { matchesWorkspaceGlob } from "./oxlint-ast.ts";

type Rule = Parameters<RuleTester["run"]>[1];

export const noUnknownCast: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Declare a private Obsidian API in obsidian-kit/src/typings rather than cast to it.",
    },
    messages: {
      unknownCast:
        "Declare this surface as optional in packages/obsidian-kit/src/typings and keep the runtime guard, instead of casting through unknown.",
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

export const hostTypeOwner: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep Obsidian host augmentations in obsidian-kit/src/typings; feature modules may declare only ZotLit-owned workspace events.",
    },
    messages: {
      hostTypeOwner:
        "Move this Obsidian host declaration to packages/obsidian-kit/src/typings, derive the used subset from the host source, and record its version and credit. Feature modules may augment Workspace.on only for zotlit:* events.",
    },
    schema: [],
  },
  create(context) {
    if (
      matchesWorkspaceGlob(context.filename, [
        "**/packages/obsidian-kit/src/typings/*.d.ts",
      ])
    )
      return {};
    return {
      TSModuleDeclaration(node) {
        if (node.id.type !== "Literal" || node.id.value !== "obsidian") return;
        if (node.body?.type !== "TSModuleBlock") return;
        for (const declaration of node.body.body) {
          if (
            declaration.type !== "TSInterfaceDeclaration" ||
            declaration.id.name !== "Workspace" ||
            declaration.extends.length > 0
          ) {
            context.report({ node: declaration, messageId: "hostTypeOwner" });
            continue;
          }
          for (const member of declaration.body.body) {
            const parameter =
              member.type === "TSMethodSignature"
                ? member.params[0]
                : undefined;
            const event =
              parameter?.type === "Identifier"
                ? parameter.typeAnnotation?.typeAnnotation
                : undefined;
            const zotlitEvent =
              event?.type === "TSLiteralType" &&
              event.literal.type === "Literal" &&
              typeof event.literal.value === "string" &&
              event.literal.value.startsWith("zotlit:");
            const eventTypeName =
              event?.type === "TSTypeReference" &&
              event.typeName.type === "Identifier"
                ? event.typeName.name
                : undefined;
            const menuEvent =
              matchesWorkspaceGlob(context.filename, [
                "**/packages/obsidian-kit/src/menu-events.ts",
              ]) &&
              eventTypeName !== undefined &&
              member.type === "TSMethodSignature" &&
              member.typeParameters?.params.some(
                (type) =>
                  type.name.name === eventTypeName &&
                  type.constraint?.type === "TSTypeReference" &&
                  type.constraint.typeName.type === "Identifier" &&
                  type.constraint.typeName.name === "ZotLitMenuEvent",
              );
            if (
              member.type !== "TSMethodSignature" ||
              member.computed ||
              member.key.type !== "Identifier" ||
              member.key.name !== "on" ||
              (!zotlitEvent && !menuEvent)
            )
              context.report({ node: member, messageId: "hostTypeOwner" });
          }
        }
      },
    };
  },
};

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
    if (matchesWorkspaceGlob(context.filename, modules)) return {};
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
    "host-type-owner": hostTypeOwner,
    "guarded-member": guardedMember,
    "no-unknown-cast": noUnknownCast,
  },
};
