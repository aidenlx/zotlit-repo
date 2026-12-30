import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { getWorkspaceRoot } from "@zotlit/scripts/package-roots";
import pin from "@zotlit/scripts/pristine-zotero.json" with { type: "json" };

import { ensureImage, runImage } from "./container-launch.ts";
import { passDiskGate } from "./disk-gc.ts";

const args = await yargs(hideBin(process.argv))
  .usage(
    "$0 --output <folder>\n\nBuild the package @zotlit/pristine-zotero in the Run Container image: start the Zotero release of packages/scripts/upstream/pristine-zotero/zotero.json on an empty data directory, and write pristine-zotero.tgz.",
  )
  .option("output", {
    type: "string",
    requiresArg: true,
    demandOption: true,
    describe: "the folder that gets the tarball",
  })
  .strict()
  .demandCommand(0, 0)
  .version(false)
  .parse();

const workspaceRoot = await getWorkspaceRoot(import.meta.dirname);
const output = resolve(args.output);
mkdirSync(output, { recursive: true });

passDiskGate("harvest-pristine-zotero", workspaceRoot);
const image = runImage(workspaceRoot, pin.version);
ensureImage(image);
const hostUid = process.getuid?.() ?? 0;
const hostGid = process.getgid?.() ?? 0;

execFileSync(
  "docker",
  [
    "run",
    "--rm",
    "--init",
    "--network=none",
    "--user",
    `${hostUid !== 0 ? hostUid : 1000}:${hostGid !== 0 ? hostGid : 1000}`,
    "--memory=4g",
    "--shm-size=1g",
    "--mount",
    `type=bind,source=${workspaceRoot},target=/source,readonly`,
    "--mount",
    `type=bind,source=${output},target=/results`,
    "--workdir",
    "/tmp",
    "--entrypoint",
    "bash",
    image.tag,
    "-c",
    `set -euo pipefail
mkdir -m 700 "$HOME" "$XDG_RUNTIME_DIR"
exec {display}< <(exec Xvfb -displayfd 1 -screen 0 1280x1024x24 -noreset 2>/dev/null)
read -r number <&"$display"
export DISPLAY=":$number"
node /source/packages/scripts/scripts/harvest-pristine-zotero.ts --output /results`,
  ],
  { stdio: ["ignore", "inherit", "inherit"] },
);
