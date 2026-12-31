import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

import { digestOf } from "./builds.ts";

it("gives two builds that differ only in the plugin version one digest", async () => {
  const root = await mkdtemp(join(tmpdir(), "reader-bench-"));
  onTestFinished(() => rm(root, { recursive: true }));
  const digestAt = async (version: string) => {
    const folder = join(root, version);
    const files = {
      "zotlit-reader/manifest.json": JSON.stringify({ version }),
      "zotlit-reader/main.js": `const version = "${version}";`,
      "zotlit-reader/styles.css": ".reader {}",
      "zotlit-reader-pack/main.js": `const pack = "${version}";`,
    };
    for (const [file, text] of Object.entries(files)) {
      await mkdir(join(folder, file, ".."), { recursive: true });
      await writeFile(join(folder, file), text);
    }
    return digestOf({ commit: version, folder });
  };
  expect(await digestAt("1.0.0-beta.1")).toBe(await digestAt("1.0.0-beta.0"));
});
