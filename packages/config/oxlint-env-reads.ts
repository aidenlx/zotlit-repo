import { existsSync, readFileSync } from "node:fs";
import { parseSync } from "oxc-parser";

import type { AstNode, Context, Definition, Rule } from "./oxlint-ast.ts";
import {
  constOf,
  definitionOf,
  importOf,
  isAstNode,
  resolveSource,
} from "./oxlint-ast.ts";

interface EnvReadException {
  readonly file: string;
  readonly key: string;
  readonly reason: string;
}

interface EnvReadOptions {
  readonly envSecrets?: readonly string[];
  readonly envPublic?: readonly string[];
  readonly exceptions?: readonly EnvReadException[];
}

interface ResolveState {
  readonly seen: Set<AstNode>;
  readonly modules: Set<string>;
}

function newState(): ResolveState {
  return { seen: new Set(), modules: new Set() };
}

function branch(state: ResolveState): ResolveState {
  return {
    seen: new Set(state.seen),
    modules: new Set(state.modules),
  };
}

function field(node: AstNode | undefined, name: string): unknown {
  return node === undefined
    ? undefined
    : (node as AstNode & Record<string, unknown>)[name];
}

function child(node: AstNode | undefined, name: string): AstNode | undefined {
  const value = field(node, name);
  return isAstNode(value) ? value : undefined;
}

function children(node: AstNode | undefined, name: string): AstNode[] {
  const value = field(node, name);
  return Array.isArray(value) ? value.filter(isAstNode) : [];
}

function propertyName(node: AstNode): string | undefined {
  const property = child(node, "property");
  if (property === undefined) return undefined;
  if (field(node, "computed") === true)
    return property.type === "Literal" && typeof property.value === "string"
      ? property.value
      : undefined;
  if (property.type === "Identifier") return property.name as string;
  return property.type === "Literal" && typeof property.value === "string"
    ? property.value
    : undefined;
}

function objectKeyName(node: AstNode): string | undefined {
  const key = child(node, "key");
  if (key === undefined) return undefined;
  if (key.type === "Identifier") return key.name as string;
  if (key.type === "Literal" && typeof key.value === "string") return key.value;
  return undefined;
}

function staticText(node: AstNode): string | undefined {
  if (node.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (node.type !== "TemplateLiteral") return undefined;
  const quasis = children(node, "quasis");
  if (children(node, "expressions").length > 0) return undefined;
  const value = field(quasis[0], "value");
  if (typeof value !== "object" || value === null) return undefined;
  const { cooked, raw } = value as { cooked?: unknown; raw?: unknown };
  if (typeof cooked === "string") return cooked;
  return typeof raw === "string" ? raw : undefined;
}

function unwrap(node: AstNode): AstNode {
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSTypeAssertion" ||
    node.type === "ParenthesizedExpression" ||
    node.type === "ChainExpression"
  ) {
    const inner = child(node, "expression") ?? child(node, "argument");
    return inner === undefined ? node : inner;
  }
  return node;
}

const moduleCache = new Map<string, readonly AstNode[]>();

function moduleBody(file: string): readonly AstNode[] | undefined {
  const cached = moduleCache.get(file);
  if (cached !== undefined) return cached;
  if (!existsSync(file)) return undefined;
  try {
    const parsed = parseSync(file, readFileSync(file, "utf8"));
    const program: unknown = parsed.program;
    if (!isAstNode(program)) return undefined;
    const body = children(program, "body");
    moduleCache.set(file, body);
    return body;
  } catch {
    return undefined;
  }
}

function moduleDeclaration(file: string, name: string): AstNode | undefined {
  const body = moduleBody(file);
  if (body === undefined) return undefined;
  for (const statement of body) {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? child(statement, "declaration")
        : statement;
    if (
      declaration?.type !== "VariableDeclaration" ||
      field(declaration, "kind") !== "const"
    )
      continue;
    for (const declarator of children(declaration, "declarations")) {
      const id = child(declarator, "id");
      if (id?.type === "Identifier" && id.name === name)
        return child(declarator, "init");
    }
  }
  return undefined;
}

function moduleValues(
  file: string,
  node: AstNode | undefined,
  seen: Set<string>,
): string[] | undefined {
  if (node === undefined) return undefined;
  const value = unwrap(node);
  const literal = staticText(value);
  if (literal !== undefined) return [literal];
  if (value.type === "ArrayExpression") {
    const result: string[] = [];
    for (const element of children(value, "elements")) {
      const target =
        element.type === "SpreadElement" ? child(element, "argument") : element;
      const inner = moduleValues(file, target, seen);
      if (inner === undefined) return undefined;
      result.push(...inner);
    }
    return result;
  }
  if (value.type === "ObjectExpression") {
    const result: string[] = [];
    for (const property of children(value, "properties")) {
      if (property.type !== "Property" && property.type !== "ObjectProperty")
        continue;
      const inner = moduleValues(file, child(property, "value"), seen);
      if (inner === undefined) return undefined;
      result.push(...inner);
    }
    return result;
  }
  if (value.type === "ConditionalExpression") {
    const consequent = moduleValues(file, child(value, "consequent"), seen);
    const alternate = moduleValues(file, child(value, "alternate"), seen);
    return consequent === undefined || alternate === undefined
      ? undefined
      : [...new Set([...consequent, ...alternate])];
  }
  if (value.type === "BinaryExpression" && field(value, "operator") === "+") {
    const left = moduleValues(file, child(value, "left"), seen);
    const right = moduleValues(file, child(value, "right"), seen);
    if (left?.length !== 1 || right?.length !== 1) return undefined;
    return [`${left[0]}${right[0]}`];
  }
  if (value.type !== "Identifier") return undefined;
  const name = value.name as string;
  const key = `${file}#${name}`;
  if (seen.has(key)) return undefined;
  seen.add(key);
  const declaration = moduleDeclaration(file, name);
  return declaration === undefined
    ? undefined
    : moduleValues(file, declaration, seen);
}

function importFile(source: string, importer: string): string | undefined {
  const resolved = resolveSource(source, importer);
  return existsSync(resolved) ? resolved : undefined;
}

function importedValues(
  binding: { readonly source: string; readonly name: string },
  importer: string,
  state: ResolveState,
): string[] | undefined {
  const file = importFile(binding.source, importer);
  if (file === undefined) return undefined;
  const key = `${file}#${binding.name}`;
  if (state.modules.has(key)) return undefined;
  state.modules.add(key);
  const declaration = moduleDeclaration(file, binding.name);
  return declaration === undefined
    ? undefined
    : moduleValues(file, declaration, state.modules);
}

function containerValues(
  context: Context,
  raw: AstNode | undefined,
  state: ResolveState,
): string[] | undefined {
  if (raw === undefined) return undefined;
  const node = unwrap(raw);
  if (node.type === "ArrayExpression")
    return resolveValues(context, node, branch(state));
  if (node.type === "ObjectExpression") {
    const values: string[] = [];
    for (const property of children(node, "properties")) {
      if (property.type !== "Property" && property.type !== "ObjectProperty")
        continue;
      const value = resolveValues(
        context,
        child(property, "value"),
        branch(state),
      );
      if (value === undefined) return undefined;
      values.push(...value);
    }
    return values;
  }
  if (node.type === "ConditionalExpression") {
    const consequent = containerValues(
      context,
      child(node, "consequent"),
      branch(state),
    );
    const alternate = containerValues(
      context,
      child(node, "alternate"),
      branch(state),
    );
    return consequent === undefined || alternate === undefined
      ? undefined
      : [...new Set([...consequent, ...alternate])];
  }
  if (node.type !== "Identifier") return undefined;
  const definition = definitionOf(context, node);
  const alias = constOf(definition);
  if (alias?.id.type === "Identifier")
    return containerValues(context, alias.init, state);
  const imported = importOf(definition);
  return imported === undefined
    ? undefined
    : importedValues(imported, context.filename, state);
}

function objectPropertyValues(
  context: Context,
  raw: AstNode | undefined,
  options: { readonly key?: string; readonly state: ResolveState },
): string[] | undefined {
  if (raw === undefined) return undefined;
  const node = unwrap(raw);
  if (node.type === "ConditionalExpression") {
    const consequent = objectPropertyValues(
      context,
      child(node, "consequent"),
      { key: options.key, state: branch(options.state) },
    );
    const alternate = objectPropertyValues(context, child(node, "alternate"), {
      key: options.key,
      state: branch(options.state),
    });
    return consequent === undefined || alternate === undefined
      ? undefined
      : [...new Set([...consequent, ...alternate])];
  }
  if (node.type === "ObjectExpression") {
    if (options.key === undefined)
      return containerValues(context, node, options.state);
    for (const property of children(node, "properties")) {
      if (property.type !== "Property" && property.type !== "ObjectProperty")
        continue;
      if (objectKeyName(property) !== options.key) continue;
      return resolveValues(
        context,
        child(property, "value"),
        branch(options.state),
      );
    }
    return undefined;
  }
  if (node.type !== "Identifier") return undefined;
  const definition = definitionOf(context, node);
  const alias = constOf(definition);
  if (alias?.id.type === "Identifier")
    return objectPropertyValues(context, alias.init, {
      key: options.key,
      state: options.state,
    });
  const imported = importOf(definition);
  if (imported === undefined) return undefined;
  const file = importFile(imported.source, context.filename);
  if (file === undefined) return undefined;
  const declaration = moduleDeclaration(file, imported.name);
  return declaration === undefined
    ? undefined
    : objectPropertyValues(context, declaration, options);
}

function functionName(fn: AstNode): string | undefined {
  if (fn.type === "FunctionDeclaration") {
    const id = child(fn, "id");
    return id?.type === "Identifier" ? (id.name as string) : undefined;
  }
  const parent = fn.parent;
  if (parent?.type === "VariableDeclarator") {
    const id = child(parent, "id");
    return id?.type === "Identifier" ? (id.name as string) : undefined;
  }
  return undefined;
}

function* allNodes(node: AstNode): Generator<AstNode> {
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (!isAstNode(item)) continue;
      yield item;
      yield* allNodes(item);
    }
  }
}

function parameterValues(
  context: Context,
  node: AstNode,
  options: { readonly definition: Definition; readonly state: ResolveState },
): string[] | undefined {
  const source = options.definition.name;
  let fn: AstNode | undefined = source?.parent ?? undefined;
  while (
    fn !== undefined &&
    fn.type !== "FunctionDeclaration" &&
    fn.type !== "FunctionExpression" &&
    fn.type !== "ArrowFunctionExpression"
  )
    fn = fn.parent ?? undefined;
  if (fn === undefined) return undefined;
  const params = children(fn, "params");
  const index = params.findIndex((param) => {
    const inner = unwrap(param);
    return inner.type === "Identifier" && inner.name === node.name;
  });
  if (index < 0) return undefined;
  const parent = fn.parent;
  if (parent?.type === "CallExpression") {
    const callee = child(parent, "callee");
    if (callee?.type === "MemberExpression") {
      const method = propertyName(callee);
      if (
        method === "map" ||
        method === "some" ||
        method === "flatMap" ||
        method === "filter" ||
        method === "forEach"
      )
        return containerValues(
          context,
          child(callee, "object"),
          branch(options.state),
        );
    }
  }
  const name = functionName(fn);
  if (name === undefined) return undefined;
  const values: string[] = [];
  const program = context.sourceCode.ast;
  if (!isAstNode(program)) return undefined;
  for (const candidate of allNodes(program)) {
    if (candidate.type !== "CallExpression") continue;
    const callee = child(candidate, "callee");
    if (callee?.type !== "Identifier" || callee.name !== name) continue;
    const argument = children(candidate, "arguments")[index];
    const resolved = resolveValues(context, argument, branch(options.state));
    if (resolved === undefined) return undefined;
    values.push(...resolved);
  }
  return values.length === 0 ? undefined : [...new Set(values)];
}

function resolveValues(
  context: Context,
  raw: AstNode | undefined,
  state: ResolveState,
): string[] | undefined {
  if (raw === undefined || state.seen.has(raw)) return undefined;
  state.seen.add(raw);
  const node = unwrap(raw);
  if (node !== raw) {
    if (state.seen.has(node)) return undefined;
    state.seen.add(node);
  }
  const literal = staticText(node);
  if (literal !== undefined) return [literal];
  if (node.type === "ConditionalExpression") {
    const consequent = resolveValues(
      context,
      child(node, "consequent"),
      branch(state),
    );
    const alternate = resolveValues(
      context,
      child(node, "alternate"),
      branch(state),
    );
    return consequent === undefined || alternate === undefined
      ? undefined
      : [...new Set([...consequent, ...alternate])];
  }
  if (node.type === "ArrayExpression") {
    const values: string[] = [];
    for (const element of children(node, "elements")) {
      const target =
        element.type === "SpreadElement" ? child(element, "argument") : element;
      const resolved = resolveValues(context, target, branch(state));
      if (resolved === undefined) return undefined;
      values.push(...resolved);
    }
    return values;
  }
  if (node.type === "BinaryExpression" && field(node, "operator") === "+") {
    const left = resolveValues(context, child(node, "left"), branch(state));
    const right = resolveValues(context, child(node, "right"), branch(state));
    if (left?.length !== 1 || right?.length !== 1) return undefined;
    return [`${left[0]}${right[0]}`];
  }
  if (node.type === "MemberExpression") {
    const property = child(node, "property");
    const computed = field(node, "computed") === true;
    const key = computed
      ? resolveValues(context, property, branch(state))
      : property?.type === "Identifier"
        ? [property.name as string]
        : undefined;
    if (key === undefined)
      return containerValues(context, child(node, "object"), branch(state));
    if (computed && key.length !== 1)
      return containerValues(context, child(node, "object"), branch(state));
    const found = objectPropertyValues(context, child(node, "object"), {
      key: key[0],
      state: branch(state),
    });
    return (
      found ?? containerValues(context, child(node, "object"), branch(state))
    );
  }
  if (node.type !== "Identifier") return undefined;
  const definition = definitionOf(context, node);
  if (definition === undefined) return undefined;
  const imported = importOf(definition);
  if (imported !== undefined)
    return importedValues(imported, context.filename, branch(state));
  const alias = constOf(definition);
  if (alias?.id.type === "Identifier")
    return resolveValues(context, alias.init, state);
  if (definition.type === "Variable") {
    const declarator = definition.node;
    if (child(declarator, "init") == null) {
      const declaration = declarator.parent;
      const loop =
        declaration?.type === "VariableDeclaration"
          ? declaration.parent
          : undefined;
      if (loop?.type === "ForOfStatement")
        return resolveValues(context, child(loop, "right"), branch(state));
    }
  }
  if (definition.type === "Parameter")
    return parameterValues(context, node, {
      definition,
      state: branch(state),
    });
  return undefined;
}

function isEnvParameter(context: Context, definition: Definition): boolean {
  if (definition.type !== "Parameter") return false;
  const name = definition.name;
  if (name === undefined) return false;
  const annotation = child(name, "typeAnnotation");
  const type = child(annotation, "typeAnnotation");
  if (type === undefined) return false;
  const text = context.sourceCode
    .getText(type as never)
    .replaceAll(/\s+/gu, " ");
  return (
    text === "ProcessEnv" ||
    text === "NodeJS.ProcessEnv" ||
    text === "Record<string, string | undefined>" ||
    text === "Readonly<Record<string, string | undefined>>"
  );
}

function isEnvObject(
  context: Context,
  raw: AstNode | undefined,
  seen = new Set<AstNode>(),
): boolean {
  if (raw === undefined || seen.has(raw)) return false;
  seen.add(raw);
  const node = unwrap(raw);
  if (node.type === "MemberExpression") {
    const object = child(node, "object");
    return (
      object?.type === "Identifier" &&
      object.name === "process" &&
      propertyName(node) === "env"
    );
  }
  if (node.type === "CallExpression") {
    const callee = child(node, "callee");
    return (
      (callee?.type === "Identifier" && callee.name === "loadEnv") ||
      (callee?.type === "MemberExpression" &&
        propertyName(callee) === "loadEnv")
    );
  }
  if (node.type !== "Identifier") return false;
  const definition = definitionOf(context, node);
  if (definition === undefined) return node.name === "env";
  if (importOf(definition)?.name === "env") return true;
  const alias = constOf(definition);
  if (alias?.id.type === "Identifier")
    return isEnvObject(context, alias.init, seen);
  const parent = definition.name?.parent;
  if (parent?.type === "AssignmentPattern")
    return isEnvObject(context, child(parent, "right"), seen);
  return isEnvParameter(context, definition);
}

function destructured(
  raw: unknown,
): { readonly node: AstNode; readonly key?: string } | undefined {
  const node = raw as AstNode;
  if (node.parent?.type !== "ObjectPattern") return undefined;
  const declarator = node.parent.parent;
  if (declarator?.type !== "VariableDeclarator") return undefined;
  const key =
    field(node, "computed") === true ? undefined : objectKeyName(node);
  return { node, key };
}

function exceptionMatches(
  filename: string,
  key: string,
  exceptions: readonly EnvReadException[],
): boolean {
  const normalized = filename.replaceAll("\\", "/");
  return exceptions.some(
    (entry) =>
      entry.key === key &&
      (normalized === entry.file || normalized.endsWith(`/${entry.file}`)),
  );
}

export const envDeclared: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Declare each env name that a TypeScript file reads in .env.schema, including names behind a constant key, and report a key that is not a constant unless it has a written exception.",
    },
    schema: [
      {
        type: "object",
        properties: {
          envSecrets: {
            type: "array",
            items: { type: "string" },
          },
          envPublic: {
            type: "array",
            items: { type: "string" },
          },
          exceptions: {
            type: "array",
            items: {
              type: "object",
              properties: {
                file: { type: "string" },
                key: { type: "string" },
                reason: { type: "string" },
              },
              required: ["file", "key", "reason"],
              additionalProperties: false,
            },
          },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      unlisted:
        "Declare {{name}} in .env.schema, with @sensitive=false when it holds no secret.",
      nonconstant:
        "Read the env name through {{key}} from a constant key, or add it to the env exception list with its reason.",
    },
  },
  create(context) {
    const options = (context.options[0] ?? {}) as EnvReadOptions;
    const declared = new Set([
      ...(options.envSecrets ?? []),
      ...(options.envPublic ?? []),
    ]);
    const exceptions = options.exceptions ?? [];
    const sourceText = (node: AstNode) =>
      context.sourceCode.getText(node as never);
    const checkNames = (
      reportNode: AstNode,
      names: readonly string[],
      expression: string,
    ) => {
      for (const name of names) {
        if (declared.has(name)) continue;
        if (exceptionMatches(context.filename, name, exceptions)) continue;
        context.report({
          node: reportNode as never,
          messageId: "unlisted",
          data: { name },
        });
      }
      if (
        names.length === 0 &&
        !exceptionMatches(context.filename, expression, exceptions)
      ) {
        context.report({
          node: reportNode as never,
          messageId: "nonconstant",
          data: { key: expression },
        });
      }
    };
    const checkRead = (raw: AstNode, expressionNode: AstNode) => {
      const expression = sourceText(expressionNode);
      const names = resolveValues(context, expressionNode, newState());
      if (names === undefined) {
        if (exceptionMatches(context.filename, expression, exceptions)) return;
        context.report({
          node: raw as never,
          messageId: "nonconstant",
          data: { key: expression },
        });
        return;
      }
      checkNames(raw, names, expression);
    };
    return {
      MemberExpression(raw: unknown) {
        const node = raw as AstNode;
        if (!isEnvObject(context, child(node, "object"))) return;
        const property = child(node, "property");
        if (property === undefined) return;
        if (field(node, "computed") === true) {
          checkRead(node, property);
          return;
        }
        const name = propertyName(node);
        if (name === undefined) {
          checkRead(node, property);
          return;
        }
        checkNames(node, [name], name);
      },
      Property(raw: unknown) {
        const found = destructured(raw);
        if (found === undefined) return;
        const node = found.node;
        const declarator = node.parent?.parent ?? undefined;
        const init = child(declarator, "init");
        if (!isEnvObject(context, init)) return;
        const key = child(node, "key");
        if (field(node, "computed") === true) {
          if (key === undefined) return;
          checkRead(node, key);
          return;
        }
        const name = found.key;
        if (name !== undefined) checkNames(node, [name], name);
      },
    };
  },
};
