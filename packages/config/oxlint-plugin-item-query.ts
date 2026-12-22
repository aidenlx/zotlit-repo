import type { AstNode, OxcNode, Rule } from "./oxlint-ast.ts";
import { definitionOf } from "./oxlint-ast.ts";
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

export const noReplyCast: Rule = {
  meta: {
    type: "problem",
    docs: {
      description: "Construct typed query replies from diagnostic codes.",
    },
    messages: { cast: "Use line with a diagnostic code and its facts." },
    schema: [],
  },
  create(context) {
    return {
      TSTypeReference(node) {
        const name = node.typeName;
        const type =
          name.type === "TSQualifiedName"
            ? name.right.name
            : name.type === "Identifier"
              ? name.name
              : undefined;
        if (
          type !== "Reply" &&
          type !== "Diagnostic" &&
          type !== "DiagnosticLine"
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
type Visitor = ReturnType<NonNullable<Rule["create"]>>;
type CallNode = Parameters<NonNullable<Visitor["CallExpression"]>>[0];
type Node = NonNullable<CallNode["parent"]>;

const READS = new Set([
  "charCodeAt",
  "includes",
  "startsWith",
  "endsWith",
  "indexOf",
  "get",
  "has",
  "some",
  "every",
  "find",
  "test",
  "compare",
]);

const STATIC_READS = new Set([
  "Array.isArray",
  "Object.hasOwn",
  "Number.isInteger",
  "Number.isFinite",
  "Number.isNaN",
  "Number.parseFloat",
  "Math.abs",
  "Math.ceil",
  "Math.floor",
  "Math.log10",
  "Math.max",
  "Math.min",
  "Math.round",
]);

function nonAllocating(node: Node) {
  if (
    node.type !== "MemberExpression" ||
    node.computed ||
    node.property.type !== "Identifier"
  )
    return false;
  const name = node.property.name;
  return (
    name === "charge" ||
    READS.has(name) ||
    (node.object.type === "Identifier" &&
      STATIC_READS.has(`${node.object.name}.${name}`))
  );
}

const EXEMPT_MODULE_BINDINGS = new Set([
  "EMPTY_BINDINGS",
  "formulaValues",
  "COLLATOR",
  "EVALUATION_ERROR_CODES",
  "TEXT_RATES",
  "COSTLIEST_RATE",
  "VALUE_TYPES",
  "TYPE_NAMES",
  "GLOBAL_FUNCTION_NAMES",
  "METHOD_ENTRIES",
  "PROPERTY_ENTRIES",
  "METHOD_NAMES",
  "PROPERTY_NAMES",
]);

function isExemptModuleInitializer(node: Node): boolean {
  for (let at = node; at.parent; at = at.parent) {
    if (at.type === "VariableDeclarator" && at.id.type === "Identifier") {
      const owner = at.parent.parent;
      return (
        (owner?.type === "Program" ||
          owner?.type === "ExportNamedDeclaration") &&
        EXEMPT_MODULE_BINDINGS.has(at.id.name)
      );
    }
    if (at.type === "BlockStatement" || at.type === "FunctionExpression")
      return false;
    if (
      at.type === "ArrowFunctionExpression" &&
      at.parent.type !== "CallExpression"
    ) {
      const registryBuilder = at.parent;
      return (
        at.body.type === "NewExpression" &&
        registryBuilder.type === "ArrowFunctionExpression" &&
        registryBuilder.parent.type === "VariableDeclarator" &&
        registryBuilder.parent.id.type === "Identifier" &&
        (registryBuilder.parent.id.name === "functions" ||
          registryBuilder.parent.id.name === "properties") &&
        registryBuilder.parent.parent.parent?.type === "Program"
      );
    }
  }
  return false;
}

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

const ALLOCATORS = new Set([
  "Array",
  "ArrayBuffer",
  "structuredClone",
  "encodeURI",
  "encodeURIComponent",
  "decodeURI",
  "decodeURIComponent",
  "atob",
  "btoa",
]);
const NATIVE_OBJECTS = new Set([
  "Array",
  "JSON",
  "Object",
  "String",
  "Reflect",
]);

function reserved(node: Node): boolean {
  for (let at = node; at.parent; at = at.parent) {
    const block = at.parent;
    if (
      block.type === "BlockStatement" ||
      block.type === "Program" ||
      block.type === "SwitchCase"
    ) {
      const statements =
        block.type === "SwitchCase" ? block.consequent : block.body;
      const before =
        statements[statements.findIndex((statement) => statement === at) - 1];
      return (
        before?.type === "ExpressionStatement" &&
        isReservation(before.expression)
      );
    }
    if (
      block.type === "ForStatement" ||
      block.type === "ForOfStatement" ||
      block.type === "ForInStatement" ||
      block.type === "WhileStatement" ||
      block.type === "DoWhileStatement" ||
      block.type === "IfStatement" ||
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
    function check(node: Node) {
      if (!reserved(node) && !isExemptModuleInitializer(node))
        context.report({ node, messageId: "reserve" });
    }
    return {
      CallExpression(node) {
        let callee: Node = node.callee;
        while (
          callee.type === "ChainExpression" ||
          callee.type === "TSAsExpression" ||
          callee.type === "TSNonNullExpression" ||
          callee.type === "TSTypeAssertion" ||
          callee.type === "TSSatisfiesExpression"
        )
          callee = callee.expression;
        if (callee.type === "Identifier") {
          const binding = definitionOf(context, callee)?.node;
          if (
            ALLOCATORS.has(callee.name) ||
            (binding?.id?.type === "ObjectPattern" &&
              binding.init?.type === "Identifier" &&
              NATIVE_OBJECTS.has(String(binding.init.name)))
          )
            check(node);
        }
        if (callee.type === "MemberExpression" && !nonAllocating(callee))
          check(node);
      },
      NewExpression: check,
      SpreadElement: check,
    };
  },
};

export default {
  meta: { name: "zotlit-item-query" },
  rules: {
    "reserve-allocation": reserveAllocation,
    "diagnostic-facts": diagnosticFacts,
    "no-reply-cast": noReplyCast,
    "no-dataset-branch": noDatasetBranch,
  },
};
