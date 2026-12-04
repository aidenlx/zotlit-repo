import { compile } from "@tailwindcss/node";
import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import * as nodePath from "node:path";
import { dirname, join, resolve } from "node:path";
import { parseSync } from "vite";

import { literalOf, walkScopes } from "#scope-walk";

const IMPORTS = new Set([
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportAllDeclaration",
  "ImportExpression",
]);

export function workspacePath(
  root: string,
  file: string,
  host: Pick<typeof nodePath, "relative" | "sep"> = nodePath,
): string {
  return host.relative(root, file).split(host.sep).join("/");
}

const workspaceOf = (file: string) => file.split("/").slice(0, 2).join("/");

export async function unimportedStylesheets(
  root: string,
  sources: readonly string[],
  stylesheets: readonly string[],
): Promise<string[]> {
  const imported = new Set<string>();
  const realRoot = realpathSync(root);
  const add = (path: string) =>
    imported.add(workspacePath(realRoot, realpathSync(path)));
  const importSpecifier = (file: string, specifier: string) => {
    const [path = ""] = specifier.split("?");
    if (!path.endsWith(".css")) return;
    const from = join(root, file);
    add(
      path.startsWith(".")
        ? resolve(dirname(from), path)
        : createRequire(from).resolve(path),
    );
  };
  const readByName = (file: string, name: string) => {
    const path = name.replace(/^\.\//, "");
    for (const stylesheet of stylesheets)
      if (
        workspaceOf(stylesheet) === workspaceOf(file) &&
        stylesheet.endsWith(`/${path}`)
      )
        imported.add(stylesheet);
  };
  for (const file of sources) {
    const from = join(root, file);
    const text = readFileSync(from, "utf8");
    if (!text.includes(".css")) continue;
    if (file.endsWith(".css")) {
      await compile(text, {
        base: dirname(from),
        from,
        onDependency: add,
      }).catch(() => {});
      continue;
    }
    const test = /\.test\.[cm]?[jt]sx?$/.test(file);
    walkScopes(parseSync(file, text).program, ({ node, parent, key }) => {
      if (node.type !== "Literal" && node.type !== "TemplateLiteral") return;
      const value = literalOf(node);
      if (value === undefined) return;
      if (parent && IMPORTS.has(parent.type) && key === "source")
        importSpecifier(file, value);
      else if (!test && value.endsWith(".css")) readByName(file, value);
    });
  }
  return stylesheets.filter((file) => !imported.has(file));
}
