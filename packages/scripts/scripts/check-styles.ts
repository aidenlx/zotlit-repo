#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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

const importers = tracked
  .filter((file) => /\.(?:[cm]?[jt]sx?|css)$/.test(file))
  .map(read)
  .join("\n");
const stylesheet = /^(?:apps|packages)\/[^/]+\/src\/.*\.css$/;
for (const file of tracked.filter((name) => stylesheet.test(name)))
  if (
    !new RegExp(`["/#]${basename(file).replaceAll(".", "\\.")}["?]`).test(
      importers,
    )
  )
    errors.push(
      `${file} has no importer: import it from the file that owns it`,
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
const token = new RegExp(
  `^\\s*--(${Object.keys(utilities).join("|")})-([a-z0-9-]+):`,
  "gm",
);
for (const { merger, name, prefix, themes } of surfaces) {
  const merge = (await import(pathToFileURL(join(root, merger)).href))[
    name
  ] as (classes: string) => string;
  for (const theme of themes)
    for (const [, namespace, value] of read(theme).matchAll(token)) {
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
      !listed.includes(`"${file.slice(base.length)}"`)
    )
      errors.push(`${file} has no item in ${registry}: add one`);
}

if (errors.length > 0) {
  for (const error of errors) console.error(error);
  process.exit(1);
}
