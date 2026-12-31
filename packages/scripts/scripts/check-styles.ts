#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { loadOxlintConfig } from "@zotlit/config/oxlint-configs";
import { writingOf } from "@zotlit/config/oxlint-package-writing";
import { rawInset, rawInsetMessage } from "@zotlit/config/raw-inset";
import { regex } from "@zotlit/config/regex";

import { listsComponent } from "#component-registry";
import { bareVariables, undefinedVariables } from "#css-variables";
import { OBSIDIAN_RUNTIME_VERSION } from "#obsidian-runtime";
import obsidian from "#obsidian-variables" with { type: "json" };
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

// A cursor that must hold over every element while a drag runs is the one use of !important.
const blankComment = (comment: string) => comment.replaceAll(/[^\n]/g, " ");
const coveredBottom = "packages/obsidian-kit/src/covered-bottom.css";
const adviceFor = async (file: string) => {
  const [workspace] = file.split("/src/");
  const config = await loadOxlintConfig(`${workspace}/oxlint.config.ts`);
  return writingOf({ ...config, filename: file });
};
const applied = regex("@apply\\s+([^;{}]+)", "g");
for (const file of tracked.filter((name) => stylesheet.test(name))) {
  const css = read(file).replaceAll(/\/\*[\s\S]*?\*\//g, blankComment);
  for (const { index } of css.matchAll(/!\s*important/gi)) {
    const start =
      Math.max(
        css.lastIndexOf(";", index),
        css.lastIndexOf("{", index),
        css.lastIndexOf("}", index),
      ) + 1;
    const declaration = css.slice(start, index).trim();
    if (/^cursor\s*:/i.test(declaration)) continue;
    errors.push(
      `${file}:${css.slice(0, index).split("\n").length} declares "${declaration}" with !important, which a user snippet cannot override: ${(await adviceFor(file)).insteadOfImportant}`,
    );
  }
  if (file !== coveredBottom)
    for (const { index, 0: name } of css.matchAll(rawInset))
      errors.push(
        `${file}:${css.slice(0, index).split("\n").length} ${rawInsetMessage(name, await adviceFor(file))}`,
      );
  for (const { index, 1: list = "" } of css.matchAll(applied))
    for (const utility of list.trim().split(/\s+/))
      if (utility.endsWith("!") || /(?:^|:)!/.test(utility))
        errors.push(
          `${file}:${css.slice(0, index).split("\n").length} applies "${utility}" with the important modifier, which a user snippet cannot override: ${(await adviceFor(file)).insteadOfImportant}`,
        );
}

if (obsidian.version !== OBSIDIAN_RUNTIME_VERSION)
  errors.push(
    `packages/scripts/lib/obsidian-variables.json lists Obsidian ${obsidian.version}, not ${OBSIDIAN_RUNTIME_VERSION}: run node packages/scripts/scripts/obsidian-variables.ts`,
  );
const inObsidian =
  /^(?:apps\/(?!zotero\/)|packages\/)[^/]+\/src\/(?!.*(?:__fixtures__|\.(?:browser-)?test\.)).*\.(?:css|tsx?)$/;
const obsidianSources = tracked
  .filter((file) => inObsidian.test(file))
  .map((path) => ({ path, text: read(path) }));
for (const { path, line, name } of bareVariables(obsidianSources))
  errors.push(
    `${path}:${line} puts ${name} in square brackets, which Tailwind writes as the bare name, so the declaration has no effect: write it in parentheses, such as bg-(${name})`,
  );
for (const { path, line, name } of undefinedVariables(
  obsidianSources,
  obsidian.variables,
))
  errors.push(
    `${path}:${line} reads ${name}, which neither Obsidian ${obsidian.version} nor ZotLit defines, so the declaration has no effect: read a variable that Obsidian defines, such as --highlight-background for matched text (the obsidian-css skill, "Obsidian's variables", tells how to list them), use the utility of a @theme name, or give a fallback when only a theme defines it`,
  );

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
    merger: "packages/plugin-kernel/src/tw.ts",
    name: "cn",
    prefix: "zt:",
    themes: ["packages/obsidian-kit/src/theme.css"],
  },
  {
    merger: "apps/zotero/src/prefs/ui/cn.ts",
    name: "cn",
    prefix: "zt:",
    themes: ["apps/zotero/src/prefs/ui/theme.css"],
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
    registry: "packages/obsidian-kit/registry.json",
    folder: "packages/obsidian-kit/src/components/",
  },
  {
    registry: "apps/zotero/registry.json",
    folder: "apps/zotero/src/prefs/ui/",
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
