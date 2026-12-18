import type { AstNode, OxcNode, Rule } from "./oxlint-ast.ts";
import { instruction } from "./query-diagnostic.ts";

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

export const diagnosticFacts: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep instructions and example edits out of query diagnostic facts.",
    },
    messages: {
      edit: "Describe the fault here. Supply edits as candidate requests to checkedAdvice.",
    },
    schema: [],
  },
  create(context) {
    const actions = new Set<AstNode>();
    function check(node: OxcNode, text: string) {
      if (!instruction(text)) return;
      for (
        let parent: AstNode | null | undefined = node;
        parent;
        parent = parent.parent
      )
        if (actions.has(parent)) return;
      context.report({ node, messageId: "edit" });
    }
    return {
      Property(node) {
        if (
          node.key.type === "Identifier" &&
          ["hint", "action", "largeResult"].includes(node.key.name)
        )
          actions.add(node);
      },
      VariableDeclarator(node) {
        if (
          node.id.type === "Identifier" &&
          /(?:^hint$|HINTS$|^suggestion$|^forCustomField$|^findOne$|^searchColumnAction$)/u.test(
            node.id.name,
          )
        )
          actions.add(node);
      },
      FunctionDeclaration(node) {
        if (
          [
            "recoveryAction",
            "suggestionAction",
            "keyBeforeEach",
            "suggestion",
            "forCustomField",
          ].includes(node.id?.name ?? "")
        )
          actions.add(node);
      },
      CallExpression(node) {
        if (
          node.callee.type === "Identifier" &&
          node.callee.name === "fault" &&
          node.arguments[1]
        )
          actions.add(node.arguments[1]);
      },
      Literal(node) {
        if (typeof node.value !== "string") return;
        const { parent } = node;
        if (
          parent.type === "CallExpression" &&
          parent.callee.type === "MemberExpression" &&
          parent.callee.property.type === "Identifier" &&
          parent.callee.property.name === "exec"
        )
          return;
        check(node, node.value);
      },
      TemplateLiteral(node) {
        check(node, node.quasis.map((part) => part.value.raw).join("…"));
      },
    };
  },
};

export const noRenderedCast: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Construct query reply lines only with render." },
    messages: { cast: "Use render with a diagnostic code and its facts." },
    schema: [],
  },
  create(context) {
    return {
      TSTypeReference(node) {
        const name = node.typeName;
        if (
          (name.type === "TSQualifiedName"
            ? name.right.name
            : name.type === "Identifier"
              ? name.name
              : undefined) !== "Rendered"
        )
          return;
        for (
          let parent: AstNode | null | undefined = node.parent;
          parent;
          parent = parent.parent
        ) {
          if (
            parent.type === "TSAsExpression" ||
            parent.type === "TSTypeAssertion"
          ) {
            context.report({ node, messageId: "cast" });
            return;
          }
        }
      },
    };
  },
};
export default {
  meta: { name: "zotlit-item-query" },
  rules: {
    "diagnostic-facts": diagnosticFacts,
    "no-rendered-cast": noRenderedCast,
    "no-dataset-branch": noDatasetBranch,
  },
};
