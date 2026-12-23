#!/usr/bin/env node
import type { PublishedPluginName } from "#shell/plugins";
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { getWorkspaceRoot } from "#package-roots";
import { generateShell, lockShell } from "#shell/generate";
import { PUBLISHED_PLUGINS } from "#shell/plugins";

const values = await yargs(hideBin(process.argv))
  .usage(
    "$0 --out <folder> [options]\n\nWrite the publish shell of a plugin into a folder.",
  )
  .version(false)
  .option("plugin", {
    type: "string",
    default: "desktop",
    requiresArg: true,
    describe: `one of ${Object.keys(PUBLISHED_PLUGINS).join(", ")}`,
  })
  .option("version", {
    type: "string",
    requiresArg: true,
    describe: "the plugin version; defaults to the version of its app",
  })
  .option("out", {
    type: "string",
    requiresArg: true,
    describe: "the folder to write the shell into",
  })
  .option("bundle", {
    type: "string",
    requiresArg: true,
    describe:
      "the bundle package: its address in the package store, or file:<absolute path of a tarball>",
  })
  .option("no-lock", {
    type: "boolean",
    default: false,
    describe: "write no lockfile",
  })
  .parserConfiguration({
    "boolean-negation": false,
    "duplicate-arguments-array": false,
  })
  .strict()
  .demandCommand(0, 0)
  .parse();

if (!(values.plugin in PUBLISHED_PLUGINS)) {
  console.error(
    `--plugin must be one of ${Object.keys(PUBLISHED_PLUGINS).join(", ")}.`,
  );
  process.exit(1);
}
if (!values.out) {
  console.error("--out names the folder to write the shell into.");
  process.exit(1);
}
if (!values.bundle) {
  console.error("--bundle names the bundle package of the shell.");
  process.exit(1);
}
const plugin = values.plugin as PublishedPluginName;
const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const version =
  values.version ??
  (
    JSON.parse(
      await readFile(
        join(workspaceRoot, PUBLISHED_PLUGINS[plugin].app, "package.json"),
        "utf8",
      ),
    ) as { version: string }
  ).version;
const outDir = resolve(values.out);

await generateShell({
  plugin,
  version,
  bundle: values.bundle,
  outDir,
  workspaceRoot,
});
if (!values["no-lock"]) await lockShell(outDir);
console.log(`Wrote the ${plugin} shell for ${version} to ${outDir}.`);
