import { spawnSync } from "node:child_process";
import { mkdtempDisposable, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import { ConfigError, validateConfig } from "./zotlit-check.ts";

const bin = join(import.meta.dirname, "../scripts/zotlit-check.ts");
const message = (value: unknown) => {
  try {
    validateConfig(value, "zotlit-check.config.ts");
  } catch (error) {
    expect(error).toBeInstanceOf(ConfigError);
    return (error as Error).message;
  }
  return undefined;
};

describe("validateConfig", () => {
  it("passes a config with each field", () => {
    expect(
      message({
        zones: ["worker"],
        builtRoots: [{ zone: "obsidian", files: ["src/main.ts"] }],
        boundaries: [
          { scope: ["src/**"], zone: "obsidian", forbid: ["x/"], rule: "r" },
        ],
        secrets: [
          {
            files: ["src/**"],
            excludeFiles: ["**/*.test.ts"],
            "secret-at-source": { allowedFiles: [], envSecrets: ["A_KEY"] },
            "secret-sink": "off",
          },
        ],
        ignore: ["dist/**"],
        compilerOptions: { strict: true },
      }),
    ).toBeUndefined();
  });

  it.each([
    [
      "a default export that is not an object",
      "zotlit-check.config.ts: the default export must be the config object: export default defineConfig({ … }).",
      undefined,
    ],
    [
      "an unknown zone",
      'zotlit-check.config.ts: zones[0] is "mobile"; a zone is one of worker, host-free, obsidian, desktop.',
      { zones: ["mobile"] },
    ],
    [
      "an unknown top-level key",
      "zotlit-check.config.ts: the config has the unknown key secret; the keys are zones, builtRoots, boundaries, secrets, ignore, compilerOptions.",
      { secret: [] },
    ],
    [
      "secrets that are not an array",
      "zotlit-check.config.ts: secrets must be an array.",
      { secrets: { files: ["src/**"] } },
    ],
    [
      "an option key of the oxlint rule",
      'zotlit-check.config.ts: secrets[0]["secret-sink"] has the unknown key use; the keys are allowedFiles, names, calls.',
      { secrets: [{ files: ["src/**"], "secret-sink": { use: [] } }] },
    ],
  ])("rejects %s", (_, expected, value) => {
    expect(message(value)).toBe(`zotlit-check: ${expected}`);
  });
});

describe("the zotlit-check bin", () => {
  const run = (cwd: string, args: string[] = []) =>
    spawnSync(process.execPath, [bin, ...args], { cwd, encoding: "utf8" });

  it("names a missing config and exits 2", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const cwd = await realpath(dir.path);
    const result = run(cwd);
    expect(result.status).toBe(2);
    expect(result.stderr.trim()).toBe(
      `zotlit-check: ${join(cwd, "zotlit-check.config.ts")} does not exist. Write zotlit-check.config.ts in the root of the repository, or pass --config <file>.`,
    );
  });

  it("names a config that exports no object and exits 2", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    await writeFile(
      join(dir.path, "zotlit-check.config.ts"),
      "export default 1;\n",
    );
    const result = run(dir.path);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "the default export must be the config object",
    );
    expect(result.stderr).not.toContain("    at ");
  });
});
