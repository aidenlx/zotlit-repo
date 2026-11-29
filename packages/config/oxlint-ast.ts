import { createRequire } from "node:module";
import { dirname, resolve, sep } from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

export type Rule = Parameters<RuleTester["run"]>[1];
type Context = Parameters<NonNullable<Rule["create"]>>[0];

export function resolveSource(specifier: string, importer: string): string {
  try {
    return createRequire(importer).resolve(specifier).split(sep).join("/");
  } catch {
    return specifier.startsWith(".")
      ? resolve(dirname(importer), specifier).split(sep).join("/")
      : specifier;
  }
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

export function importedLocals(
  statement: ModuleStatement,
  isSource: (source: string) => boolean,
  imported: string,
): string[] {
  const source = statement.source?.value;
  if (
    statement.type !== "ImportDeclaration" ||
    statement.importKind === "type" ||
    typeof source !== "string" ||
    !isSource(source)
  )
    return [];
  return (statement.specifiers ?? []).flatMap((specifier) => {
    const name = specifier.imported?.name ?? specifier.imported?.value;
    const local = (specifier as { local?: AstNode }).local?.name;
    return specifier.type === "ImportSpecifier" &&
      specifier.importKind !== "type" &&
      name === imported &&
      typeof local === "string"
      ? [local]
      : [];
  });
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
      const member = (identifier as unknown as AstNode).parent;
      return member?.type === "MemberExpression" &&
        !member.computed &&
        member.object === (identifier as unknown) &&
        typeof member.property?.name === "string"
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
