import { existsSync, readFileSync } from "node:fs";
import { dirname, join as joinPath, sep } from "node:path";
import { parseSync } from "oxc-parser";

import type { ModuleStatement, Rule } from "./oxlint-ast.ts";
import {
  matchesWorkspaceGlob,
  resolveSource,
  subjectOf,
} from "./oxlint-ast.ts";

export type RestrictedModule = {
  files: string[];
  allowTypeImports?: boolean;
  message: string;
};

function typeOnly(statement: ModuleStatement): boolean {
  const kind =
    statement.importKind ??
    (statement as { readonly exportKind?: string }).exportKind;
  if (kind === "type") return true;
  const specifiers = statement.specifiers ?? [];
  return (
    specifiers.length > 0 &&
    specifiers.every(
      (specifier) =>
        specifier.importKind === "type" ||
        (specifier as { readonly exportKind?: string }).exportKind === "type",
    )
  );
}

export const noRestrictedModule: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report an import or re-export whose resolved file matches a restricted module glob, whatever specifier names it. A restricted module and its own test (X.test.ts beside X.ts) import the restricted modules.",
    },
    messages: {
      restricted: "`{{source}}` resolves to a restricted module. {{message}}",
    },
    schema: [
      {
        type: "object",
        properties: {
          modules: {
            type: "array",
            items: {
              type: "object",
              properties: {
                files: { type: "array", items: { type: "string" } },
                allowTypeImports: { type: "boolean" },
                message: { type: "string" },
              },
              required: ["files", "message"],
              additionalProperties: false,
            },
          },
        },
        required: ["modules"],
        additionalProperties: false,
      },
    ],
  },
  create(context) {
    const { modules } = context.options[0] as {
      modules: RestrictedModule[];
    };
    const owner = subjectOf(context.filename);
    if (modules.some((module) => matchesWorkspaceGlob(owner, module.files)))
      return {};
    const check = (node: unknown) => {
      const statement = node as ModuleStatement;
      const source = statement.source?.value;
      if (typeof source !== "string") return;
      const path = resolveSource(source, context.filename);
      const restricted = modules.find(
        (module) =>
          matchesWorkspaceGlob(path, module.files) &&
          !(module.allowTypeImports && typeOnly(statement)),
      );
      if (restricted)
        context.report({
          node: node as never,
          messageId: "restricted",
          data: { source, message: restricted.message },
        });
    };
    return {
      ImportDeclaration: check,
      ExportNamedDeclaration: check,
      ExportAllDeclaration: check,
    };
  },
};

interface PackageEntries {
  readonly moduleOfName: ReadonlyMap<string, string>;
  readonly subpathOfModule: ReadonlyMap<string, string>;
}

type ExportTarget = string | { readonly default?: unknown } | null | undefined;

const exportTarget = (value: ExportTarget): string | undefined =>
  typeof value === "string"
    ? value
    : typeof value?.default === "string"
      ? value.default
      : undefined;

const join = (...parts: string[]): string =>
  joinPath(...parts)
    .split(sep)
    .join("/");

const nameOf = (
  name:
    | { readonly type: "Identifier"; readonly name: string }
    | { readonly type: string; readonly value?: unknown },
): string => ("name" in name ? name.name : String(name.value));

const rootEntriesCache = new Map<string, PackageEntries | null>();

function packageFolder(file: string): string | undefined {
  for (let dir = dirname(file); dirname(dir) !== dir; dir = dirname(dir))
    if (existsSync(join(dir, "package.json"))) return dir;
  return undefined;
}

function packageRootEntries(file: string): PackageEntries | null {
  const cached = rootEntriesCache.get(file);
  if (cached !== undefined) return cached;
  let entries: PackageEntries | null = null;
  const folder = packageFolder(file);
  const manifest =
    folder === undefined || folder.split("/").includes("node_modules")
      ? undefined
      : (JSON.parse(readFileSync(join(folder, "package.json"), "utf8")) as {
          readonly exports?: Record<string, ExportTarget>;
        });
  const root = exportTarget(manifest?.exports?.["."]);
  if (
    folder !== undefined &&
    root !== undefined &&
    join(folder, root) === file
  ) {
    const subpathOfModule = new Map<string, string>();
    for (const [key, value] of Object.entries(manifest?.exports ?? {})) {
      const target = exportTarget(value);
      if (key !== "." && !key.includes("*") && target?.match(/\.tsx?$/u))
        subpathOfModule.set(join(folder, target), key);
    }
    const moduleOfName = new Map<string, string>();
    for (const statement of parseSync(file, readFileSync(file, "utf8")).program
      .body)
      if (
        statement.type === "ExportNamedDeclaration" &&
        statement.source !== null &&
        statement.exportKind !== "type"
      )
        for (const specifier of statement.specifiers)
          if (
            specifier.exportKind !== "type" &&
            nameOf(specifier.exported) === nameOf(specifier.local)
          )
            moduleOfName.set(
              nameOf(specifier.exported),
              join(dirname(file), statement.source.value),
            );
    entries = { moduleOfName, subpathOfModule };
  }
  rootEntriesCache.set(file, entries);
  return entries;
}

export const narrowestEntry: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "Report a value import from the root of a workspace package when the package exports each imported name from a narrower subpath too. The root loads every module that it re-exports, and each test file and each start of a bundle that imports it pays for them.",
    },
    messages: {
      narrower:
        "`{{source}}` loads every module of its root to give {{names}}. Import {{names}} from {{subpaths}}.",
    },
    schema: [],
  },
  create(context) {
    return {
      ImportDeclaration(node: unknown) {
        const statement = node as ModuleStatement;
        const source = statement.source?.value;
        if (
          typeof source !== "string" ||
          source.startsWith(".") ||
          source.startsWith("#") ||
          typeOnly(statement)
        )
          return;
        const specifiers = statement.specifiers ?? [];
        if (specifiers.some(({ type }) => type !== "ImportSpecifier")) return;
        const names = specifiers
          .filter(({ importKind }) => importKind !== "type")
          .map(({ imported }) => String(imported?.name ?? imported?.value));
        if (names.length === 0) return;
        const entries = packageRootEntries(
          resolveSource(source, context.filename),
        );
        if (entries === null) return;
        const subpaths = names.map((name) => {
          const module = entries.moduleOfName.get(name);
          return module === undefined
            ? undefined
            : entries.subpathOfModule.get(module);
        });
        if (subpaths.some((subpath) => subpath === undefined)) return;
        context.report({
          node: node as never,
          messageId: "narrower",
          data: {
            source,
            names: names.map((name) => `\`${name}\``).join(", "),
            subpaths: [...new Set(subpaths)]
              .map((subpath) => `\`${source}${subpath!.slice(1)}\``)
              .join(" and "),
          },
        });
      },
    };
  },
};

export default {
  meta: { name: "zotlit-imports" },
  rules: {
    "no-restricted-module": noRestrictedModule,
    "narrowest-entry": narrowestEntry,
  },
};
