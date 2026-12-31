import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { parseSync, Visitor } from "oxc-parser";

function resolve(path, specifier) {
  if (specifier.startsWith("."))
    return posix.join(posix.dirname(path), specifier);
  if (specifier.startsWith("#"))
    return posix.join(path.split("/src/")[0], "src", specifier.slice(1));
  return specifier.replace(/^@zotlit\/([^/]+)\//, "packages/$1/src/");
}

export function checkWindowImports(
  paths,
  read = (path) => readFileSync(path, "utf8"),
) {
  const modules = new Set(
    paths.filter(
      (path) =>
        /^(?:apps|packages)\/[^/]+\/src\/.+\.[cm]?[jt]sx?$/.test(path) &&
        !/(?:\/__fixtures__\/|\.(?:test|bench)\.tsx?$)/.test(path),
    ),
  );
  const visited = new Set();
  function visit(path, chain) {
    if (
      /^packages\/citations\/src\/worker\/(?:citation-reader(?:-obsidian)?\/|citation-index\/(?:scan-note|pandoc)\.ts)/.test(
        path,
      )
    )
      throw new Error(
        `Window imports the citation scanner in ${[...chain, path].join(" -> ")}`,
      );
    if (!modules.has(path) || visited.has(path)) return;
    visited.add(path);
    const imports = new Set();
    function dependency(node) {
      if (node.importKind === "type" || node.exportKind === "type") return;
      if (
        node.specifiers?.length &&
        node.specifiers.every(
          (s) => s.importKind === "type" || s.exportKind === "type",
        )
      )
        return;
      if (typeof node.source?.value === "string")
        imports.add(resolve(path, node.source.value));
    }
    new Visitor({
      ImportDeclaration: dependency,
      ExportNamedDeclaration: dependency,
      ExportAllDeclaration: dependency,
      ImportExpression: dependency,
    }).visit(parseSync(path, read(path)).program);
    for (const target of imports) visit(target, [...chain, path]);
  }
  for (const path of modules)
    if (
      !path.includes("/worker/") &&
      path !== "packages/citations/src/core/citation-parse/in-process.ts"
    )
      visit(path, []);
}
