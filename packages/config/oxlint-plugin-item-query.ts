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

export default {
  meta: { name: "zotlit-item-query" },
  rules: { "no-dataset-branch": noDatasetBranch },
};
