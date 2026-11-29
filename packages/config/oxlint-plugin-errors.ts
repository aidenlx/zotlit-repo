import type { AstNode, Rule } from "./oxlint-ast.ts";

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
        scope;
        scope = scope.upper!
      ) {
        const variable = scope.set.get(name.name);
        if (!variable) continue;
        for (const reference of variable.references)
          if ((reference.identifier as unknown) !== name)
            check(reference.identifier as unknown as MessageNode);
        break;
      }
    };
    return {
      MemberExpression(node) {
        const member = node as unknown as MessageNode;
        if (isMessage(member)) check(outer(member));
      },
      VariableDeclarator: alias,
      AssignmentExpression: alias,
      Property: alias,
    };
  },
};

export default {
  meta: { name: "zotlit-errors" },
  rules: { "no-message-match": noMessageMatch },
};
