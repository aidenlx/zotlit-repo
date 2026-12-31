import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, matchesGlob, relative, resolve, sep } from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

import type { FileZone, PackageZones } from "./runtime-zones.ts";
import { packageZones, zoneOfPath } from "./runtime-zones.ts";

export type Rule = Parameters<RuleTester["run"]>[1];
export type Context = Parameters<NonNullable<Rule["create"]>>[0];
export type OxcNode = Parameters<Context["sourceCode"]["getScope"]>[0];

export function resolveSource(specifier: string, importer: string): string {
  try {
    return createRequire(importer).resolve(specifier).split(sep).join("/");
  } catch {
    return specifier.startsWith(".")
      ? resolve(dirname(importer), specifier).split(sep).join("/")
      : specifier;
  }
}

export function findWorkspaceRoot(from: string = process.cwd()): string {
  for (let dir = resolve(from); ; dir = dirname(dir)) {
    if (existsSync(join(dir, "pnpm-workspace.yaml"))) return dir;
    if (dirname(dir) === dir) return resolve(from);
  }
}

const workspaceRoot = `${findWorkspaceRoot().split(sep).join("/")}/`;

/** The `**` of matchesGlob matches no path part that starts with a dot, so the parts above the root, such as the `.scratch` of a worktree, stay out of the match. */
export function matchesWorkspaceGlob(
  path: string,
  globs: readonly string[],
): boolean {
  const slashed = path.split(sep).join("/");
  const inWorkspace = slashed.startsWith(workspaceRoot)
    ? slashed.slice(workspaceRoot.length)
    : slashed;
  return globs.some((glob) => matchesGlob(inWorkspace, glob));
}

const packages = new Map<string, (PackageZones & { dir: string }) | null>();

function packageOf(dir: string): (PackageZones & { dir: string }) | null {
  const known = packages.get(dir);
  if (known !== undefined) return known;
  const manifest = join(dir, "package.json");
  const up = dirname(dir);
  const found = existsSync(manifest)
    ? {
        dir,
        ...packageZones(
          JSON.parse(readFileSync(manifest, "utf8")) as Parameters<
            typeof packageZones
          >[0],
        ),
      }
    : up === dir
      ? null
      : packageOf(up);
  packages.set(dir, found);
  return found;
}

export function zoneOfFile(file: string): FileZone | "none" | undefined {
  if (file.includes(`${sep}node_modules${sep}`)) return undefined;
  const pkg = packageOf(dirname(file));
  return pkg
    ? zoneOfPath(pkg, relative(pkg.dir, file).split(sep).join("/"))
    : undefined;
}

const TEST_FILE = /\.test(?=\.[cm]?tsx?$)/u;

export function subjectOf(filename: string): string {
  return filename.split(sep).join("/").replace(TEST_FILE, "");
}

export interface AstNode {
  readonly type: string;
  readonly parent?: AstNode | null;
  readonly name?: unknown;
  readonly value?: unknown;
  readonly computed?: boolean;
  readonly generator?: boolean;
  readonly kind?: string;
  readonly object?: AstNode;
  readonly property?: AstNode;
  readonly callee?: AstNode;
  readonly arguments?: readonly AstNode[];
  readonly superClass?: AstNode | null;
}

export function isAstNode(value: unknown): value is AstNode {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string"
  );
}

export function isMemberOf(
  node: AstNode | undefined,
  objects: ReadonlySet<string>,
  name: (property: string) => boolean,
): boolean {
  return (
    node?.type === "MemberExpression" &&
    !node.computed &&
    node.object?.type === "Identifier" &&
    objects.has(node.object.name as string) &&
    node.property?.type === "Identifier" &&
    typeof node.property.name === "string" &&
    name(node.property.name)
  );
}

/** The objects through which code reads a global of the page. */
export const WINDOW_OBJECTS: ReadonlySet<string> = new Set([
  "window",
  "activeWindow",
  "globalThis",
  "self",
]);

/** Whether `node` reads the member `name` of a window object, as `activeWindow.sleep` or `window["sleep"]`. */
export function isWindowMember(
  node: AstNode | undefined,
  name: string,
): boolean {
  if (
    node?.type !== "MemberExpression" ||
    node.object?.type !== "Identifier" ||
    !WINDOW_OBJECTS.has(node.object.name as string)
  )
    return false;
  const { property } = node;
  return node.computed
    ? property?.type === "Literal" && property.value === name
    : property?.type === "Identifier" && property.name === name;
}

export interface Definition {
  readonly type: string;
  readonly name?: AstNode;
  readonly node: AstNode & {
    readonly id?: AstNode;
    readonly init?: AstNode | null;
    readonly importKind?: string;
    readonly imported?: AstNode;
  };
  readonly parent?: (AstNode & ModuleStatement) | null;
}

function isDefinition(value: unknown): value is Definition {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    typeof value.type === "string" &&
    "node" in value &&
    isAstNode(value.node)
  );
}

export function definitionOf(
  context: Context,
  node: AstNode,
): Definition | undefined {
  for (
    let scope = context.sourceCode.getScope(node as never);
    scope != null;
    scope = scope.upper!
  ) {
    const variable = scope.set.get(node.name as string);
    if (variable) {
      const definition: unknown = variable.defs[0];
      return isDefinition(definition) ? definition : undefined;
    }
  }
  return undefined;
}

export function importOf(
  definition: Definition | undefined,
): { readonly source: string; readonly name: string } | undefined {
  const source = definition?.parent?.source?.value;
  if (
    definition?.type !== "ImportBinding" ||
    definition.parent?.importKind === "type" ||
    definition.node.importKind === "type" ||
    typeof source !== "string"
  )
    return undefined;
  const { node } = definition;
  if (node.type === "ImportNamespaceSpecifier") return { source, name: "*" };
  const name =
    node.type === "ImportDefaultSpecifier"
      ? "default"
      : (node.imported?.name ?? node.imported?.value);
  return typeof name === "string" ? { source, name } : undefined;
}

export function isWorkerEnvImport(definition: Definition | undefined): boolean {
  const imported = importOf(definition);
  return imported?.name === "env" && imported.source === "cloudflare:workers";
}

export function constOf(
  definition: Definition | undefined,
): { readonly id: AstNode; readonly init: AstNode } | undefined {
  const { id, init } = definition?.node ?? {};
  return definition?.type === "Variable" &&
    definition.parent?.kind === "const" &&
    id &&
    init
    ? { id, init }
    : undefined;
}

export function isEnvParameter(
  context: Context,
  definition: Definition,
): boolean {
  if (definition.type !== "Parameter") return false;
  const name = definition.name;
  if (name === undefined) return false;
  const parameter =
    name.type === "AssignmentPattern"
      ? ((name as AstNode & { left?: AstNode }).left ?? name)
      : name;
  const type = (
    parameter as AstNode & {
      typeAnnotation?: { typeAnnotation?: AstNode };
    }
  ).typeAnnotation?.typeAnnotation;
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

export function declaredName(
  context: Context,
  node: AstNode | undefined,
  seen = new Set<AstNode>(),
): string | undefined {
  if (node?.type !== "Identifier" || seen.has(node)) return undefined;
  seen.add(node);
  const definition = definitionOf(context, node);
  const alias = constOf(definition);
  if (alias?.id.type === "Identifier" && alias.init.type === "Identifier")
    return declaredName(context, alias.init, seen);
  const imported = importOf(definition)?.name;
  return imported && imported !== "*" && imported !== "default"
    ? imported
    : (node.name as string);
}

export interface ModuleStatement extends AstNode {
  readonly importKind?: string;
  readonly source?: {
    readonly value?: unknown;
  };
  readonly specifiers?: readonly (AstNode & {
    readonly imported?: AstNode;
    readonly importKind?: string;
  })[];
}

export interface ModuleProgram extends AstNode {
  readonly body?: readonly ModuleStatement[];
}

export function hasSource(node: ModuleStatement): boolean {
  return (
    node.type === "ImportDeclaration" ||
    node.type === "ExportNamedDeclaration" ||
    node.type === "ExportAllDeclaration"
  );
}

const EFFECT_HELPER_MODULE = /\/src\/(?:worker\/)?effect-[^/]+$/u;
const BRIDGE_MODULE = "/plugin-kernel/src/effect-bridge.ts";
const LOG_MODULE = "/plugin-kernel/src/effect-log.ts";
const WRAPPER_MODULE = "/plugin-kernel/src/effect.ts";

export function isEffectEntry(source: string, importer: string): boolean {
  return (
    source === "effect" ||
    resolveSource(source, importer).endsWith(WRAPPER_MODULE)
  );
}

const EFFECT_MODULES = new Set(["Effect", "Layer", "Stream"]);

export function effectModule(
  context: Context,
  node: AstNode | undefined,
): string | undefined {
  if (node?.type !== "Identifier") return undefined;
  const imported = importOf(definitionOf(context, node));
  if (!imported) return undefined;
  const submodule = imported.source.startsWith("effect/")
    ? imported.source.slice("effect/".length)
    : undefined;
  const name = imported.name === "*" && submodule ? submodule : imported.name;
  return (imported.source === "effect" ||
    submodule !== undefined ||
    isEffectEntry(imported.source, context.filename)) &&
    EFFECT_MODULES.has(name)
    ? name
    : undefined;
}

export function effectMemberOf(
  context: Context,
  node: AstNode,
  members: ReadonlySet<string>,
): boolean {
  return (
    node.type === "MemberExpression" &&
    !node.computed &&
    node.property?.type === "Identifier" &&
    members.has(node.property.name as string) &&
    effectModule(context, node.object) !== undefined
  );
}

function isEffectModule(source: string, path: string): boolean {
  return (
    source === "effect" ||
    source.startsWith("effect/") ||
    path.endsWith(WRAPPER_MODULE) ||
    EFFECT_HELPER_MODULE.test(path)
  );
}

function isBridgeType(statement: ModuleStatement, path: string): boolean {
  return (
    statement.type === "ImportDeclaration" &&
    statement.importKind === "type" &&
    path.endsWith(BRIDGE_MODULE)
  );
}

export function importsEffect(
  statements: readonly ModuleStatement[],
  importer: string,
): boolean {
  return statements.some((statement) => {
    if (!hasSource(statement)) return false;
    const source = statement.source?.value;
    if (typeof source !== "string") return false;
    const path = resolveSource(source, importer);
    return isEffectModule(source, path) && !isBridgeType(statement, path);
  });
}

const LOGGING_NAMES = new Set([
  "Effect",
  "logServices",
  "withLogCategory",
  "logLevelEnabled",
]);

const LOGGING_EFFECT_MEMBER =
  /^(?:log(?:Trace|Debug|Info|Warning|Error|Fatal|WithLevel)?|annotateLogs|withLogSpan|runSyncWith)$/u;

function isLoggingSource(source: string, path: string): boolean {
  return source === "effect" || path.endsWith(LOG_MODULE);
}

function importsOnlyLogging(
  statements: readonly ModuleStatement[],
  importer: string,
): boolean {
  return statements.every((statement) => {
    if (!hasSource(statement)) return true;
    const source = statement.source?.value;
    if (typeof source !== "string") return true;
    const path = resolveSource(source, importer);
    if (!isEffectModule(source, path) || isBridgeType(statement, path))
      return true;
    return (
      statement.type === "ImportDeclaration" &&
      statement.importKind !== "type" &&
      isLoggingSource(source, path) &&
      (statement.specifiers ?? []).every(
        (specifier) =>
          specifier.type === "ImportSpecifier" &&
          LOGGING_NAMES.has(specifier.imported?.name as string),
      )
    );
  });
}

function effectMembers(
  statements: readonly ModuleStatement[],
  context: Context,
): string[] {
  return statements
    .flatMap((statement) =>
      statement.type === "ImportDeclaration"
        ? (statement.specifiers ?? [])
        : [],
    )
    .filter(
      (specifier) =>
        specifier.type === "ImportSpecifier" &&
        specifier.imported?.name === "Effect",
    )
    .flatMap((specifier) =>
      context.sourceCode.scopeManager.getDeclaredVariables(specifier as never),
    )
    .flatMap((variable) => variable.references)
    .flatMap(({ identifier }) => {
      const member = identifier.parent;
      return member.type === "MemberExpression" &&
        !member.computed &&
        member.object === identifier
        ? [member.property.name]
        : [];
    });
}

export function isEffectCode(
  statements: readonly ModuleStatement[],
  context: Context,
): boolean {
  if (!importsEffect(statements, context.filename)) return false;
  if (!importsOnlyLogging(statements, context.filename)) return true;
  const members = effectMembers(statements, context);
  return (
    members.length === 0 ||
    members.some((member) => !LOGGING_EFFECT_MEMBER.test(member))
  );
}
