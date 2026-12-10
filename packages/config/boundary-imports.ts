import { readFileSync } from "node:fs";
import type { EcmaScriptModule } from "oxc-parser";
import { parseSync } from "oxc-parser";

import { resolveSource } from "./oxlint-ast.ts";

export function boundaryImports() {
  const modules = new Map<string, EcmaScriptModule>();
  function readModule(path: string) {
    let mod = modules.get(path);
    if (!mod) {
      try {
        mod = parseSync(path, readFileSync(path, "utf8")).module;
        modules.set(path, mod);
      } catch {
        return undefined;
      }
    }
    return mod;
  }
  function exportsName(
    path: string,
    name: string,
    seen = new Set<string>(),
  ): boolean {
    if (seen.has(path)) return false;
    seen.add(path);
    const mod = readModule(path);
    return (
      mod?.staticExports.some((statement) =>
        statement.entries.some(
          (entry) =>
            entry.exportName.name === name ||
            (String(entry.importName.kind) === "AllButDefault" &&
              entry.moduleRequest &&
              exportsName(
                resolveSource(entry.moduleRequest.value, path),
                name,
                seen,
              )),
        ),
      ) ?? false
    );
  }
  function resolveImport(
    { source, name }: { source: string; name: string },
    importer: string,
    seen = new Set<string>(),
  ): string | undefined {
    if (source === "effect" || source.startsWith("effect/"))
      return [
        source.slice("effect".length).replace(/^\//u, ""),
        name === "*" ? "" : name,
      ]
        .filter(Boolean)
        .join(".");
    if (
      !source.startsWith(".") &&
      !source.startsWith("#") &&
      !source.startsWith("@zotlit/")
    )
      return undefined;
    const path = resolveSource(source, importer);
    const key = `${path}#${name}`;
    if (seen.has(key)) return undefined;
    seen.add(key);
    const mod = readModule(path);
    if (!mod) return undefined;
    const entries = mod.staticExports.flatMap((statement) => statement.entries);
    const explicit = entries.find((entry) => entry.exportName.name === name);
    const candidates = explicit
      ? [explicit]
      : entries.filter(
          (entry) => String(entry.importName.kind) === "AllButDefault",
        );
    for (const entry of candidates) {
      if (entry.moduleRequest) {
        if (
          String(entry.importName.kind) === "AllButDefault" &&
          !exportsName(resolveSource(entry.moduleRequest.value, path), name)
        )
          continue;
        const resolved = resolveImport(
          {
            source: entry.moduleRequest.value,
            name:
              String(entry.importName.kind) === "All"
                ? "*"
                : (entry.importName.name ?? name),
          },
          path,
          seen,
        );
        if (resolved !== undefined) return resolved;
      } else {
        for (const imported of mod.staticImports) {
          const spec = imported.entries.find(
            (item) => item.localName.value === entry.localName.name,
          );
          if (spec)
            return resolveImport(
              {
                source: imported.moduleRequest.value,
                name: spec.importName.name ?? "*",
              },
              path,
              seen,
            );
        }
      }
    }
    return undefined;
  }
  return resolveImport;
}
