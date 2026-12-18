import type { AstNode, Rule } from "./oxlint-ast.ts";

const DATASET_NAMES = new Set(["items", "attachments", "annotations"]);

const DESCRIPTORS = new Set([
  "ITEMS",
  "ATTACHMENTS",
  "ANNOTATIONS",
  "ITEM_ENGINE",
  "ATTACHMENT_ENGINE",
  "ANNOTATION_ENGINE",
]);

const LOOKUPS = new Set(["includes", "indexOf", "lastIndexOf", "has"]);

type ListNode = AstNode & {
  readonly elements?: readonly (AstNode | null)[];
};

const isDescriptor = (node: AstNode | null | undefined): boolean =>
  node?.type === "Identifier" && DESCRIPTORS.has(node.name as string);

/** A dataset name, a Query Dataset descriptor, or the id of a descriptor. */
const isDataset = (node: AstNode | null | undefined): boolean =>
  (node?.type === "Literal" &&
    typeof node.value === "string" &&
    DATASET_NAMES.has(node.value)) ||
  isDescriptor(node) ||
  (node?.type === "MemberExpression" &&
    isDescriptor(node.object) &&
    node.property?.name === "id");

const isDatasetList = (node: AstNode | undefined): boolean =>
  node?.type === "ArrayExpression"
    ? ((node as ListNode).elements ?? []).some(isDataset)
    : node?.type === "NewExpression" &&
      node.callee?.type === "Identifier" &&
      node.callee.name === "Set" &&
      isDatasetList(node.arguments?.[0]);

export const noDatasetBranch: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Read a per-dataset fact from the Query Dataset descriptor instead of comparing a dataset name.",
    },
    messages: {
      branch:
        "Read this per-dataset fact from a dataset descriptor (the Query Dataset descriptor in packages/item-query/src/dataset.ts, or DATASETS in packages/query-views/src/obsidian/query-view/datasets.ts) or from a Record keyed by the dataset id, so that TypeScript asks a new dataset for each fact and no code branches on a dataset name (docs/adr/0066-item-query-is-a-deep-module-with-two-operations.md).",
    },
    schema: [],
  },
  create(context) {
    return {
      BinaryExpression(node) {
        if (
          ["===", "!==", "==", "!="].includes(String(node.operator)) &&
          (isDataset(node.left) || isDataset(node.right))
        )
          context.report({ node, messageId: "branch" });
      },
      SwitchCase(node) {
        if (isDataset(node.test)) context.report({ node, messageId: "branch" });
      },
      CallExpression(node) {
        const { callee } = node;
        if (
          callee?.type === "MemberExpression" &&
          !callee.computed &&
          LOOKUPS.has(callee.property?.name) &&
          isDatasetList(callee.object)
        )
          context.report({ node, messageId: "branch" });
      },
    };
  },
};

type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type CallNode = Parameters<NonNullable<Visitor["CallExpression"]>>[0];
type Node = NonNullable<CallNode["parent"]>;

const ALLOCATIONS = new Set([
  "split",
  "flatMap",
  "flat",
  "join",
  "repeat",
  "padStart",
  "padEnd",
]);

function isReservation(node: Node): boolean {
  if (node.type === "ChainExpression") return isReservation(node.expression);
  if (node.type !== "CallExpression" || node.arguments.length === 0)
    return false;
  const { callee } = node;
  return (
    (callee.type === "Identifier" && callee.name === "chargeEngineSteps") ||
    (callee.type === "MemberExpression" &&
      !callee.computed &&
      callee.property.name === "charge")
  );
}

function reserved(node: Node): boolean {
  for (let at = node; at.parent; at = at.parent) {
    const block = at.parent;
    if (block.type === "BlockStatement" || block.type === "Program") {
      const before =
        block.body[block.body.findIndex((statement) => statement === at) - 1];
      return (
        before?.type === "ExpressionStatement" &&
        isReservation(before.expression)
      );
    }
    if (
      block.type === "ArrowFunctionExpression" ||
      block.type === "FunctionExpression" ||
      block.type === "FunctionDeclaration"
    )
      return false;
  }
  return false;
}

export const reserveAllocation: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Require an evaluator work charge immediately before an allocating native helper.",
    },
    messages: {
      reserve:
        "Charge the output bound in the preceding statement, or build the output in a loop that charges before each step.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const { callee } = node;
        if (callee.type !== "MemberExpression") return;
        const { object } = callee;
        const name = !callee.computed
          ? callee.property.name
          : callee.property.type === "Literal"
            ? callee.property.value
            : undefined;
        if (typeof name !== "string") return;
        if (
          name === "flatMap" &&
          object.type === "Identifier" &&
          object.name === "VALUE_TYPES"
        )
          return;
        if (
          !ALLOCATIONS.has(name) &&
          !(
            name === "from" &&
            object.type === "Identifier" &&
            object.name === "Array"
          )
        )
          return;
        if (!reserved(node)) context.report({ node, messageId: "reserve" });
      },
      SpreadElement(node) {
        if (node.parent.type === "ObjectExpression") return;
        // The module builds its registries from fixed vocabulary at import time.
        for (let at: Node = node; at.parent; at = at.parent) {
          if (
            at.type === "VariableDeclarator" &&
            at.id.type === "Identifier" &&
            [
              "METHOD_ENTRIES",
              "METHOD_NAMES",
              "PROPERTY_ENTRIES",
              "PROPERTY_NAMES",
              "GLOBAL_FUNCTION_NAMES",
              "COSTLIEST_RATE",
            ].includes(at.id.name)
          )
            return;
        }
        if (
          node.argument.type === "Identifier" &&
          node.argument.name === "VALUE_TYPES"
        )
          return;
        if (!reserved(node)) context.report({ node, messageId: "reserve" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-item-query" },
  rules: {
    "no-dataset-branch": noDatasetBranch,
    "reserve-allocation": reserveAllocation,
  },
};
