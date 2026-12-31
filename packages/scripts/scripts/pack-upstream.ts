#!/usr/bin/env node
import { stat } from "node:fs/promises";
import { join } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { packUpstreamPackage } from "#upstream-package";
import { UPSTREAM_PACKAGES } from "#upstream-packages";

const { output, package: selected } = await yargs(hideBin(process.argv))
  .usage(
    "$0 --output <folder>\n\nBuild each package of packages/scripts/upstream-packages.ts from its pinned commits, and write <name>.tgz.",
  )
  .option("output", {
    type: "string",
    requiresArg: true,
    demandOption: true,
    describe: "the folder that gets the tarballs",
  })
  .option("package", {
    type: "string",
    choices: Object.keys(UPSTREAM_PACKAGES),
    requiresArg: true,
    describe: "build only this package",
  })
  .epilogue(
    `To take newer upstream code, change the commit in upstream-packages.ts, and merge. The publish-packages workflow uploads the tarball to https://packages.zotlit.com/<name>/<commit SHA>.tgz. Then change the address in the catalog of pnpm-workspace.yaml.

To change the code of a package, run pnpm patch @zotlit/<name>@<version> in the repository that installs it. The version comes from the pinned commits. With the version in the command, pnpm refuses the patch after a new pin; without it, pnpm applies the old patch to the new code.

To add a package, add its recipe there, its NOTICE and entries in packages/scripts/upstream/<name>/, and its name in src/package-store/github-oidc.ts of zotlit-admin.`,
  )
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();

for (const [name, recipe] of Object.entries(UPSTREAM_PACKAGES)) {
  if (selected && selected !== name) continue;
  const file = await packUpstreamPackage(name, {
    recipe,
    source: join(import.meta.dirname, "../upstream", name),
    output,
  });
  console.log(`${file}: ${(await stat(file)).size} bytes`);
}
