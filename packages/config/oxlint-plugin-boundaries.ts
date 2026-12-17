import { resolve } from "node:path";

import { boundaryImports } from "./boundary-imports.ts";
import type { AstNode, Context, Rule } from "./oxlint-ast.ts";
import {
  constOf,
  definitionOf,
  findWorkspaceRoot,
  importOf,
  isEnvParameter,
  isWorkerEnvImport,
} from "./oxlint-ast.ts";
import { envDeclared } from "./oxlint-env-reads.ts";

const importResolvers = new WeakMap<
  Context,
  ReturnType<typeof boundaryImports>
>();
function resolveBinding(
  context: Context,
  binding: { source: string; name: string },
) {
  let resolve = importResolvers.get(context);
  if (!resolve) {
    resolve = boundaryImports();
    importResolvers.set(context, resolve);
  }
  return resolve(binding, context.filename);
}
const secretName = /(?:SECRET|KEY|TOKEN|PASSWORD)$/u;
const secretField =
  /(?:secret|token|password|verifier|device_?code|api[-_]?key)$/iu;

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
        return resolveBinding(context, { source: ns.source, name: key });
    }
    const base = effectName(context, node.object, seen);
    return base !== undefined && key
      ? [base, key].filter(Boolean).join(".")
      : undefined;
  }
  if (node.type !== "Identifier") return undefined;
  const def = definitionOf(context, node);
  const imported = importOf(def);
  if (imported) {
    return resolveBinding(context, imported);
  }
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

function binding(
  context: Context,
  node?: AstNode,
  seen = new Set<AstNode>(),
): boolean {
  if (!node || seen.has(node)) return false;
  seen.add(node);
  const alias =
    node.type === "Identifier"
      ? constOf(definitionOf(context, node))
      : undefined;
  if (alias?.id.type === "Identifier")
    return binding(context, alias.init, seen);
  if (node.type === "MemberExpression")
    return binding(context, node.object, seen);
  return (
    node.type === "Identifier" &&
    (node.name === "env" ||
      node.name === "process" ||
      importOf(definitionOf(context, node))?.name === "env")
  );
}

function matches(context: Context, option: string) {
  const entries =
    (context.options[0] as Record<string, string[]> | undefined)?.[option] ??
    [];
  return entries.some(
    (file) => resolve(context.filename) === resolve(findWorkspaceRoot(), file),
  );
}

function envObject(
  context: Context,
  node?: AstNode,
  seen = new Set<AstNode>(),
): boolean {
  if (!node || seen.has(node)) return false;
  seen.add(node);
  if (node.type === "MemberExpression")
    return (
      node.object?.type === "Identifier" &&
      node.object.name === "process" &&
      property(node) === "env"
    );
  if (node.type !== "Identifier") return false;
  const definition = definitionOf(context, node);
  if (!definition) return node.name === "env";
  if (importOf(definition)?.name === "env")
    return !isWorkerEnvImport(definition);
  const alias = constOf(definition);
  if (alias?.id.type === "Identifier")
    return envObject(context, alias.init, seen);
  if (isEnvParameter(context, definition)) return true;
  const withDefault = definition.name?.parent as
    | (AstNode & { right?: AstNode })
    | undefined;
  return (
    withDefault?.type === "AssignmentPattern" &&
    envObject(context, withDefault.right, seen)
  );
}

function envRead(
  context: Context,
): (name: string, object?: AstNode) => "secret" | undefined {
  const { envSecrets, envPublic } = (context.options[0] ?? {}) as Record<
    string,
    string[] | undefined
  >;
  if (!envSecrets && !envPublic)
    return (name, object) =>
      secretName.test(name) && binding(context, object) ? "secret" : undefined;
  const secret = (name: string) =>
    envSecrets?.includes(name) ||
    (secretName.test(name) && !envPublic?.includes(name));
  return (name, object) =>
    (envObject(context, object) || binding(context, object)) && secret(name)
      ? "secret"
      : undefined;
}

function options(...keys: string[]) {
  return [
    {
      type: "object",
      properties: Object.fromEntries(
        keys.map((key) => [key, { type: "array", items: { type: "string" } }]),
      ),
      additionalProperties: false,
    },
  ];
}

const secretAtSource: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep a secret in Redacted from the read itself to the adapter that consumes it, and a missing secret explicit. With the options envSecrets and envPublic, an env read is a secret when its name is in envSecrets, or when its name ends in SECRET, KEY, TOKEN or PASSWORD and is not in envPublic, and the rule does not report an undeclared name that env-declared owns. The same secret name rule applies to a read on a Worker env binding that is not an env object. An import named env from cloudflare:workers is a Worker binding object, not an env object. With neither option, an env read is a secret when its name ends in SECRET, KEY, TOKEN or PASSWORD.",
    },
    schema: options("use", "envSecrets", "envPublic"),
    messages: {
      wrap: "Wrap the read itself with Redacted.make, then handle a missing secret as an explicit case.",
      decode:
        "Decode this secret field with Schema.RedactedFromValue, inside Schema.optionalKey when it can be missing.",
      unwrap: "Unwrap Redacted only in the adapter that consumes the value.",
      type: "Type this secret field as Redacted.Redacted<string>.",
      setting:
        "Keep this secret in Obsidian secret storage; the setting holds only the secret name.",
    },
  },
  create(context) {
    const mayUnwrap = matches(context, "use");
    const readEnv = envRead(context);
    const wrapped = (node: AstNode) =>
      node.parent?.type === "CallExpression" &&
      node.parent.arguments?.[0] === node &&
      effectName(context, node.parent.callee) === "Redacted.make";
    const insideMake = (node: AstNode) =>
      wrapped(node.parent?.type === "ChainExpression" ? node.parent : node);
    const parameters = (raw: unknown) => {
      const fn = raw as AstNode & { params: AstNode[] };
      const variables = context.sourceCode.scopeManager.getDeclaredVariables(
        fn as never,
      );
      for (const param of fn.params) {
        const annotation = (
          param as AstNode & {
            typeAnnotation?: { typeAnnotation?: AstNode };
          }
        ).typeAnnotation?.typeAnnotation;
        if (
          param.type === "Identifier" &&
          secretField.test(param.name as string) &&
          annotation?.type === "TSStringKeyword"
        )
          context.report({ node: param as never, messageId: "wrap" });
        if (param.type !== "ObjectPattern" || annotation) continue;
        for (const field of (param as AstNode & { properties: AstNode[] })
          .properties) {
          const { value } = field as AstNode & { value?: AstNode };
          const name = keyName(field);
          if (
            name === undefined ||
            !secretField.test(name) ||
            value?.type !== "Identifier"
          )
            continue;
          const variable = variables.find((candidate) =>
            candidate.identifiers.includes(value as never),
          );
          if (
            variable?.references.some(({ identifier }) => !wrapped(identifier))
          )
            context.report({ node: field as never, messageId: "wrap" });
        }
      }
    };
    const schemaName = (node?: AstNode) =>
      node?.type === "CallExpression"
        ? (effectName(context, node.callee) ?? "")
        : "";
    const redactedSchema = (node?: AstNode): boolean =>
      /^Schema\.Redacted(?:FromValue)?$/u.test(schemaName(node)) ||
      (/^Schema\.optional(?:Key)?$/u.test(schemaName(node)) &&
        redactedSchema(node?.arguments?.[0])) ||
      (node?.type === "CallExpression" &&
        node.callee?.type === "MemberExpression" &&
        /^annotate(?:Key)?$/u.test(property(node.callee) ?? "") &&
        redactedSchema(node.callee.object));
    const secretFields = (shape?: AstNode) =>
      shape?.type === "ObjectExpression"
        ? (shape as AstNode & { properties: AstNode[] }).properties.filter(
            (field) => secretField.test(keyName(field) ?? ""),
          )
        : [];
    return {
      ArrowFunctionExpression: parameters,
      FunctionExpression: parameters,
      FunctionDeclaration: parameters,
      TSPropertySignature(raw: unknown) {
        const node = raw as AstNode & {
          key?: AstNode;
          typeAnnotation?: { typeAnnotation?: AstNode };
        };
        if (
          secretField.test(keyName(node) ?? "") &&
          node.typeAnnotation?.typeAnnotation?.type === "TSStringKeyword"
        )
          context.report({ node: node as never, messageId: "type" });
      },
      CallExpression(raw: unknown) {
        const call = raw as AstNode;
        const callee = call.callee;
        if (
          callee?.type === "MemberExpression" &&
          property(callee) === "getSecret" &&
          !insideMake(call)
        )
          context.report({ node: call as never, messageId: "wrap" });
        if (callee?.type === "Identifier" && callee.name === "settingsSlice") {
          for (const field of secretFields(call.arguments?.[0]))
            context.report({ node: field as never, messageId: "setting" });
          return;
        }
        if (effectName(context, callee) !== "Schema.Struct") return;
        for (const field of secretFields(call.arguments?.[0])) {
          if (!redactedSchema((field as AstNode & { value?: AstNode }).value))
            context.report({ node: field as never, messageId: "decode" });
        }
      },
      Property(raw: unknown) {
        const field = destructured(raw);
        if (!field) return;
        if (readEnv(field.name, field.object))
          context.report({ node: raw as never, messageId: "wrap" });
        if (
          !mayUnwrap &&
          field.name === "value" &&
          effectName(context, field.object) === "Redacted"
        )
          context.report({ node: raw as never, messageId: "unwrap" });
      },
      ImportSpecifier(raw: unknown) {
        const node = raw as AstNode & { local: AstNode };
        if (!mayUnwrap && effectName(context, node.local) === "Redacted.value")
          context.report({ node: node as never, messageId: "unwrap" });
      },
      MemberExpression(raw: unknown) {
        const node = raw as AstNode;
        if (!mayUnwrap && effectName(context, node) === "Redacted.value")
          context.report({ node: node as never, messageId: "unwrap" });
        const key = property(node);
        if (key !== undefined && readEnv(key, node.object) && !insideMake(node))
          context.report({ node: node as never, messageId: "wrap" });
      },
    };
  },
};

const typeText = /^TS(?:LiteralType|PropertySignature|MethodSignature)$/u;

const secretSink: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep the places where a secret leaves the program in the files of the option use. In each other file, the rule reports a header name of the option names, such as authorization, as a string, as the start of a header line (authorization: value), as an object key or as an assigned property, and a method of the option calls, such as setSecret, as a member, as a destructured key or as an import. A name in a TypeScript type is not reported. With neither names nor calls, the rule reports nothing.",
    },
    schema: options("use", "names", "calls"),
    messages: {
      sink: "Send the secret from an adapter, or add this file to the use list of this rule in the lint config.",
    },
  },
  create(context) {
    const settings = (context.options[0] ?? {}) as {
      readonly names?: readonly string[];
      readonly calls?: readonly string[];
    };
    const names = new Set(settings.names?.map((name) => name.toLowerCase()));
    const calls = new Set(settings.calls);
    if (matches(context, "use")) return {};
    const report = (node: AstNode) => {
      context.report({ node: node as never, messageId: "sink" });
    };
    const isName = (text?: string) =>
      text !== undefined && names.has(text.toLowerCase());
    const isHeaderLine = (node: AstNode) => {
      const { quasis } = node as AstNode & {
        readonly quasis?: readonly {
          readonly value: { readonly cooked: string };
        }[];
      };
      const [name, ...rest] = (
        staticText(node) ??
        quasis?.[0]?.value.cooked ??
        ""
      ).split(":");
      return rest.length > 0 && isName(name?.trim());
    };
    const isCall = (text?: string) => text !== undefined && calls.has(text);
    const text = (raw: unknown) => {
      const node = raw as AstNode;
      if (
        (isName(staticText(node)) || isHeaderLine(node)) &&
        !typeText.test(node.parent?.type ?? "")
      )
        report(node);
    };
    return {
      Literal: text,
      TemplateLiteral: text,
      Property(raw: unknown) {
        const node = raw as AstNode & { key: AstNode };
        const inPattern = node.parent?.type === "ObjectPattern";
        if (node.computed || node.key.type !== "Identifier") {
          if (inPattern && isCall(staticText(node.key))) report(node.key);
          return;
        }
        const name = keyName(node);
        if (isName(name) || (inPattern && isCall(name))) report(node.key);
      },
      MemberExpression(raw: unknown) {
        const node = raw as AstNode;
        const name = property(node);
        const { left } = (node.parent ?? {}) as { readonly left?: AstNode };
        const assigned =
          node.parent?.type === "AssignmentExpression" && left === node;
        if (isCall(name) || (assigned && !node.computed && isName(name)))
          report(node);
      },
      ImportSpecifier(raw: unknown) {
        const node = raw as AstNode & { readonly imported: AstNode };
        if (isCall(keyName({ ...node, key: node.imported }))) report(node);
      },
    };
  },
};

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
    "secret-at-source": secretAtSource,
    "secret-sink": secretSink,
  },
};
