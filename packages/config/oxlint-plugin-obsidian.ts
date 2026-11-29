import obsidianmd from "eslint-plugin-obsidianmd";
import { resolve } from "node:path";

const typeAware = new Set([
  "no-plugin-as-component",
  "no-unsupported-api",
  "no-view-references-in-plugin",
  "prefer-create-el",
  "prefer-file-manager-trash-file",
  "prefer-instanceof",
]);

type Rule = NonNullable<(typeof obsidianmd.rules)[string]>;

function reportOnly(rule: Rule): Rule {
  return {
    ...rule,
    meta: { ...rule.meta, fixable: undefined },
    create: (context) =>
      rule.create(
        new Proxy({} as typeof context, {
          get: (_, key) =>
            key === "report"
              ? (report: { fix?: unknown }) =>
                  context.report({ ...report, fix: undefined } as never)
              : Reflect.get(context, key, context),
        }),
      ),
  };
}

const rules: Record<string, Rule> = {};
for (const [name, rule] of Object.entries(obsidianmd.rules)) {
  if (rule && !typeAware.has(name)) rules[name] = rule;
}
rules["no-global-this"] = reportOnly(rules["no-global-this"]!);

const restrictedGlobals: Record<string, string> = {
  app: "Avoid using the global app object. Instead use the reference provided by your plugin instance.",
  fetch:
    "Use the built-in `requestUrl` function instead of `fetch` for network requests in Obsidian.",
  localStorage:
    "Use DeviceStorage from @zotlit/obsidian-kit/obsidian-device-storage.ts in a service, or `App#saveLocalStorage` / `App#loadLocalStorage`; they keep the data of each vault apart, and the window's localStorage is shared by all vaults.",
};

const storageOwner = resolve(
  import.meta.dirname,
  "../obsidian-kit/src/obsidian-device-storage.ts",
);
const storageWindows = new Set([
  "window",
  "activeWindow",
  "self",
  "globalThis",
]);

function unwrapped(node: any): any {
  let value = node;
  while (
    value.type === "TSAsExpression" ||
    value.type === "TSSatisfiesExpression" ||
    value.type === "TSNonNullExpression" ||
    value.type === "TSTypeAssertion" ||
    value.type === "ParenthesizedExpression"
  )
    value = value.expression;
  return value;
}

function isNamed(node: any, computed: boolean, name: string): boolean {
  return computed
    ? node.type === "Literal" && node.value === name
    : node.type === "Identifier" && node.name === name;
}

function isReference(node: any): boolean {
  const parent = node.parent;
  if (!parent) return true;
  if (parent.type === "MemberExpression")
    return parent.property !== node || parent.computed;
  if (
    parent.type === "Property" ||
    parent.type === "PropertyDefinition" ||
    parent.type === "MethodDefinition"
  )
    return (
      parent.key !== node ||
      parent.computed ||
      (parent.shorthand && parent.value === node)
    );
  return !parent.type.startsWith("TS");
}

function isDeclared(scope: any, name: string): boolean {
  for (let current = scope; current; current = current.upper) {
    const variable = current.variables.find((v: any) => v.name === name);
    if (variable && variable.defs.length > 0) return true;
  }
  return false;
}

rules["no-restricted-globals"] = {
  meta: {
    type: "suggestion",
    schema: [],
    messages: { restricted: "Unexpected use of '{{name}}'. {{message}}" },
  },
  create: (context: any) => {
    const owner = resolve(context.filename) === storageOwner;
    const isWindow = (node: any): boolean => {
      const value = unwrapped(node);
      return (
        value.type === "Identifier" &&
        storageWindows.has(value.name) &&
        !isDeclared(context.sourceCode.getScope(value), value.name)
      );
    };
    const reportStorage = (node: any) =>
      context.report({
        node,
        messageId: "restricted",
        data: {
          name: "localStorage",
          message: restrictedGlobals["localStorage"],
        },
      });
    return {
      Identifier(node: any) {
        const message = restrictedGlobals[node.name];
        if (message === undefined || !isReference(node)) return;
        if (owner && node.name === "localStorage") return;
        if (isDeclared(context.sourceCode.getScope(node), node.name)) return;
        context.report({
          node,
          messageId: "restricted",
          data: { name: node.name, message },
        });
      },
      MemberExpression(node: any) {
        if (
          !owner &&
          isNamed(node.property, node.computed, "localStorage") &&
          isWindow(node.object)
        )
          reportStorage(node.property);
      },
      VariableDeclarator(node: any) {
        if (owner || node.id.type !== "ObjectPattern" || !node.init) return;
        if (!isWindow(node.init)) return;
        for (const property of node.id.properties)
          if (
            property.type === "Property" &&
            isNamed(property.key, property.computed, "localStorage")
          )
            reportStorage(property.key);
      },
    };
  },
} as unknown as Rule;

export default { meta: { name: "obsidianmd" }, rules };
