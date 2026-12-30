import obsidianmd from "eslint-plugin-obsidianmd";
import { resolve } from "node:path";

import type { Context, OxcNode, Rule as AstRule } from "./oxlint-ast.ts";

const typeAware = new Set([
  "no-plugin-as-component",
  "no-unsupported-api",
  "no-view-references-in-plugin",
  "prefer-create-el",
  "prefer-file-manager-trash-file",
  "prefer-instanceof",
]);

type Rule = NonNullable<(typeof obsidianmd.rules)[string]>;
type OxcScope = ReturnType<Context["sourceCode"]["getScope"]>;

function reportOnly(rule: Rule): Rule {
  return {
    ...rule,
    meta: { ...rule.meta, fixable: undefined },
    create: (context) =>
      rule.create(
        new Proxy({} as typeof context, {
          get: (_, key): unknown =>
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
  if (rule != null && !typeAware.has(name)) rules[name] = rule;
}
rules["no-global-this"] = reportOnly(rules["no-global-this"]!);

const restrictedGlobals: Record<string, string> = {
  app: "Avoid using the global app object. Instead use the reference provided by your plugin instance.",
  fetch:
    "For ZotLit Cloud, use `layerCloudHttpClient` from `@zotlit/device-grant/transport.ts`. It uses fetch with CORS. For other Obsidian requests, use `layerRequestUrlHttpClient` from `@zotlit/obsidian-kit/http-client.ts`. It sends them through Obsidian's `requestUrl`. In a Worker, use `layerPortHttpClient` from `@zotlit/plugin-kernel/worker/http-port.ts`. It sends them through the window.",
  localStorage:
    "Use DeviceStorage from @zotlit/obsidian-kit/obsidian-device-storage.ts in a service, or `App#saveLocalStorage` / `App#loadLocalStorage`; they keep the data of each vault apart, and the window's localStorage is shared by all vaults. For data that all vaults share, use allVaultsStorage of the same module with a key prefix.",
};

const storageOwner = resolve(
  import.meta.dirname,
  "../obsidian-kit/src/obsidian-device-storage.ts",
);
// The settings write data.json through the vault adapter; only the test
// stand-in of the plugin data calls saveData.
const pluginDataOwner = resolve(
  import.meta.dirname,
  "../plugin-services/src/__fixtures__/plugin-data.ts",
);

const storageWindows = new Set([
  "window",
  "activeWindow",
  "self",
  "globalThis",
]);

function unwrapped(node: OxcNode): OxcNode {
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

function isNamed(node: OxcNode, computed: boolean, name: string): boolean {
  return computed
    ? node.type === "Literal" && node.value === name
    : node.type === "Identifier" && node.name === name;
}

function isReference(node: OxcNode): boolean {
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
      (parent.type === "Property" && parent.shorthand && parent.value === node)
    );
  return !parent.type.startsWith("TS");
}

function isDeclared(scope: OxcScope, name: string): boolean {
  for (
    let current: OxcScope | null = scope;
    current !== null;
    current = current.upper
  ) {
    const variable = current.variables.find((v) => v.name === name);
    if (variable && variable.defs.length > 0) return true;
  }
  return false;
}

const noRestrictedGlobals: AstRule = {
  meta: {
    type: "suggestion",
    docs: {
      description:
        "Disallow the globals that the Obsidian guidelines restrict; only the owner module reads localStorage.",
    },
    schema: [],
    messages: { restricted: "Unexpected use of '{{name}}'. {{message}}" },
  },
  create: (context) => {
    const owner = resolve(context.filename) === storageOwner;
    const isWindow = (node: OxcNode): boolean => {
      const value = unwrapped(node);
      return (
        value.type === "Identifier" &&
        storageWindows.has(value.name) &&
        !isDeclared(context.sourceCode.getScope(value), value.name)
      );
    };
    const reportStorage = (node: OxcNode) =>
      context.report({
        node,
        messageId: "restricted",
        data: {
          name: "localStorage",
          message: restrictedGlobals["localStorage"],
        },
      });
    return {
      Identifier(node) {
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
      MemberExpression(node) {
        if (
          !owner &&
          isNamed(node.property, node.computed, "localStorage") &&
          isWindow(node.object)
        )
          reportStorage(node.property);
      },
      VariableDeclarator(node) {
        if (owner || node.id.type !== "ObjectPattern" || node.init == null)
          return;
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
};

const noSaveData: AstRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Write the plugin data only through the settings service, which saves every change it takes.",
    },
    schema: [],
    messages: {
      saveData:
        "Change a setting with PluginSettings.update (packages/plugin-services/src/obsidian/settings/service.ts), which saves it. The settings service writes the whole data.json, so its next save replaces what saveData wrote here.",
    },
  },
  create: (context) => {
    if (resolve(context.filename) === pluginDataOwner) return {};
    return {
      MemberExpression(node) {
        if (isNamed(node.property, node.computed, "saveData"))
          context.report({ node: node.property, messageId: "saveData" });
      },
      ObjectPattern(node) {
        for (const property of node.properties)
          if (
            property.type === "Property" &&
            isNamed(property.key, property.computed, "saveData")
          )
            context.report({ node: property.key, messageId: "saveData" });
      },
    };
  },
};

function isManifestKey(node: OxcNode): boolean {
  return (
    node.type === "Property" && isNamed(node.key, node.computed, "manifest")
  );
}

function resolvesToManifest(context: Context, node: OxcNode): boolean {
  const value = unwrapped(node);
  if (value.type === "MemberExpression")
    return isNamed(value.property, value.computed, "manifest");
  if (value.type !== "Identifier") return false;
  if (value.name === "manifest") return true;
  for (
    let scope: OxcScope | null = context.sourceCode.getScope(value);
    scope !== null;
    scope = scope.upper
  ) {
    const def = scope.set.get(value.name)?.defs[0];
    if (!def) continue;
    if (def.node.type !== "VariableDeclarator" || def.node.init == null)
      return false;
    if (def.node.id === def.name)
      return resolvesToManifest(context, def.node.init);
    return def.name.parent !== undefined && isManifestKey(def.name.parent);
  }
  return false;
}

const noManifestVersion: AstRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Read the version of the running build from `version` of the plugin, the PluginHost or the context, not from `manifest.version`.",
    },
    schema: [],
    messages: {
      manifestVersion:
        "Obsidian Sync can copy a manifest.json that names another version than the running main.js. Read `version` of the plugin, the PluginHost (@zotlit/obsidian-kit/plugin-host.ts) or the context. Where this is the manifest of a Profile or a template, disable the rule on this line and say so.",
    },
  },
  create: (context) => ({
    MemberExpression(node) {
      if (
        isNamed(node.property, node.computed, "version") &&
        resolvesToManifest(context, node.object)
      )
        context.report({ node: node.property, messageId: "manifestVersion" });
    },
    VariableDeclarator(node) {
      if (node.init == null) return;
      const visit = (pattern: OxcNode, manifest: boolean): void => {
        if (pattern.type !== "ObjectPattern") return;
        for (const property of pattern.properties) {
          if (property.type !== "Property") continue;
          if (manifest && isNamed(property.key, property.computed, "version"))
            context.report({
              node: property.key,
              messageId: "manifestVersion",
            });
          else visit(property.value, isManifestKey(property));
        }
      };
      visit(node.id, resolvesToManifest(context, node.init));
    },
  }),
};

const vaultName = /^(?:v|\w*V)ault$/;

/** The upstream rule needs type information, which oxlint does not give to a JS plugin. */
const preferTrashFile: AstRule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Delete a file with FileManager.trashFile, not with Vault.delete or Vault.trash, so the user's setting for deleted files applies.",
    },
    schema: [],
    messages: {
      trashFile:
        'Delete the file with FileManager.trashFile (@zotlit/obsidian-kit/obsidian-file-manager.ts). It follows the user\'s "Deleted files" setting, and Vault.{{method}} does not.',
    },
  },
  create: (context) => ({
    MemberExpression(node) {
      const method = ["delete", "trash"].find((name) =>
        isNamed(node.property, node.computed, name),
      );
      if (method === undefined) return;
      const owner = unwrapped(node.object);
      const name = owner.type === "MemberExpression" ? owner.property : owner;
      if (
        (name.type === "Identifier" || name.type === "PrivateIdentifier") &&
        vaultName.test(name.name)
      )
        context.report({
          node: node.property,
          messageId: "trashFile",
          data: { method },
        });
    },
  }),
};

const pluginRules: Record<string, Rule | AstRule> = {
  ...rules,
  "no-manifest-version": noManifestVersion,
  "no-restricted-globals": noRestrictedGlobals,
  "no-save-data": noSaveData,
  "prefer-file-manager-trash-file": preferTrashFile,
};

export default { meta: { name: "obsidianmd" }, rules: pluginRules };
