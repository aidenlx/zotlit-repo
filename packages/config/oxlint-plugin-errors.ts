import type { AstNode, Context, Rule } from "./oxlint-ast.ts";
import {
  declaredName,
  definitionOf,
  importOf,
  isAstNode,
  isEffectEntry,
} from "./oxlint-ast.ts";

const COMPARISONS = new Set(["===", "!==", "==", "!="]);
const STRING_TESTS = new Set([
  "includes",
  "startsWith",
  "endsWith",
  "match",
  "search",
  "indexOf",
]);
const ARGUMENT_TESTS = new Set(["test", "exec", "includes"]);
const TRANSFORMS = new Set([
  "toLowerCase",
  "toUpperCase",
  "trim",
  "trimStart",
  "trimEnd",
  "normalize",
  "toString",
]);

interface MessageNode extends AstNode {
  readonly parent?: MessageNode | null;
  readonly operator?: string;
  readonly discriminant?: AstNode;
  readonly expression?: MessageNode;
  readonly test?: MessageNode;
  readonly consequent?: MessageNode;
  readonly alternate?: MessageNode;
  readonly left?: MessageNode;
  readonly right?: MessageNode;
  readonly id?: MessageNode;
  readonly init?: MessageNode | null;
  readonly key?: MessageNode;
}

function isMessage(node: AstNode | null | undefined): boolean {
  return (
    node?.type === "MemberExpression" &&
    !node.computed &&
    node.property?.type === "Identifier" &&
    node.property.name === "message"
  );
}

function yieldsMessage(node: MessageNode | null | undefined): boolean {
  if (!node) return false;
  if (
    node.type === "ChainExpression" ||
    node.type === "TSAsExpression" ||
    node.type === "TSNonNullExpression"
  )
    return yieldsMessage(node.expression);
  if (node.type === "ConditionalExpression")
    return yieldsMessage(node.consequent) || yieldsMessage(node.alternate);
  if (node.type === "LogicalExpression")
    return yieldsMessage(node.left) || yieldsMessage(node.right);
  return isMessage(node);
}

function isNullish(node: AstNode | undefined): boolean {
  return (
    (node?.type === "Literal" && node.value === null) ||
    (node?.type === "Identifier" && node.name === "undefined")
  );
}

function isBinding(node: MessageNode): boolean {
  let pattern = node.parent;
  while (
    pattern?.type === "ObjectPattern" ||
    pattern?.type === "ArrayPattern" ||
    pattern?.type === "AssignmentPattern" ||
    pattern?.type === "Property"
  )
    pattern = pattern.parent;
  return (
    pattern?.type === "VariableDeclarator" || pattern?.type === "CatchClause"
  );
}

function outer(node: MessageNode): MessageNode {
  return node.parent?.type === "ChainExpression" ? node.parent : node;
}

function aliasName(node: MessageNode): MessageNode | undefined {
  if (node.type === "AssignmentExpression")
    return node.operator === "=" &&
      node.left?.type === "Identifier" &&
      yieldsMessage(node.right)
      ? node.left
      : undefined;
  if (node.type === "VariableDeclarator")
    return node.id?.type === "Identifier" && yieldsMessage(node.init)
      ? node.id
      : undefined;
  if (
    node.parent?.type !== "ObjectPattern" ||
    node.computed ||
    node.key?.type !== "Identifier" ||
    node.key.name !== "message" ||
    !isBinding(node)
  )
    return undefined;
  const value = (node as { value?: MessageNode }).value;
  const name = value?.type === "AssignmentPattern" ? value.left : value;
  return name?.type === "Identifier" ? name : undefined;
}

export const noMessageMatch: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Decide a failure by its tag or class, not its message.",
    },
    messages: {
      messageMatch:
        "Test the error's tag, class or `code`, not its `.message`; a capability tag decides an expected Obsidian outcome as a tagged error (policies/events.md, Expected outcomes).",
    },
    schema: [],
  },
  create(context) {
    const report = (node: AstNode) =>
      context.report({ node: node as never, messageId: "messageMatch" });
    const check = (self: MessageNode) => {
      const parent = self.parent;
      if (!parent) return;
      if (
        parent.type === "BinaryExpression" &&
        COMPARISONS.has(parent.operator ?? "") &&
        !isNullish(parent.left === self ? parent.right : parent.left)
      )
        return report(parent);
      if (parent.type === "SwitchStatement" && parent.discriminant === self)
        return report(self);
      if (
        parent.type === "MemberExpression" &&
        parent.object === self &&
        parent.property?.type === "Identifier" &&
        STRING_TESTS.has(parent.property.name as string)
      ) {
        const call = outer(parent).parent;
        if (call?.type === "CallExpression") return report(call);
      }
      if (
        parent.type === "MemberExpression" &&
        parent.object === self &&
        parent.property?.type === "Identifier" &&
        TRANSFORMS.has(parent.property.name as string)
      ) {
        const call = outer(parent).parent;
        if (call?.type === "CallExpression") return check(outer(call));
      }
      if (
        parent.type === "CallExpression" &&
        parent.arguments?.[0] === self &&
        parent.callee?.type === "MemberExpression" &&
        parent.callee.property?.type === "Identifier" &&
        ARGUMENT_TESTS.has(parent.callee.property.name as string)
      )
        return report(parent);
    };
    const alias = (node: unknown) => {
      const name = aliasName(node as MessageNode);
      if (typeof name?.name !== "string") return;
      for (
        let scope = context.sourceCode.getScope(name as never);
        scope != null;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(name.name);
        if (!variable) continue;
        for (const reference of variable.references) {
          const identifier: unknown = reference.identifier;
          if (identifier !== name && isAstNode(identifier)) check(identifier);
        }
        break;
      }
    };
    return {
      MemberExpression(node) {
        const member: unknown = node;
        if (isAstNode(member) && isMessage(member)) check(outer(member));
      },
      VariableDeclarator: alias,
      AssignmentExpression: alias,
      Property: alias,
    };
  },
};

const EFFECT_MODULES = new Set(["Effect", "Layer", "Stream"]);

function effectModule(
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

function effectMemberOf(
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

const DIE_MEMBERS = new Set(["die", "dieMessage"]);
const OR_DIE_MEMBERS = new Set(["orDie", "orDieWith"]);

export const noEffectDie: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow Effect.die and Effect.dieMessage, which turn a failure into a defect.",
    },
    messages: {
      effectDie:
        "Fail with a failure the contract declares (a Schema.TaggedError in the error channel); for a failure that cannot happen, pipe the Effect through cannotFail(reason) from @zotlit/shared/cannot-fail (apps/obsidian/policies/services.md, Failures).",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (effectMemberOf(context, node, DIE_MEMBERS))
          context.report({ node: node, messageId: "effectDie" });
      },
    };
  },
};

export const noEffectOrDie: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow orDie and orDieWith, which turn every typed failure into a defect.",
    },
    messages: {
      effectOrDie:
        "Map the failure with Effect.mapError into a failure the contract declares, or narrow the producer's error channel; for a failure that cannot happen, use cannotFail(reason) from @zotlit/shared/cannot-fail (apps/obsidian/policies/services.md, Failures).",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        if (effectMemberOf(context, node, OR_DIE_MEMBERS))
          context.report({ node: node, messageId: "effectOrDie" });
      },
    };
  },
};

interface FunctionNode extends AstNode {
  readonly parent?: FunctionNode | null;
  readonly arguments?: readonly FunctionNode[];
  readonly callee?: FunctionNode;
  readonly value?: FunctionNode;
}

const FUNCTIONS = new Set([
  "FunctionExpression",
  "FunctionDeclaration",
  "ArrowFunctionExpression",
]);
const GENERATOR_ENTRIES = new Set(["gen", "fn", "fnUntraced"]);
const CATCHING_MEMBERS = new Set(["try", "tryPromise"]);

function calleeMember(
  context: Context,
  callee: FunctionNode | undefined,
): string | undefined {
  return callee?.type === "MemberExpression" &&
    !callee.computed &&
    callee.property?.type === "Identifier" &&
    effectModule(context, callee.object) !== undefined
    ? (callee.property.name as string)
    : undefined;
}

function isEffectCode(context: Context, fn: FunctionNode): boolean {
  const parent = fn.parent;
  if (parent?.type === "CallExpression" && parent.arguments?.includes(fn)) {
    const callee = parent.callee;
    if (fn.generator) {
      const entry = callee?.type === "CallExpression" ? callee.callee : callee;
      const member = calleeMember(context, entry);
      return member !== undefined && GENERATOR_ENTRIES.has(member);
    }
    const member = calleeMember(context, callee);
    return member !== undefined && !CATCHING_MEMBERS.has(member);
  }
  if (
    parent?.type === "Property" &&
    parent.value === fn &&
    parent.parent?.type === "ObjectExpression" &&
    !fn.generator
  ) {
    const call = parent.parent.parent;
    if (call?.type !== "CallExpression") return false;
    if (!call.arguments?.includes(parent.parent)) return false;
    const member = calleeMember(context, call.callee);
    return member !== undefined && !CATCHING_MEMBERS.has(member);
  }
  return false;
}

export const noThrowInEffect: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow throw inside an Effect generator or an Effect callback, where it becomes a defect.",
    },
    messages: {
      effectThrow:
        "Fail with `yield* new MyError(...)` or Effect.fail and a Schema.TaggedError that the contract declares; for a case that cannot happen, fail and pipe through cannotFail(reason) from @zotlit/shared/cannot-fail. Wrap a throwing API in Effect.try, whose catch maps the throw (apps/obsidian/policies/services.md, Failures).",
    },
    schema: [],
  },
  create(context) {
    return {
      ThrowStatement(node) {
        for (
          let current = (node as FunctionNode).parent;
          current;
          current = current.parent
        ) {
          if (!FUNCTIONS.has(current.type)) continue;
          if (isEffectCode(context, current))
            context.report({ node: node, messageId: "effectThrow" });
          return;
        }
      },
    };
  },
};

const EXISTENCE_CHECKS = new Set([
  "exists",
  "existsSync",
  "access",
  "accessSync",
  "stat",
  "statSync",
  "lstat",
  "lstatSync",
]);
const FILE_OPERATIONS = new Set([
  "readFile",
  "readFileSync",
  "readFileString",
  "read",
  "readBinary",
  "cachedRead",
  "readdir",
  "readdirSync",
  "readDirectory",
  "writeFile",
  "writeFileSync",
  "writeFileString",
  "write",
  "writeBinary",
  "append",
  "appendFile",
  "appendFileSync",
  "appendBinary",
  "create",
  "createBinary",
  "createFolder",
  "modify",
  "modifyBinary",
  "process",
  "mkdir",
  "mkdirSync",
  "makeDirectory",
  "rename",
  "renameSync",
  "copy",
  "copyFile",
  "copyFileSync",
  "cp",
  "cpSync",
  "open",
  "openSync",
  "rm",
  "rmSync",
  "rmdir",
  "rmdirSync",
  "remove",
  "unlink",
  "unlinkSync",
  "trash",
  "trashLocal",
  "trashSystem",
  "delete",
  "symlink",
  "symlinkSync",
  "truncate",
  "createReadStream",
  "createWriteStream",
]);
const PASS_THROUGH = new Set([
  "AwaitExpression",
  "YieldExpression",
  "UnaryExpression",
  "ParenthesizedExpression",
  "TSNonNullExpression",
  "TSAsExpression",
  "ChainExpression",
  "BinaryExpression",
  "LogicalExpression",
]);
const EFFECT_BRANCHERS = new Set([
  "flatMap",
  "if",
  "andThen",
  "filterOrFail",
  "filterOrElse",
  "pipe",
]);
/** Namespaces whose functions pass a value on, so a check that goes in still decides what comes out. */
const VALUE_NAMESPACES = new Set([
  "Effect",
  "Option",
  "Exit",
  "Result",
  "Either",
  "Predicate",
]);
const FS_MODULES = new Set([
  "fs",
  "node:fs",
  "fs/promises",
  "node:fs/promises",
]);
/** Receivers named as a file system: `fs` (Node or Effect's `FileSystem`) and `adapter` (a vault adapter). Other names are not checked. */
const FS_RECEIVERS = new Set(["fs", "adapter"]);

interface FlowNode extends AstNode {
  readonly test?: FlowNode;
  readonly consequent?: FlowNode;
  readonly alternate?: FlowNode | null;
  readonly left?: FlowNode;
  readonly right?: FlowNode;
  readonly body?: FlowNode | readonly FlowNode[];
  readonly init?: FlowNode | null;
  readonly id?: FlowNode;
  readonly key?: FlowNode;
  readonly argument?: FlowNode | null;
  readonly parent?: FlowNode | null;
  readonly arguments?: readonly FlowNode[];
  readonly callee?: FlowNode;
  readonly object?: FlowNode;
  readonly property?: FlowNode;
}

function flowChildren(node: FlowNode): FlowNode[] {
  const found: FlowNode[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (key === "parent") continue;
    if (Array.isArray(value)) {
      for (const item of value) if (isAstNode(item)) found.push(item);
    } else if (isAstNode(value)) found.push(value);
  }
  return found;
}

function someDescendant(
  node: FlowNode | null | undefined,
  test: (node: FlowNode) => boolean,
): boolean {
  if (!node) return false;
  return (
    test(node) ||
    flowChildren(node).some((child) => someDescendant(child, test))
  );
}

function propertyName(member: FlowNode): string | undefined {
  const { property } = member;
  if (!member.computed && property?.type === "Identifier")
    return property.name as string;
  if (
    member.computed &&
    property?.type === "Literal" &&
    typeof property.value === "string"
  )
    return property.value;
  return undefined;
}

/** The called function's name, through an import rename or a const alias. A bare call counts only when its name is an import of `node:fs`. */
function calledName(context: Context, call: FlowNode): string | undefined {
  const callee = call.callee;
  if (callee?.type === "Identifier") return declaredName(context, callee);
  if (callee?.type === "MemberExpression") return propertyName(callee);
  return undefined;
}

function importsFileSystem(context: Context, name: FlowNode): boolean {
  const source = importOf(definitionOf(context, name))?.source;
  return source !== undefined && FS_MODULES.has(source);
}

function isFileSystem(context: Context, receiver: FlowNode): boolean {
  if (receiver.type === "Identifier")
    return (
      FS_RECEIVERS.has(receiver.name as string) ||
      importsFileSystem(context, receiver)
    );
  if (receiver.type !== "MemberExpression") return false;
  const name = propertyName(receiver);
  return (
    (name !== undefined && FS_RECEIVERS.has(name)) ||
    (name === "promises" && isFileSystem(context, receiver.object!))
  );
}

/** An exists, access or stat call of Node `fs`, Effect's `FileSystem` or a vault adapter. */
function isExistenceCheck(context: Context, call: FlowNode): boolean {
  const callee = call.callee;
  const name = calledName(context, call);
  if (!callee || !name || !EXISTENCE_CHECKS.has(name)) return false;
  if (callee.type === "Identifier") return importsFileSystem(context, callee);
  return (
    callee.type === "MemberExpression" && isFileSystem(context, callee.object!)
  );
}

function exits(statement: FlowNode | null | undefined): boolean {
  if (!statement) return false;
  if (
    [
      "ReturnStatement",
      "ThrowStatement",
      "ContinueStatement",
      "BreakStatement",
    ].includes(statement.type)
  )
    return true;
  const body = statement.body;
  return (
    statement.type === "BlockStatement" &&
    Array.isArray(body) &&
    exits(body.at(-1) as FlowNode | undefined)
  );
}

/** The statements after `statement` in its block. */
function following(statement: FlowNode): FlowNode[] {
  const block = statement.parent;
  const body = block?.body;
  if (!Array.isArray(body)) return [];
  const statements = body as readonly FlowNode[];
  return statements.slice(statements.indexOf(statement) + 1);
}

/** The code whose run depends on the result of `check`. */
function guarded(context: Context, check: FlowNode): FlowNode[] {
  const right: FlowNode[] = [];
  let node = check;
  while (node.parent && PASS_THROUGH.has(node.parent.type)) {
    if (node.parent.type === "LogicalExpression" && node.parent.left === node)
      right.push(node.parent.right!);
    node = node.parent;
  }
  return [...right, ...decided(context, node)];
}

function decided(context: Context, node: FlowNode): FlowNode[] {
  const parent = node.parent;
  if (!parent) return [];
  if (parent.type === "IfStatement" && parent.test === node)
    return [
      parent.consequent!,
      ...(parent.alternate ? [parent.alternate] : []),
      ...(exits(parent.consequent) ? following(parent) : []),
    ];
  if (parent.type === "ConditionalExpression" && parent.test === node)
    return [parent.consequent!, parent.alternate!];
  // A method of the result (.then, .catch, .pipe, info.isFile()) runs its arguments on it and passes a value on.
  if (parent.type === "MemberExpression" && parent.object === node) {
    const call = parent.parent;
    if (call?.type === "CallExpression" && call.callee === parent)
      return [...(call.arguments ?? []), ...guarded(context, call)];
    return guarded(context, parent);
  }
  if (
    parent.type === "CallExpression" &&
    parent.callee !== node &&
    parent.arguments?.includes(node)
  ) {
    const others = parent.arguments.filter((argument) => argument !== node);
    const owner =
      parent.callee?.type === "MemberExpression"
        ? parent.callee.object
        : undefined;
    if (
      (parent.arguments[0] === node &&
        EFFECT_BRANCHERS.has(calledName(context, parent) ?? "")) ||
      (owner?.type === "Identifier" &&
        VALUE_NAMESPACES.has(owner.name as string))
    )
      return [...others, ...guarded(context, parent)];
    return [];
  }
  if (
    parent.type === "VariableDeclarator" &&
    parent.init === node &&
    parent.id?.type === "Identifier"
  ) {
    const id = parent.id;
    const declaration = parent.parent;
    if (!declaration) return [];
    const uses: FlowNode[] = [];
    for (const statement of following(declaration))
      someDescendant(statement, (n) => {
        if (isReference(n) && n.name === id.name && sameBinding(context, n, id))
          uses.push(n);
        return false;
      });
    return uses.flatMap((use) => guarded(context, use));
  }
  if (parent.type === "ExpressionStatement") {
    const block = parent.parent;
    const attempt = block?.parent as
      | (FlowNode & { block?: FlowNode; handler?: FlowNode | null })
      | undefined;
    if (
      attempt?.type === "TryStatement" &&
      attempt.block === block &&
      exits(attempt.handler?.body as FlowNode | undefined)
    )
      return following(attempt);
  }
  return [];
}

/** An identifier that names a binding, not a property name. */
function isReference(node: FlowNode): boolean {
  const parent = node.parent;
  return (
    node.type === "Identifier" &&
    !(
      parent?.type === "MemberExpression" &&
      parent.property === node &&
      !parent.computed
    ) &&
    !(parent?.type === "Property" && parent.key === node && !parent.computed)
  );
}

function references(node: FlowNode): FlowNode[] {
  const found: FlowNode[] = [];
  someDescendant(node, (n) => {
    if (isReference(n)) found.push(n);
    return false;
  });
  return found;
}

function sameBinding(context: Context, a: FlowNode, b: FlowNode): boolean {
  return definitionOf(context, a)?.node === definitionOf(context, b)?.node;
}

/** The same text, and each name in it bound to the same declaration. */
function samePath(context: Context, a: FlowNode, b: FlowNode): boolean {
  const text = (node: FlowNode) =>
    context.sourceCode.getText(node as never).replaceAll(/\s+/gu, "");
  if (text(a) !== text(b)) return false;
  const left = references(a);
  const right = references(b);
  return (
    left.length === right.length &&
    left.every((name, index) => sameBinding(context, name, right[index]!))
  );
}

export const noExistsCheckBeforeFileOp: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Disallow an exists or stat check of Node fs, Effect's FileSystem or a vault adapter whose result decides a file operation on the same path.",
    },
    messages: {
      checkBeforeOperation:
        'Attempt the file operation and branch on its failure: catch it and test isErrno(error, "ENOENT") from @zotlit/plugin-kernel/errno.ts, or in Effect code catch the typed failure (Effect.catchReason("PlatformError", "NotFound", …), or FileNotFound). The file can change between the check and the operation (apps/obsidian/policies/file-ops.md).',
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const check = node as FlowNode;
        const [subject] = check.arguments ?? [];
        if (!subject || !isExistenceCheck(context, check)) return;
        const operated = guarded(context, check).some((branch) =>
          someDescendant(
            branch,
            (call) =>
              call.type === "CallExpression" &&
              FILE_OPERATIONS.has(calledName(context, call) ?? "") &&
              (call.arguments ?? []).some((argument) =>
                samePath(context, argument, subject),
              ),
          ),
        );
        if (operated)
          context.report({ node: node, messageId: "checkBeforeOperation" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-errors" },
  rules: {
    "no-exists-check-before-file-op": noExistsCheckBeforeFileOp,
    "no-message-match": noMessageMatch,
    "no-effect-die": noEffectDie,
    "no-effect-or-die": noEffectOrDie,
    "no-throw-in-effect": noThrowInEffect,
  },
};
