import { execFile } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it, onTestFinished } from "vitest";

import { FULL_RUN_ENV } from "@zotlit/config/focused-run";

const exec = promisify(execFile);
const cli = join(import.meta.dirname, "../scripts/mutate.ts");

it.each(["size.test.ts", "missing.test.ts:6"])(
  "reports a usage error for --retained %s",
  async (location) => {
    const run = exec(process.execPath, [
      cli,
      import.meta.filename,
      "--retained",
      location,
      "--replace",
      "before",
      "after",
    ]);
    await expect(run).rejects.toHaveProperty("code", 2);
    await expect(run).rejects.toHaveProperty(
      "stderr",
      expect.stringContaining(location),
    );
    await expect(run).rejects.toHaveProperty(
      "stderr",
      expect.stringContaining("--retained file.test.ts:line"),
    );
  },
);

it("refuses to mutate dependencies shared with the workspace copy", async () => {
  const root = await mkdtemp(join(tmpdir(), "zotlit-mutate-copy-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const dependency = join(root, "node_modules", ".pnpm", "dependency");
  await mkdir(dependency, { recursive: true });
  await writeFile(join(root, "pnpm-workspace.yaml"), "packages: []\n");
  await writeFile(
    join(dependency, "package.json"),
    '{"name":"dependency","type":"module","scripts":{"test":"vitest run"}}',
  );
  await symlink(
    join(import.meta.dirname, "../node_modules"),
    join(dependency, "node_modules"),
    "junction",
  );
  const shared = join(dependency, "code.ts");
  const source = "export const value = true;";
  await writeFile(shared, source);
  const run = exec(process.execPath, [cli, shared], {
    env: { ...process.env, [FULL_RUN_ENV]: "maintainer" },
  });
  await expect(run).rejects.toHaveProperty("code", 2);
  await expect(run).rejects.toThrow("workspace copy does not include");
  expect(await readFile(shared, "utf8")).toBe(source);
});
