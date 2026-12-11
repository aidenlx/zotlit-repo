import type { AstNode, Rule } from "./oxlint-ast.ts";

const DATASET_NAMES = new Set(["items", "attachments", "annotations"]);

const isDatasetName = (node: AstNode | null | undefined): boolean =>
  node?.type === "Literal" &&
  typeof node.value === "string" &&
  DATASET_NAMES.has(node.value);

export const noDatasetBranch: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Read a per-dataset fact from the Query Dataset descriptor instead of comparing a dataset name.",
    },
    messages: {
      branch:
        "Read this per-dataset fact from the Query Dataset descriptor (src/dataset.ts) or from a Record keyed by the dataset id, so that TypeScript asks a new dataset for each fact and no planner or diagnoser branches on a dataset name (docs/adr/0066-item-query-is-a-deep-module-with-two-operations.md).",
    },
    schema: [],
  },
  create(context) {
    return {
      BinaryExpression(node) {
        if (
          ["===", "!==", "==", "!="].includes(String(node.operator)) &&
          (isDatasetName(node.left) || isDatasetName(node.right))
        )
          context.report({ node, messageId: "branch" });
      },
      SwitchCase(node) {
        if (isDatasetName(node.test))
          context.report({ node, messageId: "branch" });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-item-query" },
  rules: { "no-dataset-branch": noDatasetBranch },
};
