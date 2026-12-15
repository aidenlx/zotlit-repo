import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];

interface AstNode {
  readonly type: string;
  readonly name?: unknown;
  readonly value?: unknown;
  readonly computed?: boolean;
  readonly object?: AstNode;
  readonly property?: AstNode;
  readonly callee?: AstNode;
}

function memberName(node: AstNode | undefined): string | null {
  return node?.type === "MemberExpression" &&
    !node.computed &&
    node.property?.type === "Identifier"
    ? String(node.property.name)
    : null;
}

function isController(node: AstNode | undefined): boolean {
  return node?.type === "Identifier"
    ? node.name === "controller"
    : memberName(node) === "controller";
}

export const noControllerSourceSlice: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Read a slice range from the document text it was measured in.",
    },
    messages: {
      sourceSlice:
        "Read a slice range with controller.sliceText(id) or controller.state.doc.sliceString(from, to). controller.source keeps the document's CRLF line breaks, which slice ranges count as one character.",
    },
    schema: [],
  },
  create(context) {
    return {
      CallExpression(node) {
        const callee: AstNode = node.callee;
        if (
          memberName(callee) === "slice" &&
          memberName(callee.object) === "source" &&
          isController(callee.object?.object)
        )
          context.report({ node, messageId: "sourceSlice" });
      },
    };
  },
};

interface UnitOrder {
  /** The units, each after the units that it imports. */
  readonly units: readonly string[];
  /** The units that a test may also import. */
  readonly testUnits: readonly string[];
}

const TEST_SUPPORT =
  /\.(?:test|bench|browser-test)\.tsx?$|\/__fixtures__(?:\/|\.tsx?$)|\/__mocks__\//;

/** The unit of a file below src/ (src/<layer>/<unit>/…), "" for a file of the composition (src/<layer>/<file>), or null outside the layers. */
function unitOf(root: string, path: string): string | null {
  if (!path.startsWith(`${root}/src/`)) return null;
  const [layer, folder, ...rest] = path.slice(root.length + 5).split("/");
  if (!folder || layer!.startsWith("__") || folder.startsWith("__"))
    return null;
  return rest.length > 0 ? folder : "";
}

function targetOf(root: string, importer: string, specifier: string) {
  if (specifier.startsWith("#")) return `${root}/src/${specifier.slice(1)}`;
  if (specifier.startsWith("@zotlit/template-workbench/"))
    return `${root}/src/${specifier.slice("@zotlit/template-workbench/".length)}`;
  if (specifier.startsWith("."))
    // The URL starts at the package folder: a drive letter at its start would change the path.
    return (
      root +
      decodeURIComponent(
        new URL(specifier, `file://${importer.slice(root.length)}`).pathname,
      )
    );
  return null;
}

export const unitOrder: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report an import of a Template Workbench unit that comes after the importer's unit in the unit order, and a unit that the order does not name.",
    },
    messages: {
      later:
        "The {{unit}} unit imports the {{target}} unit, which comes after it in the unit order ({{order}}). Move the shared code into {{unit}} or a unit before it, so the units form no cycle.",
      unknown:
        "The unit {{unit}} is not in the unit order ({{order}}). Add it to UNITS in packages/template-workbench/oxlint.config.ts, after each unit that it imports.",
    },
    schema: [
      {
        type: "object",
        properties: {
          units: { type: "array", items: { type: "string" } },
          testUnits: { type: "array", items: { type: "string" } },
        },
        required: ["units", "testUnits"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const option: unknown = context.options[0];
    const options = option as UnitOrder;
    const importer = context.filename.replaceAll("\\", "/");
    // The package folder: its src/ holds the layer folders, and each layer folder the unit folders.
    const root = importer.slice(0, importer.lastIndexOf("/src/"));
    const test = TEST_SUPPORT.test(importer);
    const unit = unitOf(root, importer);
    if (!unit) return {};
    const order = options.units.join(", ");
    const rank = (name: string) =>
      name === "" ? options.units.length : options.units.indexOf(name);
    const own = rank(unit);
    const check = (node: unknown, source: unknown) => {
      if (typeof source !== "string") return;
      const path = targetOf(root, importer, source);
      // The runtime zones keep test support out of plugin code.
      if (path === null || TEST_SUPPORT.test(path)) return;
      const target = unitOf(root, path);
      if (target === null || target === unit) return;
      if (rank(target) < 0)
        context.report({
          node: node as never,
          messageId: "unknown",
          data: { unit: target, order },
        });
      else if (
        own >= 0 &&
        rank(target) > own &&
        !(test && options.testUnits.includes(target))
      )
        context.report({
          node: node as never,
          messageId: "later",
          data: { unit, target: target || "composition", order },
        });
    };
    const fromSource = (node: unknown) =>
      check(
        node,
        (node as { source?: { value?: unknown } | null }).source?.value,
      );
    return {
      Program(node) {
        if (own < 0 && !test)
          context.report({ node, messageId: "unknown", data: { unit, order } });
      },
      ImportDeclaration: fromSource,
      ExportNamedDeclaration: fromSource,
      ExportAllDeclaration: fromSource,
      ImportExpression: fromSource,
      TSImportType(node) {
        const argument = (
          node as { argument?: { literal?: { value?: unknown } } }
        ).argument;
        check(
          node,
          argument?.literal?.value ??
            (node as { source?: { value?: unknown } }).source?.value,
        );
      },
    };
  },
};

const CODEMIRROR_VIEW = "@codemirror/view";

function importedName(node: AstNode | undefined): string | null {
  return node?.type === "Identifier"
    ? String(node.name)
    : node?.type === "Literal"
      ? String(node.value)
      : null;
}

export const tooltipOwner: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a use of CodeMirror's tooltips() outside the module that places the tooltips of an editor.",
    },
    messages: {
      tooltips:
        "Add popoverTooltips (src/obsidian/workbench-ui/editor-extension.ts) to the editor: it places the tooltips in the containing popover surface or the window body, after attachment and after a window move, from a microtask, because a CodeMirror plugin cannot dispatch while it is built or updated.",
    },
    schema: [],
  },
  create(context) {
    const namespaces = new Set<string>();
    const fromView = (node: { source?: { value?: unknown } | null }) =>
      node.source?.value === CODEMIRROR_VIEW;
    return {
      ImportDeclaration(node) {
        if (!fromView(node) || node.importKind === "type") return;
        for (const specifier of node.specifiers) {
          if (specifier.type === "ImportNamespaceSpecifier")
            namespaces.add(specifier.local.name);
          else if (
            specifier.type === "ImportSpecifier" &&
            specifier.importKind !== "type" &&
            importedName(specifier.imported) === "tooltips"
          )
            context.report({ node: specifier, messageId: "tooltips" });
        }
      },
      ExportNamedDeclaration(node) {
        if (!fromView(node)) return;
        for (const specifier of node.specifiers)
          if (importedName(specifier.local) === "tooltips")
            context.report({ node: specifier, messageId: "tooltips" });
      },
      MemberExpression(node) {
        const member = node as AstNode;
        if (
          member.object?.type === "Identifier" &&
          namespaces.has(String(member.object.name)) &&
          (member.computed
            ? importedName(member.property) === "tooltips"
            : memberName(member) === "tooltips")
        )
          context.report({ node, messageId: "tooltips" });
      },
    };
  },
};

const SCOPE_MEMBERS: ReadonlySet<string> = new Set(["pushScope", "popScope"]);

export const noCoreScope: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a pushScope, a popScope or a new Scope in the host-free code of the Template Workbench.",
    },
    messages: {
      scope:
        "Host-free code exposes the commands of its popup through a port, as fieldPopupKeyHost (src/core/language/field-popup.ts) does, and the Obsidian layer pushes the Scope, as popupScope (src/obsidian/workbench-ui/field-popup.ts) does.",
    },
    schema: [],
  },
  create(context) {
    return {
      MemberExpression(node) {
        const member = node as AstNode;
        const name = member.computed
          ? typeof member.property?.value === "string"
            ? member.property.value
            : null
          : memberName(member);
        if (name !== null && SCOPE_MEMBERS.has(name))
          context.report({ node, messageId: "scope" });
      },
      Property(node) {
        const { key, parent } = node;
        if (
          parent.type === "ObjectPattern" &&
          key.type === "Identifier" &&
          SCOPE_MEMBERS.has(key.name)
        )
          context.report({ node, messageId: "scope" });
      },
      NewExpression(node) {
        const { callee } = node as AstNode;
        if (
          (callee?.type === "Identifier" && callee.name === "Scope") ||
          memberName(callee) === "Scope"
        )
          context.report({ node, messageId: "scope" });
      },
    };
  },
};

const plugin: { meta: { name: string }; rules: Record<string, Rule> } = {
  meta: { name: "zotlit-workbench" },
  rules: {
    "no-controller-source-slice": noControllerSourceSlice,
    "no-core-scope": noCoreScope,
    "tooltip-owner": tooltipOwner,
    "unit-order": unitOrder,
  },
};

export default plugin;
