import { Redacted } from "effect";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startLocalStore } from "./local-store.ts";
import { bundleUrl, storeBundle } from "./package-store.ts";

let dir: string;
let store: Awaited<ReturnType<typeof startLocalStore>>;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "package-store-"));
  store = await startLocalStore();
});
afterEach(async () => {
  await store.close();
  await rm(dir, { recursive: true, force: true });
});

async function upload(bytes: string, sourceCommit = "a".repeat(40)) {
  const tarball = join(dir, "bundle.tgz");
  await writeFile(tarball, bytes);
  return storeBundle({
    url: bundleUrl(store.url, "@zotlit/obsidian-plugin", sourceCommit),
    tarball,
    token: Redacted.make("made-up-token"),
  });
}

describe("the bundle of a release in the package store", () => {
  it("continues when an earlier run stored the same bytes", async () => {
    expect(await upload("bundle")).toBe("stored");
    expect(await upload("bundle")).toBe("found");
  });

  it("stops when the address of the commit holds other bytes, and a new commit has its own address", async () => {
    await upload("bundle");
    await expect(upload("other")).rejects.toThrow(/holds other bytes/);
    expect(await upload("other", "b".repeat(40))).toBe("stored");
  });
});
