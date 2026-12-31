import { globSync, readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { Plugin } from "vite";

export interface EntryGraphRule {
  /** The source file of the entry, relative to the package root. */
  readonly entry: string;
  /** "static" follows static imports and the import() calls that the entry runs while it loads; "all" follows every import(). */
  readonly follow: "static" | "all";
  /** The name of what a module brings that the rule refuses, or undefined; imports holds the ids that the module imports. */
  readonly refuse: (
    id: string,
    imports: readonly string[],
  ) => string | undefined;
  /** What the entry may not reach and what to do instead. */
  readonly fix: string;
}

const path = (id: string) => id.split("?", 1)[0]!.replaceAll("\\", "/");

interface AstNode {
  readonly type: string;
  readonly start: number;
  readonly source?: AstNode & { readonly value?: unknown };
}

const functions = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

/** The import() calls outside every function body: they run while the module loads. */
function loadTimeImports(node: unknown, found: AstNode[] = []): AstNode[] {
  if (Array.isArray(node))
    for (const child of node) loadTimeImports(child, found);
  else if (node !== null && typeof node === "object" && "type" in node) {
    const ast = node as AstNode;
    if (functions.has(ast.type)) return found;
    if (ast.type === "ImportExpression") found.push(ast);
    for (const value of Object.values(node)) loadTimeImports(value, found);
  }
  return found;
}

/** The import chain to a module, from the module that each one was reached through. */
function chain(
  root: string,
  from: ReadonlyMap<string, string | null>,
  id: string,
): string {
  const ids: string[] = [];
  for (let at: string | null = id; at !== null; at = from.get(at) ?? null)
    ids.unshift(relative(root, path(at)));
  return ids.join(" -> ");
}

/** Fails the build when the entry reaches a module that the rule refuses, and prints the import chain. */
export function entryGraph(
  packageRoot: string,
  { entry, follow, refuse, fix }: EntryGraphRule,
): Plugin {
  const root = path(packageRoot);
  const entryPath = `${root}/${entry}`;
  /** The ids of the import() calls that the entry runs while it loads. */
  let loadTime: string[] = [];
  return {
    name: "zotlit-entry-graph",
    buildStart() {
      loadTime = [];
    },
    async transform(code, id) {
      if (follow !== "static" || path(id) !== entryPath) return;
      for (const call of loadTimeImports(this.parse(code, { lang: "ts" }))) {
        const specifier = call.source?.value;
        const resolved =
          typeof specifier === "string"
            ? await this.resolve(specifier, id)
            : null;
        if (resolved === null)
          this.error(
            `${entry} runs an import() that the check cannot follow while it loads, at offset ${call.start}. Call import() inside a function.`,
          );
        loadTime.push(resolved.id);
      }
    },
    buildEnd(error) {
      if (error) return;
      const from = new Map<string, string | null>([[entryPath, null]]);
      const queue = [entryPath];
      const found = new Map<string, string>();
      for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
        const info = this.getModuleInfo(id);
        const imports = info
          ? [...info.importedIds, ...info.dynamicallyImportedIds]
          : [];
        const refused = refuse(path(id), imports);
        if (refused !== undefined && !found.has(refused))
          found.set(refused, id);
        for (const next of follow === "all"
          ? imports
          : id === entryPath
            ? [...(info?.importedIds ?? []), ...loadTime]
            : (info?.importedIds ?? []))
          if (!from.has(next)) {
            from.set(next, id);
            queue.push(next);
          }
      }
      if (!from.has(entryPath) || this.getModuleInfo(entryPath) === null)
        this.error(`The entry graph check found no module ${entryPath}`);
      if (found.size === 0) return;
      this.error(
        [...found]
          .map(
            ([refused, id]) =>
              `${entry} reaches ${refused} through ${follow === "static" ? "the imports that it loads at start" : "its imports"}: ${chain(root, from, id)}. ${fix}`,
          )
          .join("\n"),
      );
    },
  };
}

export interface LazyGraphRule {
  /** The source folder whose import() calls the rule checks, relative to the package root. */
  readonly folder: string;
  readonly refuse: (id: string) => string | undefined;
  /** What an import() may not load and what to do instead. */
  readonly fix: string;
}

/** Fails the build when an import() of the folder loads a module that the rule refuses, itself or through static imports, and prints the import chain. */
export function lazyGraph(
  packageRoot: string,
  { folder, refuse, fix }: LazyGraphRule,
): Plugin {
  const root = path(packageRoot);
  const sources = `${root}/${folder}/`;
  return {
    name: "zotlit-lazy-graph",
    buildEnd(error) {
      if (error) return;
      const callers = [...this.getModuleIds()].filter((id) =>
        path(id).startsWith(sources),
      );
      if (callers.length === 0)
        this.error(`The lazy graph check found no module in ${sources}`);
      for (const caller of callers)
        for (const target of this.getModuleInfo(caller)
          ?.dynamicallyImportedIds ?? []) {
          const from = new Map<string, string | null>([
            [caller, null],
            [target, caller],
          ]);
          const queue = [target];
          for (let id = queue.shift(); id !== undefined; id = queue.shift()) {
            const refused = refuse(path(id));
            if (refused !== undefined)
              this.error(
                `An import() loads ${refused}: ${chain(root, from, id)}. ${fix}`,
              );
            for (const next of this.getModuleInfo(id)?.importedIds ?? [])
              if (!from.has(next)) {
                from.set(next, id);
                queue.push(next);
              }
          }
        }
    },
  };
}

/** The npm package of a module, such as "effect" or "@effect/platform-browser", also for an external id. */
function nodePackageOf(id: string): string | undefined {
  const at = id.lastIndexOf("/node_modules/");
  if (at < 0 && (id.startsWith("/") || id.startsWith("\0") || id.includes(":")))
    return undefined;
  const [first, second] = id
    .slice(at < 0 ? 0 : at + "/node_modules/".length)
    .split("/");
  return first?.startsWith("@") ? `${first}/${second}` : first;
}

/** Effect and its platform packages. */
export const effectPackage = (id: string): string | undefined => {
  const name = nodePackageOf(id);
  return name === "effect" || name?.startsWith("@effect/") ? name : undefined;
};

/** The class mergers of Tailwind classes: cn, and tailwind-merge, which tailwind-variants also brings. */
export const classMerger = (id: string): string | undefined => {
  const name = nodePackageOf(id);
  return name === "cn" || name === "tailwind-merge" ? name : undefined;
};

/** A feature package gives the shell a feature, so it depends on @zotlit/plugin-shell. */
export function featurePackage(
  workspaceRoot: string,
): (id: string) => string | undefined {
  const features = new Map<string, string>();
  for (const manifest of globSync("packages/*/package.json", {
    cwd: workspaceRoot,
  })) {
    const { name, dependencies = {} } = JSON.parse(
      readFileSync(join(workspaceRoot, manifest), "utf8"),
    ) as { name: string; dependencies?: Record<string, string> };
    if (Object.hasOwn(dependencies, "@zotlit/plugin-shell"))
      features.set(`${path(join(workspaceRoot, dirname(manifest)))}/`, name);
  }
  return (id) => {
    for (const [root, name] of features)
      if (
        id.startsWith(root) &&
        !id.slice(root.length).includes("/node_modules/")
      )
        return name;
    return undefined;
  };
}
