import type { AstNode, Context, Rule } from "./oxlint-ast.ts";
import {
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

export default {
  meta: { name: "zotlit-errors" },
  rules: {
    "no-message-match": noMessageMatch,
    "no-effect-die": noEffectDie,
    "no-effect-or-die": noEffectOrDie,
    "no-throw-in-effect": noThrowInEffect,
  },
};
