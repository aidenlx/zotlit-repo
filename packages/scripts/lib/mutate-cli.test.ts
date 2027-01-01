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
import {
  DESKTOP_DIR_ENV,
  DESKTOP_WAIT_ENV,
  MEMORY_GATE_ADMITTED_ENV,
  MEMORY_GATE_ENV,
  recordAdmittedRun,
} from "@zotlit/config/memory-gate";
import { MEMORY_CONFIG_ENV } from "@zotlit/config/memory-host";
import { stringContaining } from "@zotlit/shared/__fixtures__/matchers";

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

async function gatedProject() {
  const root = await mkdtemp(join(tmpdir(), "zotlit-mutate-gate-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const project = join(root, "project");
  const state = join(root, "state");
  const config = join(root, "memory.json");
  await mkdir(project);
  await writeFile(config, '{"cpuSlots":2}');
  await writeFile(join(project, "pnpm-workspace.yaml"), "packages: []\n");
  await writeFile(
    join(project, "package.json"),
    '{"name":"sized","type":"module","scripts":{"test":"vitest run"}}',
  );
  await symlink(
    join(import.meta.dirname, "../node_modules"),
    join(project, "node_modules"),
    "junction",
  );
  await writeFile(
    join(project, "vitest.config.ts"),
    'export default { test: { globalSetup: ["@zotlit/config/vitest-memory-gate"] } };',
  );
  const source = join(project, "size.ts");
  await writeFile(source, "export const size = 1;");
  await writeFile(
    join(project, "size.test.ts"),
    `import { recordAdmittedRun } from "@zotlit/config/memory-gate";
import { expect, it } from "vitest";
import { size } from "./size.ts";
it("has a size", () => {
  recordAdmittedRun(${JSON.stringify(state)}, ${process.pid}, { width: 2 });
  expect(size).toBe(1);
});
`,
  );
  return {
    state,
    mutate: (before: string, env: NodeJS.ProcessEnv = {}) =>
      exec(
        process.execPath,
        [
          cli,
          source,
          "--retained",
          `${join(project, "size.test.ts")}:4`,
          "--replace",
          before,
          "size = 2",
        ],
        {
          env: {
            ...process.env,
            [DESKTOP_DIR_ENV]: state,
            [MEMORY_CONFIG_ENV]: config,
            [MEMORY_GATE_ENV]: "",
            [MEMORY_GATE_ADMITTED_ENV]: "",
            ...env,
          },
        },
      ),
  };
}

it("gives a verdict when the Memory Gate closes between the test runs", async () => {
  const { mutate } = await gatedProject();
  const { stdout } = await mutate("size = 1");
  expect(stdout).toContain("passed before the mutation and failed after it");
}, 60_000);

it("reports a wrong --replace fragment while the Memory Gate is full", async () => {
  const { state, mutate } = await gatedProject();
  recordAdmittedRun(state, process.ppid, { width: 2 });
  await expect(
    mutate("size = 3", { [DESKTOP_WAIT_ENV]: "1s" }),
  ).rejects.toMatchObject({
    code: 2,
    stderr: stringContaining("Give one unique source fragment"),
  });
});
