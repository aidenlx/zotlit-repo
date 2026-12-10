import type { ESTree } from "vite";

type Node = ESTree.Node;
export type Operand = ESTree.Expression | ESTree.Super | ESTree.Argument;
type Pattern = Node | null;

export interface Binding {
  readonly name: string;
  readonly init?: ESTree.Expression | null;
}

export type Resolve = (name: string) => Binding | undefined;

const FUNCTIONS = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

export const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as { type?: unknown }).type === "string";

const childrenOf = (node: Node) =>
  Object.values(node).flatMap((value: unknown) =>
    (Array.isArray(value) ? value : [value]).filter(isNode),
  );

export function patternNames(pattern: Pattern | undefined): string[] {
  switch (pattern?.type) {
    case "Identifier":
      return [pattern.name];
    case "ObjectPattern":
      return pattern.properties.flatMap((property) =>
        patternNames(
          property.type === "RestElement" ? property.argument : property.value,
        ),
      );
    case "ArrayPattern":
      return pattern.elements.flatMap((element) => patternNames(element));
    case "AssignmentPattern":
      return patternNames(pattern.left);
    case "RestElement":
      return patternNames(pattern.argument);
    default:
      return [];
  }
}

function declare(
  scope: Map<string, Binding>,
  declaration: ESTree.VariableDeclaration,
) {
  for (const { id, init } of declaration.declarations)
    for (const name of patternNames(id))
      scope.set(
        name,
        id.type === "Identifier" ? { name, init: init ?? null } : { name },
      );
}

function lexical(scope: Map<string, Binding>, statements: readonly Node[]) {
  for (const statement of statements) {
    const node =
      (statement.type === "ExportNamedDeclaration" ||
        statement.type === "ExportDefaultDeclaration") &&
      isNode(statement.declaration)
        ? statement.declaration
        : statement;
    if (node.type === "VariableDeclaration" && node.kind !== "var")
      declare(scope, node);
    else if (
      (node.type === "FunctionDeclaration" ||
        node.type === "ClassDeclaration") &&
      node.id
    )
      scope.set(node.id.name, { name: node.id.name });
    else if (node.type === "ImportDeclaration")
      for (const { local } of node.specifiers)
        scope.set(local.name, { name: local.name });
  }
}

function hoisted(scope: Map<string, Binding>, node: Node) {
  for (const child of childrenOf(node)) {
    if (FUNCTIONS.has(child.type)) continue;
    if (child.type === "VariableDeclaration" && child.kind === "var")
      declare(scope, child);
    hoisted(scope, child);
  }
}

function bindingsOf(node: Node): Map<string, Binding> {
  const scope = new Map<string, Binding>();
  const names = (pattern: Pattern | undefined) => {
    for (const name of patternNames(pattern)) scope.set(name, { name });
  };
  switch (node.type) {
    case "Program":
      lexical(scope, node.body);
      hoisted(scope, node);
      break;
    case "FunctionDeclaration":
    case "FunctionExpression":
    case "ArrowFunctionExpression":
      if (node.type === "FunctionExpression") names(node.id);
      for (const param of node.params) names(param);
      if (node.body) hoisted(scope, node.body);
      break;
    case "BlockStatement":
    case "StaticBlock":
      lexical(scope, node.body);
      break;
    case "SwitchStatement":
      lexical(
        scope,
        node.cases.flatMap((each) => each.consequent),
      );
      break;
    case "CatchClause":
      names(node.param);
      break;
    case "ForStatement":
    case "ForInStatement":
    case "ForOfStatement": {
      const head = node.type === "ForStatement" ? node.init : node.left;
      if (head?.type === "VariableDeclaration" && head.kind !== "var")
        declare(scope, head);
      break;
    }
    case "ClassExpression":
      names(node.id);
      break;
    default:
      break;
  }
  return scope;
}

export interface Step {
  readonly node: Node;
  readonly parent: Node | undefined;
  readonly key: string;
  readonly inFunction: boolean;
  readonly path: readonly Node[];
  readonly resolve: Resolve;
}

export function walkScopes(
  program: ESTree.Program,
  enter: (step: Step) => void,
) {
  const scopes = new WeakMap<Node, Map<string, Binding>>();
  const ancestors: Node[] = [];
  let functions = 0;
  const resolve: Resolve = (name) => {
    for (let index = ancestors.length - 1; index >= 0; index--) {
      const node = ancestors[index]!;
      let scope = scopes.get(node);
      if (!scope) scopes.set(node, (scope = bindingsOf(node)));
      const binding = scope.get(name);
      if (binding) return binding;
    }
    return undefined;
  };
  const visit = (node: Node, parent: Node | undefined, key: string) => {
    ancestors.push(node);
    const isFunction = FUNCTIONS.has(node.type);
    if (isFunction) functions++;
    enter({
      node,
      parent,
      key,
      inFunction: functions > 0,
      path: ancestors,
      resolve,
    });
    for (const [childKey, value] of Object.entries(node))
      for (const child of Array.isArray(value) ? value : [value])
        if (isNode(child)) visit(child, node, childKey);
    if (isFunction) functions--;
    ancestors.pop();
  };
  visit(program, undefined, "");
}

export const GLOBAL_SCOPES = new Set(["globalThis", "self"]);

export const literalOf = (node: Operand | undefined) =>
  node?.type === "Literal" && typeof node.value === "string"
    ? node.value
    : node?.type === "TemplateLiteral" && node.expressions.length === 0
      ? (node.quasis[0]!.value.cooked ?? undefined)
      : undefined;

export function nameOf(callee: Operand): string | undefined {
  if (callee.type === "Identifier") return callee.name;
  if (callee.type !== "MemberExpression") return undefined;
  if (callee.computed) return literalOf(callee.property);
  return callee.property.type === "Identifier"
    ? callee.property.name
    : undefined;
}

export const isGlobalRequire = (callee: Operand) =>
  callee.type === "Identifier"
    ? callee.name === "require"
    : callee.type === "MemberExpression" &&
      callee.object.type === "Identifier" &&
      GLOBAL_SCOPES.has(callee.object.name) &&
      nameOf(callee) === "require";

/** The API that a node names by its path from the global scope: `RegExp.escape` and `globalThis.RegExp.escape` give "RegExp.escape". */
export function apiOf(
  node: Node,
  resolve: Resolve = () => undefined,
): string | undefined {
  if (node.type === "Identifier") {
    if (resolve(node.name)) return undefined;
    return GLOBAL_SCOPES.has(node.name) ? "" : node.name;
  }
  if (node.type !== "MemberExpression") return undefined;
  const owner = apiOf(node.object, resolve);
  const name = nameOf(node);
  if (owner === undefined || name === undefined) return undefined;
  return owner === "" ? name : `${owner}.${name}`;
}

const NAME_KEYS: Readonly<Record<string, readonly string[]>> = {
  MemberExpression: ["property"],
  Property: ["key"],
  MethodDefinition: ["key"],
  PropertyDefinition: ["key"],
  AccessorProperty: ["key"],
  LabeledStatement: ["label"],
  BreakStatement: ["label"],
  ContinueStatement: ["label"],
  ImportSpecifier: ["imported"],
  ExportSpecifier: ["exported"],
  ExportAllDeclaration: ["exported"],
  MetaProperty: ["meta", "property"],
  ImportAttribute: ["key"],
};

export const isReference = (parent: ESTree.Node | undefined, key: string) =>
  !parent ||
  !NAME_KEYS[parent.type]?.includes(key) ||
  ("computed" in parent && parent.computed === true);

const mentionsTypeof = (node: unknown, api: string): boolean =>
  isNode(node)
    ? (node.type === "UnaryExpression" &&
        node.operator === "typeof" &&
        apiOf(node.argument) === api) ||
      Object.values(node).some((value: unknown) =>
        Array.isArray(value)
          ? value.some((item) => mentionsTypeof(item, api))
          : mentionsTypeof(value, api),
      )
    : false;

export function isGuardedByTypeof(path: readonly Node[], api: string) {
  for (let index = path.length - 2; index >= 0; index--) {
    const parent = path[index]!;
    const child = path[index + 1]!;
    const guard =
      parent.type === "LogicalExpression" && child === parent.right
        ? parent.left
        : (parent.type === "ConditionalExpression" ||
              parent.type === "IfStatement") &&
            child !== parent.test
          ? parent.test
          : undefined;
    if (guard && mentionsTypeof(guard, api)) return true;
  }
  return false;
}
