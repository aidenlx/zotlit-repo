import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";

import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

import type { DockerListing } from "./disk-gc.ts";
import {
  MIN_FREE_BYTES,
  TEMP_FOLDER_MAX_AGE_MS,
  WORKTREE_PATH_LABEL,
  IMAGE_KEEP_AFTER_USE_MS,
  diskGateMessage,
  ensureWorktreeVolume,
  imageUses,
  listTempFolders,
  parseDockerSize,
  planImages,
  planTempFolders,
  planVolumes,
  readImageUses,
  recordImageUse,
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
      { ref: "zotlit-e2e:current", id: "aaa", createdMs: 0 },
      { ref: "zotlit-e2e:old", id: "bbb", createdMs: 0 },
      { ref: "node:24", id: "ccc", createdMs: 0 },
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
  const now = 10 * IMAGE_KEEP_AFTER_USE_MS;
  const recent = now - IMAGE_KEEP_AFTER_USE_MS + 1;
  const old = now - IMAGE_KEEP_AFTER_USE_MS - 1;
  const plan = (
    image: { createdMs: number },
    lastUsedMs: Map<string, number> = new Map(),
    containers: DockerListing["containers"] = [],
  ) =>
    planImages(
      listing({
        containers,
        images: [
          { ref: "zotlit-e2e:current", id: "aaa", createdMs: old },
          { ref: "zotlit-e2e:other", id: "bbb", ...image },
          { ref: "node:24", id: "ccc", createdMs: old },
        ],
      }),
      "zotlit-e2e:current",
      { lastUsedMs, now },
    );
  const other = (decisions: ReturnType<typeof plan>) =>
    decisions.find((d) => d.ref === "zotlit-e2e:other");

  it("keeps the current tag and leaves other repositories alone", () => {
    expect(plan({ createdMs: old }).map((d) => d.ref)).toEqual([
      "zotlit-e2e:current",
      "zotlit-e2e:other",
    ]);
    expect(plan({ createdMs: old })[0]).toMatchObject({
      remove: false,
      reason: "the current tag",
    });
  });

  it("keeps a tag that a container uses", () => {
    expect(
      other(
        plan({ createdMs: old }, new Map(), [
          { image: "sha256:bbb0123", mounts: [] },
        ]),
      ),
    ).toMatchObject({ remove: false, reason: "a container uses it" });
  });

  it("keeps a tag used in the last 24 h and removes one used before", () => {
    expect(
      other(plan({ createdMs: old }, new Map([["zotlit-e2e:other", recent]]))),
    ).toMatchObject({ remove: false, reason: stringContaining("used") });
    expect(
      other(plan({ createdMs: recent }, new Map([["zotlit-e2e:other", old]]))),
    ).toMatchObject({ remove: true, reason: stringContaining("used") });
  });

  it("uses the creation time of a tag that has no use record", () => {
    expect(other(plan({ createdMs: recent }))).toMatchObject({
      remove: false,
      reason: stringContaining("created"),
    });
    expect(other(plan({ createdMs: old }))).toMatchObject({
      remove: true,
      reason: stringContaining("created"),
    });
  });

  it("keeps a tag at exactly 24 h", () => {
    const edge = now - IMAGE_KEEP_AFTER_USE_MS;
    expect(other(plan({ createdMs: edge }))?.remove).toBe(false);
  });
});

describe("planTempFolders", () => {
  it("removes old folders with the names that host tests leave", () => {
    const now = 10 * TEMP_FOLDER_MAX_AGE_MS;
    const old = now - TEMP_FOLDER_MAX_AGE_MS - 1;
    expect(
      planTempFolders(
        [
          { name: "zotlit-scenario-AbC123", mtimeMs: old },
          { name: "zotlit-citation-surfaces-x1Y2z3", mtimeMs: old },
          { name: "zotlit-replica-x1Y2z3", mtimeMs: old },
          { name: "zotlit-zotero-Q9q9Q9", mtimeMs: old },
          { name: "zotlit-scenario-new000", mtimeMs: now },
          { name: "zotlit-desktop-501", mtimeMs: old },
          { name: "zotlit-replica-full-AbC123", mtimeMs: old },
          { name: "zotlit-probe-AbC123", mtimeMs: old },
        ],
        now,
      ),
    ).toEqual(["zotlit-scenario-AbC123", "zotlit-citation-surfaces-x1Y2z3"]);
  });
});

describe("listTempFolders", () => {
  it("lists the folders with a temp folder name and skips files and other names", () => {
    const dir = mkdtempSync(join(tmpdir(), "disk-gc-test-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    for (const name of [
      "zotlit-scenario-AbC123",
      "zotlit-citation-surfaces-x1Y2z3",
      "zotlit-probe-AbC123",
    ])
      mkdirSync(join(dir, name));
    writeFileSync(join(dir, "zotlit-scenario-file00"), "");
    expect(
      listTempFolders(dir)
        .map((entry) => entry.name)
        .toSorted(),
    ).toEqual(["zotlit-citation-surfaces-x1Y2z3", "zotlit-scenario-AbC123"]);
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
      if (command === "image inspect")
        return JSON.stringify([
          {
            RepoTags: ["zotlit-e2e:current", "zotlit-e2e:old"],
            Created: "1970-01-01T00:00:00Z",
          },
        ]);
      if (command === "image rm")
        throw Object.assign(new Error("refused"), {
          stderr: "conflict: image is in use",
        });
      return "";
    };
    const forgotten: string[] = [];
    expect(
      startOfRunGc(docker, {
        currentTag: "zotlit-e2e:current",
        pathExists: removedWorktrees.pathExists,
        uses: {
          lastUsedMs: new Map(),
          forget: (ref) => forgotten.push(ref),
          now: 10 * IMAGE_KEEP_AFTER_USE_MS,
        },
      }),
    ).toEqual([volume(gone)]);
    expect(calls).toContainEqual(["volume", "rm", volume(gone)]);
    expect(calls).toContainEqual(["image", "rm", "zotlit-e2e:old"]);
    expect(forgotten).toEqual([]);
  });

  it("forgets the use record of a removed tag", () => {
    const docker = (args: string[]) => {
      const command = args.slice(0, 2).join(" ");
      if (command === "image ls")
        return ["current", "old"]
          .map((Tag, i) =>
            JSON.stringify({ Repository: "zotlit-e2e", Tag, ID: String(i) }),
          )
          .join("\n");
      if (command === "image inspect")
        return JSON.stringify([
          {
            RepoTags: ["zotlit-e2e:current", "zotlit-e2e:old"],
            Created: "2026-11-01T00:00:00.123456789Z",
          },
        ]);
      return "";
    };
    const forgotten: string[] = [];
    expect(
      startOfRunGc(docker, {
        currentTag: "zotlit-e2e:current",
        pathExists: () => true,
        uses: {
          lastUsedMs: new Map(),
          forget: (ref) => forgotten.push(ref),
          now: Temporal.Instant.from("2026-11-30T00:00:00Z").epochMilliseconds,
        },
      }),
    ).toEqual(["zotlit-e2e:old"]);
    expect(forgotten).toEqual(["zotlit-e2e:old"]);
  });
});

describe("image use records", () => {
  it("records a tag, reads its time back and forgets it", () => {
    const stateDir = mkdtempSync(join(tmpdir(), "disk-gc-test-"));
    onTestFinished(() => rmSync(stateDir, { recursive: true, force: true }));
    expect(readImageUses(stateDir)).toEqual(new Map());
    recordImageUse(stateDir, "zotlit-e2e:abc");
    recordImageUse(stateDir, "zotlit-e2e:def");
    const uses = imageUses(stateDir, 0);
    expect([...uses.lastUsedMs.keys()].toSorted()).toEqual([
      "zotlit-e2e:abc",
      "zotlit-e2e:def",
    ]);
    expect(uses.lastUsedMs.get("zotlit-e2e:abc")).toBeTypeOf("number");
    uses.forget("zotlit-e2e:abc");
    expect([...readImageUses(stateDir).keys()]).toEqual(["zotlit-e2e:def"]);
  });
});

describe("ensureWorktreeVolume", () => {
  const name = volume(live);
  const run = (existing: string) => {
    const calls: string[][] = [];
    ensureWorktreeVolume(
      (args) => {
        calls.push(args);
        return args[1] === "ls" ? existing : "";
      },
      name,
      live,
    );
    return calls.filter((args) => args[1] === "create");
  };

  it("creates the volume with the worktree label when it is absent", () => {
    expect(run(`${name}-other`)).toEqual([
      ["volume", "create", "--label", `${WORKTREE_PATH_LABEL}=${live}`, name],
    ]);
  });

  it("keeps an existing volume", () => {
    expect(run(`${volume(gone)}\n${name}`)).toEqual([]);
  });
});
