#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { regex } from "@zotlit/config/regex";

import { listsComponent } from "#component-registry";
import { unimportedStylesheets } from "#stylesheet-importers";

const root = resolve(import.meta.dirname, "../../..");
const tracked = execFileSync(
  "git",
  ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
  { cwd: root, encoding: "utf8", maxBuffer: 1 << 26 },
)
  .split("\0")
  .filter(
    (file) =>
      /^(?:apps|packages)\/[^/]+\//.test(file) && existsSync(join(root, file)),
  );
const read = (file: string) => readFileSync(join(root, file), "utf8");
const errors: string[] = [];

const stylesheet = /^(?:apps|packages)\/[^/]+\/src\/.*\.css$/;
for (const file of await unimportedStylesheets(
  root,
  tracked.filter((file) => /\.(?:[cm]?[jt]sx?|css)$/.test(file)),
  tracked.filter((name) => stylesheet.test(name)),
))
  errors.push(`${file} has no importer: import it from the file that owns it`);

const utilities = {
  text: ["text", "xs"],
  leading: ["leading", "none"],
  tracking: ["tracking", "normal"],
  "font-weight": ["font", "thin"],
  radius: ["rounded", "none"],
  shadow: ["shadow", "none"],
  ease: ["ease", "linear"],
  animate: ["animate", "none"],
} as const;
const surfaces = [
  {
    merger: "apps/docs/src/lib/cn.ts",
    name: "cn",
    prefix: "",
    themes: ["apps/docs/src/design-tokens.css", "apps/docs/src/styles.css"],
  },
  {
    merger: "packages/plugin-kernel/src/tw.ts",
    name: "cn",
    prefix: "zt:",
    themes: ["packages/obsidian-kit/src/theme.css"],
  },
];

function isMerger(value: unknown): value is (classes: string) => string {
  return typeof value === "function";
}

const token = regex("^\\s*--([a-z0-9-]+):", "gm");
const namespaceOf = (variable: string) =>
  Object.keys(utilities).find(
    (namespace) =>
      variable.startsWith(`${namespace}-`) &&
      variable.length > namespace.length + 1,
  );
for (const { merger, name, prefix, themes } of surfaces) {
  const loaded: unknown = await import(pathToFileURL(join(root, merger)).href);
  const merge: unknown =
    typeof loaded === "object" && loaded !== null
      ? Reflect.get(loaded, name)
      : undefined;
  if (!isMerger(merge)) throw new Error(`${merger} exports no ${name}()`);
  for (const theme of themes)
    for (const [, variable = ""] of read(theme).matchAll(token)) {
      const namespace = namespaceOf(variable);
      if (namespace === undefined) continue;
      const value = variable.slice(namespace.length + 1);
      const [utility, probe] = utilities[namespace as keyof typeof utilities];
      const last = `${prefix}${utility}-${probe}`;
      if (merge(`${prefix}${utility}-${value} ${last}`) !== last)
        errors.push(
          `${theme} defines --${namespace}-${value}, but ${merger} keeps ${prefix}${utility}-${value} beside ${last}: add "${value}" to its class groups`,
        );
    }
}

const kits = [
  {
    registry: "apps/docs/registry.json",
    folder: "apps/docs/src/components/ui/",
  },
  {
    registry: "packages/obsidian-kit/registry.json",
    folder: "packages/obsidian-kit/src/components/",
  },
];
for (const { registry, folder } of kits) {
  const listed = read(registry);
  const base = registry.replace("registry.json", "");
  for (const file of tracked)
    if (
      file.startsWith(folder) &&
      /(?<!\.test)\.tsx$/.test(file) &&
      !listsComponent(listed, file.slice(base.length))
    )
      errors.push(`${file} has no item in ${registry}: add one`);
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  process.exit(1);
}
