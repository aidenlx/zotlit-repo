import { resolve } from "node:path";
import type { Node, SourceFile } from "typescript/ast";
import { NodeFlags, SyntaxKind } from "typescript/ast";
import type { Type, Symbol as TsSymbol } from "typescript/sync";
import { SymbolFlags } from "typescript/sync";

import type { TsProgram } from "./ts-program.ts";

export interface SecretAtSourceOptions {
  /** Files, from the check root, that may unwrap Redacted. */
  readonly allowedFiles?: readonly string[];
  /** Env names that hold a secret. */
  readonly envSecrets?: readonly string[];
  /** Env names that hold no secret, though they end in SECRET, KEY, TOKEN or PASSWORD. */
  readonly envPublic?: readonly string[];
}

export interface SecretSinkOptions {
  /** Files, from the check root, that may send a secret. */
  readonly allowedFiles?: readonly string[];
  /** Header names that carry a secret, such as authorization. */
  readonly names?: readonly string[];
  /** Methods that store or send a secret, such as setSecret. */
  readonly calls?: readonly string[];
}

export const SECRET_RULES = ["secret-at-source", "secret-sink"] as const;
export type SecretRule = (typeof SECRET_RULES)[number];

export interface Finding {
  readonly file: string;
  readonly pos: number;
  readonly line: number;
  readonly column: number;
  readonly rule: string;
  readonly message: string;
}

export const SECRET_MESSAGES = {
  wrap: "Wrap the read itself with Redacted.make, then handle a missing secret as an explicit case.",
  decode:
    "Decode this secret field with Schema.RedactedFromValue, inside Schema.optionalKey when it can be missing.",
  unwrap: "Unwrap Redacted only in the adapter that consumes the value.",
  type: "Type this secret field as Redacted.Redacted<string>.",
  setting:
    "Keep this secret in Obsidian secret storage; the setting holds only the secret name.",
  sink: "Send the secret from an adapter, or add this file to the allowedFiles of this rule in the check config.",
} as const;

const SECRET_ENV_NAME = /(?:SECRET|KEY|TOKEN|PASSWORD)$/u;
const secretField =
  /(?:secret|token|password|verifier|device_?code|api[-_]?key)$/iu;
const GLOBAL_ENV = "Env";
const CLOUDFLARE_ENV = "Cloudflare.Env";
const MODULE_FILE_ENV = /^"[^"]*"\.Env$/u;
const isWorkerEnvName = (name: string) =>
  name === GLOBAL_ENV || name === CLOUDFLARE_ENV || MODULE_FILE_ENV.test(name);
const ENV_KEEPING_UTILITIES = new Set([
  "Pick",
  "Omit",
  "Readonly",
  "Partial",
  "Required",
]);
const ENV_TYPES = new Set([
  "ProcessEnv",
  "NodeJS.ProcessEnv",
  "Record<string, string | undefined>",
  "Readonly<Record<string, string | undefined>>",
]);
const TYPE_PARENTS = new Set<SyntaxKind>([
  SyntaxKind.LiteralType,
  SyntaxKind.PropertySignature,
  SyntaxKind.MethodSignature,
]);
const FUNCTIONS = new Set<SyntaxKind>([
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ArrowFunction,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.Constructor,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
]);
const IMPORTS = new Set<SyntaxKind>([
  SyntaxKind.ImportSpecifier,
  SyntaxKind.NamespaceImport,
  SyntaxKind.ImportClause,
]);
const SHADOWING_DECLARATIONS = new Set<SyntaxKind>([
  ...IMPORTS,
  SyntaxKind.VariableDeclaration,
  SyntaxKind.Parameter,
  SyntaxKind.BindingElement,
  SyntaxKind.FunctionDeclaration,
  SyntaxKind.FunctionExpression,
  SyntaxKind.ClassDeclaration,
  SyntaxKind.ClassExpression,
  SyntaxKind.EnumDeclaration,
  SyntaxKind.ModuleDeclaration,
  SyntaxKind.InterfaceDeclaration,
  SyntaxKind.TypeAliasDeclaration,
  SyntaxKind.TypeParameter,
  SyntaxKind.ImportEqualsDeclaration,
]);
const OBJECT_MEMBERS = new Set<SyntaxKind>([
  SyntaxKind.PropertyAssignment,
  SyntaxKind.ShorthandPropertyAssignment,
  SyntaxKind.MethodDeclaration,
  SyntaxKind.GetAccessor,
  SyntaxKind.SetAccessor,
]);
interface AnyNode extends Node {
  readonly text?: string;
  readonly name?: AnyNode;
  readonly propertyName?: AnyNode;
  readonly expression?: AnyNode;
  readonly argumentExpression?: AnyNode;
  readonly arguments?: readonly AnyNode[];
  readonly initializer?: AnyNode;
  readonly type?: AnyNode;
  readonly dotDotDotToken?: Node;
  readonly modifiers?: readonly Node[];
  readonly parameters?: readonly AnyNode[];
  readonly elements?: readonly AnyNode[];
  readonly properties?: readonly AnyNode[];
  readonly body?: Node;
  readonly head?: AnyNode;
  readonly left?: AnyNode;
  readonly operatorToken?: Node;
  readonly isTypeOnly?: boolean;
  readonly phaseModifier?: SyntaxKind;
  readonly moduleSpecifier?: AnyNode;
  readonly keywordToken?: SyntaxKind;
}

const kind = (node: Node | undefined, ...kinds: SyntaxKind[]) =>
  node !== undefined && kinds.includes(node.kind);

function skipParens(node: AnyNode | undefined): AnyNode | undefined {
  let at = node;
  while (at?.kind === SyntaxKind.ParenthesizedExpression) at = at.expression;
  return at;
}

function parentAboveParens(node: AnyNode): AnyNode {
  let at: AnyNode = node.parent;
  while (at.kind === SyntaxKind.ParenthesizedExpression) at = at.parent;
  return at;
}

function staticText(node: AnyNode | undefined): string | undefined {
  return kind(
    node,
    SyntaxKind.StringLiteral,
    SyntaxKind.NoSubstitutionTemplateLiteral,
  )
    ? node!.text
    : undefined;
}

function memberName(node: AnyNode): string | undefined {
  if (node.kind === SyntaxKind.ElementAccessExpression)
    return staticText(skipParens(node.argumentExpression));
  const name = node.name;
  if (name?.kind === SyntaxKind.PrivateIdentifier) return name.text?.slice(1);
  return name?.text;
}

const isMember = (node: AnyNode | undefined) =>
  kind(
    node,
    SyntaxKind.PropertyAccessExpression,
    SyntaxKind.ElementAccessExpression,
  );

function keyName(key: AnyNode | undefined): string | undefined {
  const node =
    key?.kind === SyntaxKind.ComputedPropertyName ? key.expression : key;
  if (node?.kind === SyntaxKind.Identifier) return node.text;
  return staticText(node);
}

const memberKey = (member: AnyNode) =>
  member.kind === SyntaxKind.BindingElement
    ? (member.propertyName ?? member.name)
    : member.name;

const isAssignment = (node: AnyNode) =>
  node.kind === SyntaxKind.BinaryExpression &&
  node.operatorToken!.kind >= SyntaxKind.FirstAssignment &&
  node.operatorToken!.kind <= SyntaxKind.LastAssignment;

const isImportMetaEnv = (node: AnyNode) => {
  const object = skipParens(node.expression);
  return (
    isMember(node) &&
    memberName(node) === "env" &&
    object?.kind === SyntaxKind.MetaProperty &&
    object.keywordToken === SyntaxKind.ImportKeyword
  );
};

function walk(node: Node, visit: (node: AnyNode) => void): void {
  visit(node);
  node.forEachChild((child) => {
    walk(child, visit);
  });
}

export class Bindings {
  readonly #checker: TsProgram["checker"];
  readonly #isDefaultLibrary: TsProgram["isDefaultLibrary"];
  readonly #effectNames = new Map<number, string | undefined>();
  readonly #memberNames = new Map<string, string | undefined>();
  readonly #workerEnvSymbols = new Map<number, boolean>();
  readonly #envKeepingAliases = new Map<number, boolean>();
  constructor({
    checker,
    isDefaultLibrary,
  }: Pick<TsProgram, "checker" | "isDefaultLibrary">) {
    this.#checker = checker;
    this.#isDefaultLibrary = isDefaultLibrary;
  }

  symbol(node: AnyNode): TsSymbol | undefined {
    const parent: AnyNode = node.parent;
    if (parent.kind === SyntaxKind.ShorthandPropertyAssignment)
      return this.#checker.getShorthandAssignmentValueSymbol(parent);
    return this.#checker.getSymbolAtLocation(node);
  }

  localDeclaration(node: AnyNode): AnyNode | undefined {
    const handle = this.symbol(node)?.declarations[0];
    const found = handle?.resolve() as AnyNode | undefined;
    return found?.getSourceFile() === node.getSourceFile() ? found : undefined;
  }

  effectName(symbol: TsSymbol): string | undefined {
    if (this.#effectNames.has(symbol.id))
      return this.#effectNames.get(symbol.id);
    const target =
      (symbol.flags & SymbolFlags.Alias) !== 0
        ? this.#checker.getAliasedSymbol(symbol)
        : symbol;
    let name: string | undefined;
    if (
      (target.flags & SymbolFlags.ValueModule) !== 0 &&
      target.name.startsWith('"')
    )
      name = effectModule(target.name);
    else {
      const parent = target.getParent();
      const module = parent?.name.startsWith('"')
        ? effectModule(parent.name)
        : undefined;
      name =
        module === undefined
          ? undefined
          : [module, target.name].filter(Boolean).join(".");
    }
    this.#effectNames.set(symbol.id, name);
    return name;
  }

  isWorkerEnvMember(object: Node, key: string): boolean {
    return this.#isWorkerEnv(this.#checker.getTypeAtLocation(object), key, 0);
  }

  #isWorkerEnv(type: Type, key: string, depth: number): boolean {
    if (depth > 4) return false;
    if (type.isUnionType() || type.isIntersectionType())
      return type
        .getTypes()
        .some((part) => this.#isWorkerEnv(part, key, depth + 1));
    const symbol = type.getSymbol();
    if (symbol && this.#isWorkerEnvSymbol(symbol)) return true;
    const owner = type.getProperty(key)?.getParent();
    if (owner && this.#isWorkerEnvSymbol(owner)) return true;
    const related = [
      ...(this.#keepsEnvProperties(type) ? type.getAliasTypeArguments() : []),
      ...(type.isClassOrInterface() ? (type.getBaseTypes() ?? []) : []),
    ];
    return related.some((other) => this.#isWorkerEnv(other, key, depth + 1));
  }

  #keepsEnvProperties(type: Type): boolean {
    const alias = type.getAliasSymbol();
    if (alias === undefined) return false;
    let found = this.#envKeepingAliases.get(alias.id);
    if (found === undefined) {
      found =
        ENV_KEEPING_UTILITIES.has(alias.name) &&
        alias.declarations.length > 0 &&
        alias.declarations.every(({ path }) => this.#isDefaultLibrary(path));
      this.#envKeepingAliases.set(alias.id, found);
    }
    return found;
  }

  #isWorkerEnvSymbol(symbol: TsSymbol): boolean {
    let found = this.#workerEnvSymbols.get(symbol.id);
    if (found === undefined) {
      found =
        (symbol.flags & SymbolFlags.Interface) !== 0 &&
        isWorkerEnvName(this.#checker.getFullyQualifiedName(symbol));
      this.#workerEnvSymbols.set(symbol.id, found);
    }
    return found;
  }

  memberEffectName(namespace: TsSymbol, key: string): string | undefined {
    const cached = `${namespace.id}:${key}`;
    if (this.#memberNames.has(cached)) return this.#memberNames.get(cached);
    const name = this.#memberEffectName(namespace, key);
    this.#memberNames.set(cached, name);
    return name;
  }

  #memberEffectName(namespace: TsSymbol, key: string): string | undefined {
    const module =
      (namespace.flags & SymbolFlags.Alias) !== 0
        ? this.#checker.getAliasedSymbol(namespace)
        : namespace;
    const own = this.effectName(module);
    if (own !== undefined) return [own, key].filter(Boolean).join(".");
    const member = this.#checker.getMemberInModuleExports(module, key);
    return member ? this.effectName(member) : undefined;
  }
}

function effectModule(quoted: string): string | undefined {
  const path = quoted.slice(1, -1).replaceAll("\\", "/");
  const at = path.lastIndexOf("/node_modules/effect/");
  if (at < 0) return undefined;
  const sub = path
    .slice(at + "/node_modules/effect/".length)
    .replace(/^(?:dist|src)\//u, "")
    .replace(/(?:\.d)?\.[cm]?[jt]sx?$/u, "");
  return sub === "index" ? "" : sub;
}

interface Declaration {
  readonly node: AnyNode;
  readonly kind: "import" | "const" | "parameter" | "binding" | "other";
  readonly imported?: string;
  readonly source?: string;
}

function importDeclarationOf(node: AnyNode): AnyNode | undefined {
  let at: AnyNode | undefined = node;
  while (at !== undefined && at.kind !== SyntaxKind.ImportDeclaration)
    at = at.parent as AnyNode | undefined;
  return at;
}

function describe(node: AnyNode): Declaration {
  switch (node.kind) {
    case SyntaxKind.ImportSpecifier:
    case SyntaxKind.NamespaceImport:
    case SyntaxKind.ImportClause: {
      const statement = importDeclarationOf(node);
      const clause =
        node.kind === SyntaxKind.ImportClause
          ? node
          : node.kind === SyntaxKind.NamespaceImport
            ? (node.parent as AnyNode)
            : (node.parent.parent as AnyNode);
      const source = staticText(statement?.moduleSpecifier);
      if (
        clause.phaseModifier === SyntaxKind.TypeKeyword ||
        node.isTypeOnly === true ||
        source === undefined
      )
        return { node, kind: "other" };
      const imported =
        node.kind === SyntaxKind.NamespaceImport
          ? "*"
          : node.kind === SyntaxKind.ImportClause
            ? "default"
            : keyName(node.propertyName ?? node.name);
      return { node, kind: "import", imported, source };
    }
    case SyntaxKind.VariableDeclaration: {
      const list = node.parent;
      const isConst =
        list.kind === SyntaxKind.VariableDeclarationList &&
        (list.flags & (NodeFlags.Const | NodeFlags.Using)) ===
          (NodeFlags.Const as number);
      return {
        node,
        kind:
          isConst &&
          node.name?.kind === SyntaxKind.Identifier &&
          node.initializer
            ? "const"
            : "other",
      };
    }
    case SyntaxKind.Parameter:
      return { node, kind: "parameter" };
    case SyntaxKind.BindingElement:
      return { node, kind: "binding" };
    default:
      return { node, kind: "other" };
  }
}

function isSecretName(
  name: string,
  { envSecrets, envPublic }: SecretAtSourceOptions,
  pattern?: RegExp,
): boolean {
  if (envPublic?.includes(name) === true) return false;
  return envSecrets?.includes(name) === true || pattern?.test(name) === true;
}

/**
 * Only an import or a variable can carry an effect name, so any other
 * identifier needs no checker. A name that only an import declares names that
 * import wherever it appears, so it needs no checker either.
 */
function bindingNames(source: SourceFile): {
  effectCarrierNames: ReadonlySet<string>;
  unshadowedImports: ReadonlyMap<string, AnyNode>;
} {
  const effectCarrierNames = new Set<string>();
  const declarationCounts = new Map<string, number>();
  const imports = new Map<string, AnyNode>();
  walk(source, (node) => {
    if (
      !SHADOWING_DECLARATIONS.has(node.kind) ||
      node.name?.kind !== SyntaxKind.Identifier
    )
      return;
    const name = node.name.text!;
    declarationCounts.set(name, (declarationCounts.get(name) ?? 0) + 1);
    if (IMPORTS.has(node.kind)) {
      effectCarrierNames.add(name);
      imports.set(name, node);
    } else if (node.kind === SyntaxKind.VariableDeclaration)
      effectCarrierNames.add(name);
  });
  const unshadowedImports = new Map(
    [...imports].filter(([name]) => declarationCounts.get(name) === 1),
  );
  return { effectCarrierNames, unshadowedImports };
}

export interface SecretRules {
  readonly atSource?: SecretAtSourceOptions;
  readonly sink?: SecretSinkOptions;
}

const fileBindingsCache = new WeakMap<
  SourceFile,
  ReturnType<typeof readFileBindings>
>();

export function fileBindings(source: SourceFile, bindings: Bindings) {
  let names = fileBindingsCache.get(source);
  if (!names) {
    names = readFileBindings(source, bindings);
    fileBindingsCache.set(source, names);
  }
  return names;
}

function readFileBindings(source: SourceFile, bindings: Bindings) {
  const { effectCarrierNames, unshadowedImports } = bindingNames(source);

  const declarations = new Map<AnyNode, Declaration | undefined>();
  const definition = (node: AnyNode): Declaration | undefined => {
    if (!declarations.has(node)) {
      const found =
        unshadowedImports.get(node.text!) ?? bindings.localDeclaration(node);
      declarations.set(node, found ? describe(found) : undefined);
    }
    return declarations.get(node);
  };
  const importNames = new Map<AnyNode, string | undefined>();
  const importEffectName = (node: AnyNode) => {
    if (!importNames.has(node)) {
      const symbol = bindings.symbol(node.name!);
      importNames.set(node, symbol ? bindings.effectName(symbol) : undefined);
    }
    return importNames.get(node);
  };

  const effectName = (
    raw: AnyNode | undefined,
    seen = new Set<AnyNode>(),
  ): string | undefined => {
    const node = skipParens(raw);
    if (!node || seen.has(node)) return undefined;
    seen.add(node);
    if (isMember(node)) {
      const key = memberName(node);
      const object = skipParens(node.expression);
      if (key && object?.kind === SyntaxKind.Identifier) {
        const ns = effectCarrierNames.has(object.text!)
          ? definition(object)
          : undefined;
        if (ns?.kind === "import" && ns.imported === "*") {
          const symbol = bindings.symbol(ns.node.name!);
          return symbol ? bindings.memberEffectName(symbol, key) : undefined;
        }
      }
      const base = effectName(node.expression, seen);
      return base !== undefined && key
        ? [base, key].filter(Boolean).join(".")
        : undefined;
    }
    if (
      node.kind !== SyntaxKind.Identifier ||
      !effectCarrierNames.has(node.text!)
    )
      return undefined;
    const def = definition(node);
    if (def?.kind === "import") return importEffectName(def.node);
    return def?.kind === "const"
      ? effectName(def.node.initializer, seen)
      : undefined;
  };
  return {
    definition,
    effectName: (node: Node | undefined): string | undefined =>
      effectName(node),
  };
}

export function checkSecrets(
  source: SourceFile,
  bindings: Bindings,
  { rules, root }: { readonly rules: SecretRules; readonly root: string },
): Finding[] {
  const findings: Finding[] = [];
  const file = resolve(source.fileName);
  const report = (node: Node, rule: SecretRule, message: string) => {
    const pos = node.getStart(source);
    const { line, character } = source.getLineAndCharacterOfPosition(pos);
    findings.push({
      file,
      pos,
      line: line + 1,
      column: character + 1,
      rule,
      message,
    });
  };
  const isAllowedFile = (list: readonly string[] | undefined) =>
    (list ?? []).some((entry) => file === resolve(root, entry));

  const { definition, effectName } = fileBindings(source, bindings);

  if (rules.atSource) atSource(rules.atSource);
  if (rules.sink && !isAllowedFile(rules.sink.allowedFiles)) sink(rules.sink);
  return findings.toSorted((a, b) => a.pos - b.pos);

  function atSource(options: SecretAtSourceOptions): void {
    const mayUnwrap = isAllowedFile(options.allowedFiles);
    const hasEnvLists =
      options.envSecrets !== undefined || options.envPublic !== undefined;

    const binding = (
      raw: AnyNode | undefined,
      seen = new Set<AnyNode>(),
    ): boolean => {
      const node = skipParens(raw);
      if (!node || seen.has(node)) return false;
      seen.add(node);
      if (node.kind === SyntaxKind.Identifier) {
        const def = definition(node);
        if (def?.kind === "const") return binding(def.node.initializer, seen);
        return (
          node.text === "env" ||
          node.text === "process" ||
          (def?.kind === "import" && def.imported === "env")
        );
      }
      if (isMember(node))
        return isImportMetaEnv(node) || binding(node.expression, seen);
      return false;
    };

    const envObject = (
      raw: AnyNode | undefined,
      seen = new Set<AnyNode>(),
    ): boolean => {
      const node = skipParens(raw);
      if (!node || seen.has(node)) return false;
      seen.add(node);
      if (isMember(node)) {
        const object = skipParens(node.expression);
        return (
          isImportMetaEnv(node) ||
          (object?.kind === SyntaxKind.Identifier &&
            object.text === "process" &&
            memberName(node) === "env")
        );
      }
      if (node.kind !== SyntaxKind.Identifier) return false;
      const def = definition(node);
      if (!def) return node.text === "env";
      if (def.kind === "import" && def.imported === "env")
        return def.source !== "cloudflare:workers";
      if (def.kind === "const") return envObject(def.node.initializer, seen);
      if (
        def.kind === "parameter" &&
        def.node.name?.kind === SyntaxKind.Identifier &&
        def.node.type &&
        ENV_TYPES.has(def.node.type.getText(source).replaceAll(/\s+/gu, " "))
      )
        return true;
      return (
        (def.kind === "parameter" || def.kind === "binding") &&
        def.node.name?.kind === SyntaxKind.Identifier &&
        envObject(def.node.initializer, seen)
      );
    };

    const fieldLists = { envPublic: options.envPublic };
    const isSecretField = (name: string | undefined) =>
      name !== undefined && isSecretName(name, fieldLists, secretField);
    const readEnv = (name: string, object: AnyNode | undefined): boolean =>
      (isSecretName(name, options, SECRET_ENV_NAME) &&
        (hasEnvLists
          ? envObject(object) || binding(object)
          : binding(object))) ||
      (object !== undefined &&
        isSecretName(name, options) &&
        bindings.isWorkerEnvMember(object, name));

    const wrapped = (node: AnyNode) => {
      const call = parentAboveParens(node);
      return (
        call.kind === SyntaxKind.CallExpression &&
        skipParens(call.arguments?.[0]) === node &&
        effectName(call.expression) === "Redacted.make"
      );
    };

    const schemaName = (raw: AnyNode | undefined) => {
      const node = skipParens(raw);
      return node?.kind === SyntaxKind.CallExpression
        ? (effectName(node.expression) ?? "")
        : "";
    };
    const redactedSchema = (raw: AnyNode | undefined): boolean => {
      const node = skipParens(raw);
      if (/^Schema\.Redacted(?:FromValue)?$/u.test(schemaName(node)))
        return true;
      if (
        /^Schema\.optional(?:Key)?$/u.test(schemaName(node)) &&
        redactedSchema(node?.arguments?.[0])
      )
        return true;
      const callee = skipParens(node?.expression);
      return (
        node?.kind === SyntaxKind.CallExpression &&
        isMember(callee) &&
        /^annotate(?:Key)?$/u.test(memberName(callee!) ?? "") &&
        redactedSchema(callee!.expression)
      );
    };
    const secretFields = (raw: AnyNode | undefined) => {
      const shape = skipParens(raw);
      return shape?.kind === SyntaxKind.ObjectLiteralExpression
        ? (shape.properties ?? []).filter((field) =>
            isSecretField(keyName(memberKey(field))),
          )
        : [];
    };

    const references = (scope: AnyNode, name: AnyNode): AnyNode[] => {
      const symbol = bindings.symbol(name);
      if (!symbol) return [];
      const found: AnyNode[] = [];
      walk(scope, (node) => {
        if (
          node !== name &&
          node.kind === SyntaxKind.Identifier &&
          node.text === name.text &&
          bindings.symbol(node)?.id === symbol.id
        )
          found.push(node);
      });
      return found;
    };

    const parameters = (fn: AnyNode) => {
      if (!fn.body) return;
      for (const param of fn.parameters ?? []) {
        if (
          param.dotDotDotToken ||
          param.initializer ||
          param.modifiers?.some(({ kind: at }) => at !== SyntaxKind.Decorator)
        )
          continue;
        const name = param.name!;
        if (
          name.kind === SyntaxKind.Identifier &&
          isSecretField(name.text) &&
          param.type?.kind === SyntaxKind.StringKeyword
        )
          report(param, "secret-at-source", SECRET_MESSAGES.wrap);
        if (name.kind !== SyntaxKind.ObjectBindingPattern || param.type)
          continue;
        for (const field of name.elements ?? []) {
          if (field.dotDotDotToken || field.initializer) continue;
          const key = keyName(memberKey(field));
          const value = field.name;
          if (!isSecretField(key) || value?.kind !== SyntaxKind.Identifier)
            continue;
          if (references(fn, value).some((reference) => !wrapped(reference)))
            report(field, "secret-at-source", SECRET_MESSAGES.wrap);
        }
      }
    };

    walk(source, (node) => {
      if (FUNCTIONS.has(node.kind)) parameters(node);
      switch (node.kind) {
        case SyntaxKind.PropertySignature:
          if (
            isSecretField(keyName(node.name)) &&
            node.type?.kind === SyntaxKind.StringKeyword
          )
            report(node, "secret-at-source", SECRET_MESSAGES.type);
          return;
        case SyntaxKind.CallExpression: {
          const callee = skipParens(node.expression);
          if (
            isMember(callee) &&
            memberName(callee!) === "getSecret" &&
            !wrapped(node)
          )
            report(node, "secret-at-source", SECRET_MESSAGES.wrap);
          if (
            callee?.kind === SyntaxKind.Identifier &&
            callee.text === "settingsSlice"
          ) {
            for (const field of secretFields(node.arguments?.[0]))
              report(field, "secret-at-source", SECRET_MESSAGES.setting);
            return;
          }
          if (effectName(callee) !== "Schema.Struct") return;
          for (const field of secretFields(node.arguments?.[0])) {
            const value =
              field.kind === SyntaxKind.PropertyAssignment
                ? field.initializer
                : field.kind === SyntaxKind.ShorthandPropertyAssignment
                  ? field.name
                  : field;
            if (!redactedSchema(value))
              report(field, "secret-at-source", SECRET_MESSAGES.decode);
          }
          return;
        }
        case SyntaxKind.BindingElement: {
          const pattern = node.parent;
          const declarator = pattern.parent as AnyNode;
          if (
            pattern.kind !== SyntaxKind.ObjectBindingPattern ||
            node.dotDotDotToken
          )
            return;
          const name = keyName(memberKey(node));
          if (name === undefined) return;
          const initializer =
            declarator.kind === SyntaxKind.VariableDeclaration
              ? declarator.initializer
              : undefined;
          if (readEnv(name, initializer ?? pattern))
            report(node, "secret-at-source", SECRET_MESSAGES.wrap);
          if (
            !mayUnwrap &&
            name === "value" &&
            effectName(initializer) === "Redacted"
          )
            report(node, "secret-at-source", SECRET_MESSAGES.unwrap);
          return;
        }
        case SyntaxKind.ImportSpecifier:
          if (!mayUnwrap && effectName(node.name) === "Redacted.value")
            report(node, "secret-at-source", SECRET_MESSAGES.unwrap);
          return;
        case SyntaxKind.PropertyAccessExpression:
        case SyntaxKind.ElementAccessExpression: {
          const key = memberName(node);
          if (!mayUnwrap && effectName(node) === "Redacted.value")
            report(node, "secret-at-source", SECRET_MESSAGES.unwrap);
          if (
            key !== undefined &&
            readEnv(key, node.expression) &&
            !wrapped(node)
          )
            report(node, "secret-at-source", SECRET_MESSAGES.wrap);
          return;
        }
        default:
      }
    });
  }

  function sink(options: SecretSinkOptions): void {
    const names = new Set(options.names?.map((name) => name.toLowerCase()));
    const calls = new Set(options.calls);
    const isName = (text?: string) =>
      text !== undefined && names.has(text.toLowerCase());
    const isCall = (text?: string) => text !== undefined && calls.has(text);
    const isHeaderLine = (node: AnyNode) => {
      const text =
        node.kind === SyntaxKind.TemplateExpression
          ? node.head?.text
          : staticText(node);
      const [name, ...rest] = (text ?? "").split(":");
      return rest.length > 0 && isName(name?.trim());
    };
    const literalParent = (node: AnyNode) => {
      const parent = node.parent;
      return parent.kind === SyntaxKind.ComputedPropertyName
        ? parent.parent
        : parent;
    };

    walk(source, (node) => {
      switch (node.kind) {
        case SyntaxKind.StringLiteral:
        case SyntaxKind.NoSubstitutionTemplateLiteral:
        case SyntaxKind.TemplateExpression:
          if (
            (isName(staticText(node)) || isHeaderLine(node)) &&
            !TYPE_PARENTS.has(literalParent(node).kind)
          )
            report(node, "secret-sink", SECRET_MESSAGES.sink);
          return;
        case SyntaxKind.BindingElement:
        case SyntaxKind.PropertyAssignment:
        case SyntaxKind.ShorthandPropertyAssignment:
        case SyntaxKind.MethodDeclaration:
        case SyntaxKind.GetAccessor:
        case SyntaxKind.SetAccessor: {
          const inPattern = node.kind === SyntaxKind.BindingElement;
          if (inPattern) {
            if (
              node.parent.kind !== SyntaxKind.ObjectBindingPattern ||
              node.dotDotDotToken
            )
              return;
          } else if (
            !OBJECT_MEMBERS.has(node.kind) ||
            node.parent.kind !== SyntaxKind.ObjectLiteralExpression
          )
            return;
          const key = memberKey(node);
          if (!key) return;
          if (
            key.kind === SyntaxKind.ComputedPropertyName ||
            key.kind !== SyntaxKind.Identifier
          ) {
            const expression =
              key.kind === SyntaxKind.ComputedPropertyName
                ? key.expression
                : key;
            if (inPattern && isCall(staticText(skipParens(expression))))
              report(expression!, "secret-sink", SECRET_MESSAGES.sink);
            return;
          }
          if (isName(key.text) || (inPattern && isCall(key.text)))
            report(key, "secret-sink", SECRET_MESSAGES.sink);
          return;
        }
        case SyntaxKind.PropertyAccessExpression:
        case SyntaxKind.ElementAccessExpression: {
          const name = memberName(node);
          const parent = parentAboveParens(node);
          const assigned =
            isAssignment(parent) && skipParens(parent.left) === node;
          if (
            isCall(name) ||
            (assigned &&
              node.kind === SyntaxKind.PropertyAccessExpression &&
              isName(name))
          )
            report(node, "secret-sink", SECRET_MESSAGES.sink);
          return;
        }
        case SyntaxKind.ImportSpecifier:
          if (isCall(keyName(node.propertyName ?? node.name)))
            report(node, "secret-sink", SECRET_MESSAGES.sink);
          return;
        default:
      }
    });
  }
}
