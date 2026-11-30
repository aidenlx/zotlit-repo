import { describe, expect, it } from "vitest";

import type { DockerListing } from "./disk-gc.ts";
import {
  MIN_FREE_BYTES,
  TEMP_FOLDER_MAX_AGE_MS,
  WORKTREE_PATH_LABEL,
  diskGateMessage,
  parseDockerSize,
  planImages,
  planTempFolders,
  planVolumes,
  startOfRunGc,
  worktreeId,
  worktreeVolumeName,
} from "./disk-gc.ts";

const live = "/worktrees/live";
const gone = "/worktrees/gone";
const volume = (path: string) => worktreeVolumeName("arm64", 501, path);

function listing(overrides: Partial<DockerListing> = {}): DockerListing {
  return {
    volumes: [
      { name: volume(live), labels: { [WORKTREE_PATH_LABEL]: live } },
      { name: volume(gone), labels: { [WORKTREE_PATH_LABEL]: gone } },
      { name: "zotlit-e2e-worktree-arm64-u501-0123456789ab", labels: {} },
      { name: "zotlit-e2e-pnpm-arm64-u501", labels: {} },
    ],
    containers: [],
    images: [
      { ref: "zotlit-e2e:current", id: "aaa" },
      { ref: "zotlit-e2e:old", id: "bbb" },
      { ref: "node:24", id: "ccc" },
    ],
    ...overrides,
  };
}

const removedWorktrees = {
  kind: "removed-worktrees" as const,
  pathExists: (path: string) => path === live,
};

describe("planVolumes", () => {
  it("removes the volume of a removed worktree and keeps the unlabelled one", () => {
    expect(planVolumes(listing(), removedWorktrees)).toEqual({
      remove: [volume(gone)],
      unlabelled: ["zotlit-e2e-worktree-arm64-u501-0123456789ab"],
      inUse: [],
    });
  });

  it("keeps a volume that a running or stopped container mounts", () => {
    const plan = planVolumes(
      listing({
        containers: [
          { image: "zotlit-e2e:current", mounts: ["x", volume(gone)] },
        ],
      }),
      removedWorktrees,
    );
    expect(plan.remove).toEqual([]);
    expect(plan.inUse).toEqual([volume(gone)]);
  });

  it("removes the volume of one worktree by its label or by its name", () => {
    const unlabelled = { name: volume(live), labels: {} };
    for (const volumes of [listing().volumes, [unlabelled]])
      expect(
        planVolumes(listing({ volumes }), {
          kind: "worktree",
          path: live,
          id: worktreeId(live),
        }).remove,
      ).toEqual([volume(live)]);
  });
});

describe("planImages", () => {
  it("removes the e2e tags that are not current and that no container uses", () => {
    expect(planImages(listing(), "zotlit-e2e:current")).toEqual([
      "zotlit-e2e:old",
    ]);
    expect(
      planImages(
        listing({ containers: [{ image: "sha256:bbb0123", mounts: [] }] }),
        "zotlit-e2e:current",
      ),
    ).toEqual([]);
  });
});

describe("planTempFolders", () => {
  it("removes old folders with the names that the e2e and Fixture tools make", () => {
    const now = 10 * TEMP_FOLDER_MAX_AGE_MS;
    const old = now - TEMP_FOLDER_MAX_AGE_MS - 1;
    expect(
      planTempFolders(
        [
          { name: "zotlit-scenario-AbC123", mtimeMs: old },
          { name: "zotlit-replica-x1Y2z3", mtimeMs: old },
          { name: "zotlit-zotero-Q9q9Q9", mtimeMs: old },
          { name: "zotlit-scenario-new000", mtimeMs: now },
          { name: "zotlit-desktop-501", mtimeMs: old },
          { name: "zotlit-replica-full-AbC123", mtimeMs: old },
          { name: "zotlit-probe-AbC123", mtimeMs: old },
        ],
        now,
      ),
    ).toEqual([
      "zotlit-scenario-AbC123",
      "zotlit-replica-x1Y2z3",
      "zotlit-zotero-Q9q9Q9",
    ]);
  });
});

describe("diskGateMessage", () => {
  it("names pnpm e2e:gc below the limit and passes at the limit", () => {
    expect(diskGateMessage("pnpm e2e", MIN_FREE_BYTES - 1)).toContain(
      "pnpm e2e:gc",
    );
    expect(diskGateMessage("pnpm e2e", MIN_FREE_BYTES)).toBeUndefined();
  });
});

describe("parseDockerSize", () => {
  it("reads the decimal units of docker system df", () => {
    expect(parseDockerSize("3.5GB")).toBe(3.5e9);
    expect(parseDockerSize("4.1kB")).toBe(4100);
    expect(parseDockerSize("0B")).toBe(0);
  });
});

describe("startOfRunGc", () => {
  it("removes through a fake docker CLI and counts a refused removal as kept", () => {
    const calls: string[][] = [];
    const docker = (args: string[]) => {
      calls.push(args);
      const command = args.slice(0, 2).join(" ");
      if (command === "volume ls")
        return listing()
          .volumes.map((v) => v.name)
          .join("\n");
      if (command === "volume inspect")
        return JSON.stringify(
          listing().volumes.map((v) => ({ Name: v.name, Labels: v.labels })),
        );
      if (command === "ps --all") return "";
      if (command === "image ls")
        return ["current", "old"]
          .map((Tag, i) =>
            JSON.stringify({ Repository: "zotlit-e2e", Tag, ID: String(i) }),
          )
          .join("\n");
      if (command === "image rm")
        throw Object.assign(new Error("refused"), {
          stderr: "conflict: image is in use",
        });
      return "";
    };
    expect(
      startOfRunGc(docker, "zotlit-e2e:current", removedWorktrees.pathExists),
    ).toEqual([volume(gone)]);
    expect(calls).toContainEqual(["volume", "rm", volume(gone)]);
    expect(calls).toContainEqual(["image", "rm", "zotlit-e2e:old"]);
  });
});
