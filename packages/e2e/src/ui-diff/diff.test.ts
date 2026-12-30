import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import type { CaptureMeta } from "./capture-folder.ts";
import { OK } from "./capture-folder.ts";
import { diffCaptures } from "./diff.ts";
import { encodePng } from "./png.ts";

const KEY = "kit.card.light";

async function writeCapture(dir: string, borderWidth: string): Promise<void> {
  await mkdir(dir);
  const meta: CaptureMeta = {
    bundle: { label: "", worktree: "", head: "", dirty: false, builtAt: "" },
    setup: {},
    capturedAt: "",
    expected: [KEY],
    scenes: { [KEY]: OK },
  };
  await writeFile(join(dir, "meta.json"), JSON.stringify(meta));
  const card = {
    key: "pane > div",
    loose: "pane > div",
    style: 0,
    text: "",
    rect: [0, 0, 1, 1],
    attrs: {},
  };
  await writeFile(
    join(dir, `${KEY}.json`),
    JSON.stringify({
      props: ["border-top-width"],
      styles: [[borderWidth]],
      roots: [{ label: "pane", elements: [card] }],
    }),
  );
  await writeFile(
    join(dir, `${KEY}.png`),
    encodePng({ width: 1, height: 1, data: new Uint8Array(4) }),
  );
}

it("names a style that changed on each element that has it", async () => {
  await using cleanup = new AsyncDisposableStack();
  const root = await mkdtemp(join(tmpdir(), "zotlit-ui-diff-"));
  cleanup.defer(() => rm(root, { recursive: true, force: true }));
  const a = join(root, "a");
  const b = join(root, "b");
  await writeCapture(a, "1px");
  await writeCapture(b, "0px");

  const { exitCode, lines } = await diffCaptures(
    root,
    { a, b },
    { all: false, geometry: false, max: 3, px: 0, floor: 0, force: false },
  );

  expect(exitCode).toBe(1);
  expect(lines.join("\n")).toContain("border-top-width: 1px -> 0px");
});
