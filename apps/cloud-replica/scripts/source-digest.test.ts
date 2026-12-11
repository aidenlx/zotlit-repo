import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { APP, bundleWorker, REPOSITORY } from "./bundle.ts";
import type { DigestInputs } from "./source-digest.ts";
import { digestInputs, sourceDigest } from "./source-digest.ts";

const require = createRequire(import.meta.url);

const OUTSIDE = [
  "apps/obsidian/src/capabilities.ts",
  "apps/obsidian/package.json",
  "docs/CI_SETUP.md",
];

let inputs: DigestInputs;
let tree: string;

const copy = (path: string) => {
  mkdirSync(dirname(join(tree, path)), { recursive: true });
  cpSync(join(REPOSITORY, path), join(tree, path));
};

beforeAll(async () => {
  inputs = digestInputs(await bundleWorker(join(APP, "src/index.ts")));
  tree = mkdtempSync(join(tmpdir(), "cloud-replica-digest-"));
  execFileSync("git", ["init", "--quiet"], { cwd: tree });
  for (const path of [...inputs.files, ...OUTSIDE, "pnpm-lock.yaml"])
    copy(path);
});

afterAll(() => rmSync(tree, { recursive: true, force: true }));

const edited = (path: string, edit: (text: string) => string) => {
  const before = readFileSync(join(tree, path), "utf8");
  writeFileSync(join(tree, path), edit(before));
  try {
    return sourceDigest(inputs, tree);
  } finally {
    writeFileSync(join(tree, path), before);
  }
};

describe("the source digest of the Cloud Replica Worker", () => {
  test("covers the sources that the bundler holds, and no file of the plugin or the docs", () => {
    expect(inputs.files).toEqual(
      expect.arrayContaining([
        "apps/cloud-replica/src/replica.ts",
        "apps/cloud-replica/package.json",
        "packages/db/package.json",
        "packages/drizzle-sqlite-wasm/src/trampolines/i_.wasm",
        "apps/cloud-replica/scripts/pack.ts",
      ]),
    );
    expect(inputs.packages).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^effect@/),
        expect.stringMatching(/^vite@/),
      ]),
    );
    expect(
      inputs.files.filter(
        (path) => path.startsWith("apps/obsidian/") || path.endsWith(".md"),
      ),
    ).toEqual([]);
  });

  test("changes when a file of the closure changes", () => {
    const digest = sourceDigest(inputs, tree);
    for (const path of [
      "apps/cloud-replica/src/replica.ts",
      inputs.files.find((file) => file.startsWith("packages/db/src/"))!,
      "packages/drizzle-sqlite-wasm/src/trampolines/i_.wasm",
    ])
      expect(
        edited(path, (text) => `${text}\n`),
        path,
      ).not.toBe(digest);
  });

  test("changes when the lockfile entry of a bundled package changes, and holds for another package", () => {
    const digest = sourceDigest(inputs, tree);
    const integrityOf = (name: string) => (text: string) => {
      const entry = `\n  ${name}:\n    resolution: {integrity: sha512-`;
      expect(text).toContain(entry);
      return text.replace(entry, `${entry}X`);
    };
    const effect = inputs.packages.find((name) => name.startsWith("effect@"))!;
    expect(edited("pnpm-lock.yaml", integrityOf(effect))).not.toBe(digest);
    const vitest = `vitest@${(require("vitest/package.json") as { version: string }).version}`;
    expect(edited("pnpm-lock.yaml", integrityOf(vitest))).toBe(digest);
  });

  test("holds when a file outside the closure changes", () => {
    const digest = sourceDigest(inputs, tree);
    for (const path of OUTSIDE)
      expect(
        edited(path, (text) => `${text}\n`),
        path,
      ).toBe(digest);
    appendFileSync(join(tree, "README.md"), "a new file\n");
    expect(sourceDigest(inputs, tree)).toBe(digest);
  });
});
