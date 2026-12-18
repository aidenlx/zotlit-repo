import type { AstNode, Context, Rule } from "./oxlint-ast.ts";
import { constOf, definitionOf, importOf } from "./oxlint-ast.ts";
import { envDeclared } from "./oxlint-env-reads.ts";

/** The effect name of an import of the effect package, such as Schema.optional ("" for its index). */
function effectImport({
  source,
  name,
}: {
  readonly source: string;
  readonly name: string;
}): string | undefined {
  if (source !== "effect" && !source.startsWith("effect/")) return undefined;
  return [source.slice("effect/".length), name === "*" ? "" : name]
    .filter(Boolean)
    .join(".");
}

function staticText(node?: AstNode): string | undefined {
  if (node?.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node?.type !== "TemplateLiteral") return undefined;
  const { quasis } = node as AstNode & {
    readonly quasis: readonly { readonly value: { readonly cooked: string } }[];
  };
  return quasis.length === 1 ? quasis[0]?.value.cooked : undefined;
}

function property(node: AstNode) {
  const key = node.computed ? staticText(node.property) : node.property?.name;
  return typeof key === "string" ? key : undefined;
}

function keyName(node: AstNode & { key?: AstNode }) {
  const name = node.key?.name ?? node.key?.value;
  return typeof name === "string" ? name : undefined;
}

function effectName(
  context: Context,
  node?: AstNode,
  seen = new Set<AstNode>(),
): string | undefined {
  if (!node || seen.has(node)) return undefined;
  seen.add(node);
  if (node.type === "MemberExpression") {
    const key = property(node);
    if (key && node.object?.type === "Identifier") {
      const ns = importOf(definitionOf(context, node.object));
      if (ns?.name === "*")
        return effectImport({ source: ns.source, name: key });
    }
    const base = effectName(context, node.object, seen);
    return base !== undefined && key
      ? [base, key].filter(Boolean).join(".")
      : undefined;
  }
  if (node.type !== "Identifier") return undefined;
  const def = definitionOf(context, node);
  const imported = importOf(def);
  if (imported) return effectImport(imported);
  const alias = constOf(def);
  return alias?.id.type === "Identifier"
    ? effectName(context, alias.init, seen)
    : undefined;
}

function destructured(raw: unknown) {
  const node = raw as AstNode & { key?: AstNode };
  const declarator = node.parent?.parent as
    | (AstNode & { init?: AstNode })
    | undefined;
  if (
    node.parent?.type !== "ObjectPattern" ||
    declarator?.type !== "VariableDeclarator"
  )
    return undefined;
  const name = keyName(node);
  return name === undefined ? undefined : { name, object: declarator.init };
}

const schemaOptionalKey: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Reject Schema.optional, which lets an encoded record keep a key whose value is undefined.",
    },
    messages: {
      optionalKey:
        "Write Schema.optionalKey(X), so a persisted or sent record leaves the key out. Where undefined is a real value of the field, write Schema.optionalKey(Schema.UndefinedOr(X)).",
    },
  },
  create(context) {
    const check = (node: AstNode) => {
      if (effectName(context, node) === "Schema.optional")
        context.report({ node: node as never, messageId: "optionalKey" });
    };
    return {
      MemberExpression(raw: unknown) {
        check(raw as AstNode);
      },
      Identifier(raw: unknown) {
        const node = raw as AstNode;
        const parent = node.parent;
        if (
          parent?.type === "MemberExpression" ||
          parent?.type === "ImportSpecifier" ||
          !importOf(definitionOf(context, node))
        )
          return;
        check(node);
      },
      Property(raw: unknown) {
        const found = destructured(raw);
        if (
          found?.name === "optional" &&
          effectName(context, found.object) === "Schema"
        )
          context.report({ node: raw as never, messageId: "optionalKey" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-boundaries" },
  rules: {
    "env-declared": envDeclared,
    "schema-optional-key": schemaOptionalKey,
  },
};
