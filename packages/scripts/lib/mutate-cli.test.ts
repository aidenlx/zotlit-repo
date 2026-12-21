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

const exec = promisify(execFile);
const cli = join(import.meta.dirname, "../scripts/mutate.ts");

it(
  "keeps the source intact and checks child-process consumers before reporting a survivor",
  { timeout: 30_000 },
  async () => {
    const root = await mkdtemp(join(tmpdir(), "zotlit-mutate-cli-"));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const dir = join(root, "fixture");
    const file = join(dir, "code.ts");
    const observed = join(root, "observed.json");
    const source = "export const value = 1;\n";
    await mkdir(dir);
    await symlink(
      join(import.meta.dirname, "../node_modules"),
      join(dir, "node_modules"),
      "junction",
    );
    await writeFile(
      join(dir, "package.json"),
      JSON.stringify({
        name: "fixture",
        type: "module",
        scripts: { test: "vitest run" },
      }),
    );
    await writeFile(join(dir, "pnpm-workspace.yaml"), "packages: []\n");
    await writeFile(
      join(dir, "vitest.config.mts"),
      "export default {test:{include:['*.test.ts']}};",
    );
    await writeFile(file, source);
    await writeFile(
      join(dir, "direct.test.ts"),
      `import { it, expect } from "vitest";
import { value } from "./code.ts";
it("exports a number", () => expect(typeof value).toBe("number"));`,
    );
    const consumer = join(dir, "consumer.test.ts");
    await writeFile(
      consumer,
      `import { it, expect } from "vitest";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
it("serves the value to Node", () => {
  const value = execFileSync(process.execPath, ["--input-type=module", "-e", "import {value} from './code.ts'; console.log(value)"], {encoding:"utf8"}).trim();
  writeFileSync(${JSON.stringify(observed)}, JSON.stringify([value,readFileSync(${JSON.stringify(file)}, "utf8")]));
  expect(value).toBe("1");
});`,
    );
    const run = () => exec(process.execPath, [cli, file]);
    const { stdout } = await run();
    expect(stdout).toContain(
      "1 failed a test, 0 timed out, 0 runner errors, 0 survived",
    );
    expect(JSON.parse(await readFile(observed, "utf8"))).toEqual(["0", source]);
    expect(await readFile(file, "utf8")).toBe(source);

    await rm(consumer);
    expect((await run()).stdout).toContain("1 survived");

    await writeFile(
      consumer,
      'import { it, expect } from "vitest"; it("fails before mutation", () => expect(1).toBe(2));',
    );
    const failed = run();
    await expect(failed).rejects.toHaveProperty("code", 2);
    await expect(failed).rejects.toThrow("full Vitest suite");
  },
);

it(
  "requires the retained case itself to catch a change from decimal to binary units",
  { timeout: 30_000 },
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "zotlit-retained-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    await symlink(
      join(import.meta.dirname, "../node_modules"),
      join(dir, "node_modules"),
      "junction",
    );
    await writeFile(
      join(dir, "package.json"),
      '{"type":"module","scripts":{"test":"vitest run"}}',
    );
    await writeFile(join(dir, "pnpm-workspace.yaml"), "packages: []\n");
    const file = join(dir, "size.ts");
    await writeFile(
      file,
      "export const size = (bytes: number) => bytes / 1e9;",
    );
    const test = join(dir, "size.test.ts");
    await writeFile(
      test,
      `import { it, expect } from "vitest";
import { size } from "./size.ts";
const limit = () => size(2e9);
it("displays the limit", () => expect(limit()).toBe(size(2e9)));
it("uses decimal units", () => expect(size(2e9)).toBe(2));
it("waits for the limit", { timeout: 100 }, async () => {
  if (limit() !== 2) await new Promise(() => {});
});`,
    );
    const run = (line: number, wrong = "bytes / 2 ** 30") =>
      exec(process.execPath, [
        cli,
        file,
        "--retained",
        `${test}:${line}`,
        "--replace",
        "bytes / 1e9",
        wrong,
      ]);
    const survived = run(4);
    await expect(survived).rejects.toHaveProperty("code", 1);
    await expect(survived).rejects.toHaveProperty(
      "stdout",
      expect.stringContaining("survived"),
    );
    expect((await run(5)).stdout).toContain("failed after");
    await expect(run(5, "bytes /")).rejects.toHaveProperty("code", 2);
    const timedOut = run(6);
    await expect(timedOut).rejects.toHaveProperty("code", 2);
    await expect(timedOut).rejects.toHaveProperty(
      "stderr",
      expect.stringContaining("timed out"),
    );
  },
);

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
  const source = "export const value = 1;";
  await writeFile(shared, source);
  const run = exec(process.execPath, [cli, shared]);
  await expect(run).rejects.toHaveProperty("code", 2);
  await expect(run).rejects.toThrow("workspace copy does not include");
  expect(await readFile(shared, "utf8")).toBe(source);
});

it.skipIf(process.platform === "win32")(
  "reports a runner error when Vitest receives SIGTERM before or after the failure report",
  async () => {
    const dir = await mkdtemp(join(tmpdir(), "zotlit-mutate-signal-"));
    onTestFinished(() => rm(dir, { recursive: true, force: true }));
    const bin = join(dir, "node_modules", ".bin");
    await mkdir(bin, { recursive: true });
    await symlink(
      join(import.meta.dirname, "../node_modules/vitest"),
      join(dir, "node_modules", "vitest"),
    );
    await writeFile(
      join(dir, "package.json"),
      '{"type":"module","scripts":{"test":"vitest run"}}',
    );
    await writeFile(join(dir, "pnpm-workspace.yaml"), "packages: []\n");
    const file = join(dir, "code.ts");
    await writeFile(file, "export const value=1;");
    await writeFile(
      join(bin, "vitest"),
      `#!/usr/bin/env node
import { readFileSync, writeFileSync } from "node:fs";
const mutant = readFileSync("code.ts", "utf8").includes("=0");
const failed = mutant && process.env.FAIL_REPORT === "1";
if (!mutant || failed) {
  writeFileSync(process.argv.at(-1), JSON.stringify({
    testResults: [{ name: process.cwd() + "/code.test.ts", message: "", assertionResults: [{ status: failed ? "failed" : "passed" }] }],
    numFailedTests: Number(failed),
    numFailedTestSuites: Number(failed),
  }));
}
if (mutant) process.kill(process.pid, "SIGTERM");
`,
      { mode: 0o755 },
    );
    for (const report of ["0", "1"]) {
      const run = exec(process.execPath, [cli, "--list-only", file], {
        env: { ...process.env, FAIL_REPORT: report },
      });
      await expect(run).rejects.toHaveProperty("code", 2);
      await expect(run).rejects.toHaveProperty(
        "stdout",
        expect.stringContaining(
          "0 failed a test, 0 timed out, 1 runner errors, 0 survived",
        ),
      );
    }
  },
);
