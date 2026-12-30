import { cp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  acquireDesktopSlotOrExit,
  SILENCE_LIMIT_MS,
} from "@zotlit/scripts/desktop-slot";

import { captureScenes } from "./capture.ts";
import type { FixtureIdentity } from "./fixture.ts";
import { buildUiFixture, readFixture } from "./fixture.ts";
import { startInstance } from "./instance.ts";
import { OBSIDIAN_DIRS, PLUGIN_IDS } from "./paths.ts";
import { SCENES } from "./scenes.ts";
import type { Target } from "./target.ts";

const APP_OF: Record<(typeof PLUGIN_IDS)[number], string> = {
  zotlit: "obsidian",
  "zotlit-reader": "reader",
  "zotlit-resources": "resources",
  "zotlit-reader-pack": "reader-pack",
};

export async function requireFixture(): Promise<FixtureIdentity> {
  const found = await readFixture();
  if (!found) throw new Error("no Fixture yet: run ui-diff fixture first");
  return found;
}

export const obsidianTarget: Target = {
  dirs: OBSIDIAN_DIRS,
  buildSteps: [
    "pnpm --filter @zotlit/obsidian build:dev",
    "pnpm exec turbo run build:dev --filter=@zotlit/reader",
    "pnpm --filter @zotlit/resources build:dev",
    "pnpm exec turbo run build:dev --filter=@zotlit/reader-pack",
  ],
  floor: 50,
  sceneList: () =>
    SCENES.map((group) =>
      [
        `${group.id}: ${group.title}`,
        ...group.steps.map((step, i) => `  ${i + 1}. ${step}`),
        ...Object.entries(group.captures).map(
          ([name, what]) => `  - ${group.id}.${name}: ${what}`,
        ),
      ].join("\n"),
    ).join("\n\n"),
  copyBuild: async (worktree, out) => {
    for (const id of PLUGIN_IDS) {
      await cp(join(worktree, "apps", APP_OF[id], "dist-dev"), join(out, id), {
        recursive: true,
        filter: (path) => !path.endsWith(".map"),
      });
      const main = join(out, id, "main.js");
      const code = await readFile(main, "utf8");
      await writeFile(
        main,
        code.replace(/\n?\/\/# sourceMappingURL=\S+\s*$/, "\n"),
      );
    }
  },
  prepare: async ({ reuse, say }) => {
    if (reuse && (await readFixture())) return;
    say("build the Fixture");
    await buildUiFixture();
  },
  admit: (command) =>
    acquireDesktopSlotOrExit({
      cwd: import.meta.dirname,
      command,
      silenceMs: SILENCE_LIMIT_MS.e2e,
    }),
  capture: async (options) => {
    const fixture = await requireFixture();
    const { bundle, say } = options;
    await using run = await startInstance({
      bundleDir: join(OBSIDIAN_DIRS.bundles, bundle.label),
      name: `capture-${bundle.label}`,
      log: (message) => say(`  [instance] ${message}`),
    });
    return await captureScenes(run, fixture, options);
  },
};
