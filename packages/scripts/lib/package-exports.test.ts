import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it } from "vitest";

import { packageExportFailures } from "./package-exports.ts";

const scratch = await mkdtemp(join(tmpdir(), "zt-package-exports-"));
afterAll(() => rm(scratch, { recursive: true, force: true }));

execFileSync("git", ["init", "--quiet"], { cwd: scratch });
await writeFile(join(scratch, ".gitignore"), "dist\ngenerated\n");
await writeFile(
  join(scratch, "pnpm-workspace.yaml"),
  "packages:\n  - packages/*\n  - assets/logo\n",
);

async function failuresOf(
  folder: string,
  manifest: { name: string; exports?: unknown },
  turbo?: object,
) {
  const dir = join(scratch, folder);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, "package.json"), JSON.stringify(manifest));
  if (turbo) await writeFile(join(dir, "turbo.json"), JSON.stringify(turbo));
  const failures = packageExportFailures(scratch);
  await rm(dir, { recursive: true });
  return failures;
}

it.each([
  ["source", { name: "a", exports: { "./*": "./src/*" } }],
  ["no exports", { name: "a" }],
  [
    "types alone, which give a run no file",
    { name: "a", exports: { "./e2e": { types: "./src/e2e.ts" } } },
  ],
  [
    "the vendored pdf.js build",
    {
      name: "@zotlit/pdfjs",
      exports: { "./lib": { types: "./a.d.ts", default: "./a.mjs" } },
    },
  ],
])("passes a package with %s", async (_, manifest) => {
  expect(await failuresOf("packages/a", manifest)).toEqual([]);
});

it("passes the output of a generate task, and fails the output of a build task", async () => {
  const manifest = { name: "a", exports: { "./data": "./generated/data.ts" } };
  const tasks = (name: string) => ({
    tasks: { [name]: { outputs: ["generated/**"] } },
  });
  expect(
    await failuresOf("packages/a", manifest, tasks("generate:data")),
  ).toEqual([]);
  expect(await failuresOf("packages/a", manifest, tasks("build"))).toEqual([
    expect.stringContaining(
      'packages/a/package.json exports["./data"] names ./generated/data.ts, which is not in git',
    ),
  ]);
});

it.each([
  [
    "a source condition",
    { development: "./src/a.ts", default: "./dist/a.mjs" },
  ],
  ["types beside a build", { types: "./src/a.ts", import: "./dist/a.mjs" }],
  ["a fallback list", ["./src/a.ts", "./dist/a.mjs"]],
])("fails %s in any workspace folder", async (_, target) => {
  expect(
    await failuresOf("assets/logo", { name: "a", exports: { ".": target } }),
  ).toEqual([
    expect.stringContaining(
      'assets/logo/package.json exports["."] has export conditions',
    ),
  ]);
});

it("fails conditions with no subpath", async () => {
  expect(
    await failuresOf("packages/a", {
      name: "a",
      exports: { types: "./src/a.d.ts", default: "./src/a.js" },
    }),
  ).toEqual([
    expect.stringContaining(
      'packages/a/package.json exports["."] has export conditions',
    ),
  ]);
});

it("fails a string path to a build that git ignores", async () => {
  expect(
    await failuresOf("packages/a", { name: "a", exports: "./dist/a.mjs" }),
  ).toEqual([
    expect.stringContaining(
      'packages/a/package.json exports["."] names ./dist/a.mjs, which is not in git',
    ),
  ]);
});
