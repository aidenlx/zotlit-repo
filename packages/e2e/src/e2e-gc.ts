import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { desktopStateDir } from "@zotlit/config/memory-gate";

import type { Docker } from "./disk-gc.ts";
import {
  dockerCli,
  folderBytes,
  formatBytes,
  imageUses,
  listTempFolders,
  planImages,
  planTempFolders,
  planVolumes,
  readDockerSizes,
  readListing,
  removeDockerObject,
  removeFolder,
  WORKTREE_PATH_LABEL,
  worktreeId,
} from "./disk-gc.ts";

const HELP = `Usage: pnpm e2e:gc [--dry-run]
       node packages/e2e/src/e2e-gc.ts --worktree <path>

Removes the disk space that e2e runs leave:
- zotlit-e2e-worktree-* volumes whose labelled worktree no longer exists,
- zotlit-e2e image tags other than the current one (pnpm e2e --image-tag) that no run used in the last 24 h (a tag without a use record counts from its creation),
- zotlit-scenario-XXXXXX and zotlit-citation-surfaces-XXXXXX folders older than 24 h in the temp folder, which host tests leave when their process ends before its clean-up (the Scenario database of @zotlit/db-testing and the citation surface tests of @zotlit/obsidian).
A volume or image that a container (running or stopped) uses stays. A volume without a worktree label stays and is listed.
The temp folder step runs first and needs no Docker. When Docker does not answer, the command skips the volume and image steps, prints a warning and exits 0.

--dry-run         Print what it would remove, why it keeps or removes each image tag, and the space it would free.
--worktree <path> Remove only the volumes of the worktree at <path>. The pre-remove hook of wt runs this.`;

const { values } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    worktree: { type: "string" },
    help: { type: "boolean", short: "h", default: false },
  },
});
if (values.help) {
  console.log(HELP);
  process.exit(0);
}
const dryRun = values["dry-run"];
const docker: Docker = dockerCli;
function dockerAnswers(): boolean {
  try {
    docker(["info", "--format", "{{.ServerVersion}}"]);
    return true;
  } catch {
    return false;
  }
}

if (values.worktree !== undefined) {
  if (!dockerAnswers()) {
    console.error("pnpm e2e:gc: Docker is not running, so it removed nothing.");
    process.exit(1);
  }
  const path = values.worktree;
  const plan = planVolumes(readListing(docker), {
    kind: "worktree",
    path,
    id: worktreeId(path),
  });
  for (const name of plan.remove) {
    const refused = dryRun
      ? undefined
      : removeDockerObject(docker, "volume", name);
    console.log(
      refused
        ? `Kept the e2e volume ${name}: ${refused}`
        : `${dryRun ? "Would remove" : "Removed"} the e2e volume ${name} of ${path}.`,
    );
  }
  for (const name of plan.inUse)
    console.log(`Kept the e2e volume ${name}: a container uses it.`);
  process.exit(0);
}

const now = Temporal.Now.instant().epochMilliseconds;
const temp = tmpdir();
const folders = planTempFolders(listTempFolders(temp), now).map((name) =>
  join(temp, name),
);

const verb = dryRun ? "Would remove" : "Removed";
let freed = 0;
const kept: string[] = [];
function report(
  label: string,
  bytes: number,
  remove: () => string | undefined,
) {
  const refused = dryRun ? undefined : remove();
  if (refused) {
    kept.push(`${label}: ${refused}`);
    return;
  }
  freed += bytes;
  console.log(`${verb} ${label} (${formatBytes(bytes)})`);
}
for (const folder of folders)
  report(`folder ${folder}`, folderBytes(folder), () => {
    removeFolder(folder);
    return undefined;
  });

let unlabelled: string[] = [];
let sizes = new Map<string, number>();
if (dockerAnswers()) {
  const { getWorkspaceRoot } = await import("@zotlit/scripts/package-roots");
  const { runImage } = await import("./container-launch.ts");
  const currentTag = runImage(await getWorkspaceRoot(import.meta.dirname)).tag;

  const listing = readListing(docker);
  sizes = readDockerSizes(docker);
  const volumes = planVolumes(listing, {
    kind: "removed-worktrees",
    pathExists: existsSync,
  });
  const labels = new Map(
    listing.volumes.map((v) => [v.name, v.labels[WORKTREE_PATH_LABEL]]),
  );
  const uses = imageUses(desktopStateDir(), now);
  for (const name of volumes.remove)
    report(`volume ${name} of ${labels.get(name)}`, sizes.get(name) ?? 0, () =>
      removeDockerObject(docker, "volume", name),
    );
  for (const { ref, remove, reason } of planImages(listing, currentTag, uses)) {
    if (!remove) {
      kept.push(`image ${ref}: ${reason}`);
      continue;
    }
    report(`image ${ref}: ${reason}`, sizes.get(ref) ?? 0, () => {
      const refused = removeDockerObject(docker, "image", ref);
      if (!refused) uses.forget(ref);
      return refused;
    });
  }
  for (const name of volumes.inUse)
    kept.push(`volume ${name}: a container uses it`);
  unlabelled = volumes.unlabelled;
} else
  console.warn(
    "warning: Docker does not answer, so pnpm e2e:gc skipped the volume and image steps. Start Docker and run it again to remove them.",
  );

if (kept.length > 0)
  console.log(`Kept:\n${kept.map((line) => `  ${line}`).join("\n")}`);
if (unlabelled.length > 0)
  console.log(
    `Kept these volumes because they name no worktree. Remove one with docker volume rm when its worktree is gone:\n${unlabelled
      .map((name) => `  ${name} (${formatBytes(sizes.get(name) ?? 0)})`)
      .join("\n")}`,
  );
console.log(`${dryRun ? "Would free" : "Freed"} ${formatBytes(freed)}.`);
