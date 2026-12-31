import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdir,
  mkdtempDisposable,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import type {
  ProgramRule,
  SecretScope,
  ZotlitCheckConfig,
} from "./zotlit-check.ts";
import {
  checkRule,
  ConfigError,
  formatResult,
  parseWorkers,
  runCheck,
  validateConfig,
} from "./zotlit-check.ts";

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
            files: ["src/**/*.{ts,tsx}", "src/c[!0-9].ts"],
            excludeFiles: ["**/*.test.ts"],
            "secret-at-source": { allowedFiles: [], envSecrets: ["A_KEY"] },
            "secret-sink": "off",
          },
        ],
        rules: [
          {
            name: "test/flag",
            files: ["src/**"],
            excludeFiles: ["**/*.test.ts"],
            check() {},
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
      'zotlit-check.config.ts: zones[0] is "tablet"; a zone is one of worker, host-free, obsidian, mobile, desktop.',
      { zones: ["tablet"] },
    ],
    [
      "an unknown top-level key",
      "zotlit-check.config.ts: the config has the unknown key secret; the keys are zones, builtRoots, boundaries, secrets, rules, ignore, compilerOptions, contentMappers.",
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
    [
      "an unclosed brace in files",
      `zotlit-check.config.ts: secrets[0].files[1] is the invalid glob "src/**/*.{ts": unclosed brace expansion at byte 9; missing '}' (to match a literal '{', escape it as '\\{' or '[{]').`,
      { secrets: [{ files: ["src/**", "src/**/*.{ts"] }] },
    ],
    [
      "an unclosed bracket in excludeFiles",
      `zotlit-check.config.ts: secrets[0].excludeFiles[0] is the invalid glob "src/[ab.ts": unclosed character class at byte 4; missing ']' (to match a literal '[', escape it as '\\[' or '[[]').`,
      { secrets: [{ files: ["src/**"], excludeFiles: ["src/[ab.ts"] }] },
    ],
    [
      "an unclosed brace in ignore",
      `zotlit-check.config.ts: ignore[0] is the invalid glob "src/**/*.{ts": unclosed brace expansion at byte 9; missing '}' (to match a literal '{', escape it as '\\{' or '[{]').`,
      { ignore: ["src/**/*.{ts"] },
    ],
    [
      "an unclosed bracket in a boundary scope",
      `zotlit-check.config.ts: boundaries[0].scope[0] is the invalid glob "src/[ab.ts": unclosed character class at byte 4; missing ']' (to match a literal '[', escape it as '\\[' or '[[]').`,
      {
        boundaries: [
          { scope: ["src/[ab.ts"], zone: "obsidian", forbid: [], rule: "r" },
        ],
      },
    ],
  ])("rejects %s", (_, expected, value) => {
    expect(message(value)).toBe(`zotlit-check: ${expected}`);
  });
});

describe("parseWorkers", () => {
  it("reads a whole number from 1, and nothing when it is not given", () => {
    expect(parseWorkers("3", "--workers")).toBe(3);
    expect(parseWorkers(undefined, "--workers")).toBeUndefined();
  });

  it.each(["0", "1.5", " 2"])("rejects %j", (value) => {
    expect(() => parseWorkers(value, "--workers")).toThrow(
      new ConfigError(
        `zotlit-check: --workers is ${JSON.stringify(value)}; give the number of workers, a whole number from 1.`,
      ),
    );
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

  it.each([
    [[], { ZOTLIT_CHECK_WORKERS: "many" }, 'ZOTLIT_CHECK_WORKERS is "many"'],
    [["--workers"], {}, "arguments following: workers"],
  ])(
    "rejects the worker count of %j %j and exits 2",
    async (args, env, expected) => {
      await using dir = await mkdtempDisposable(
        join(tmpdir(), "zotlit-check-"),
      );
      await writeFile(
        join(dir.path, "zotlit-check.config.ts"),
        "export default {};\n",
      );
      const result = spawnSync(process.execPath, [bin, ...args], {
        cwd: dir.path,
        encoding: "utf8",
        env: { ...process.env, ...env },
      });
      expect(result.status).toBe(2);
      expect(result.stderr).toContain(expected);
    },
  );

  it.each([
    [
      "exits 2 on a types entry that does not resolve",
      false,
      {
        status: 2,
        stderr:
          'zotlit-check: compilerOptions.types names "./worker/index.d.ts", which does not resolve. Generate the Worker types first (such as cf workers types), or remove the entry.',
      },
    ],
    [
      "passes with a types entry that resolves",
      true,
      { status: 0, stderr: "" },
    ],
  ])("%s", async (_, generated, expected) => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const cwd = await realpath(dir.path);
    await mkdir(join(cwd, "src"));
    await writeFile(join(cwd, "src/x.ts"), "export const x = 1;\n");
    await writeFile(
      join(cwd, "zotlit-check.config.ts"),
      'export default { compilerOptions: { types: ["./worker/index.d.ts"] }, secrets: [{ files: ["src/**"], "secret-at-source": {} }] };\n',
    );
    if (generated) {
      await mkdir(join(cwd, "worker"));
      await writeFile(
        join(cwd, "worker/index.d.ts"),
        "interface Env {\n  readonly DB: unknown;\n}\n",
      );
    }
    execFileSync("git", ["init", "--quiet"], { cwd });
    const result = run(cwd);
    expect({ status: result.status, stderr: result.stderr.trim() }).toEqual(
      expected,
    );
  });

  it("names an invalid glob of the config and exits 2", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    await writeFile(
      join(dir.path, "zotlit-check.config.ts"),
      'export default { secrets: [{ files: ["src/**/*.{ts"] }] };\n',
    );
    const result = run(dir.path);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      'secrets[0].files[0] is the invalid glob "src/**/*.{ts": unclosed brace expansion',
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

describe("the secret rules of runCheck", () => {
  const SECRET = "export const key = process.env.NEW_TOKEN;\n";
  const scope = (files: string[], excludeFiles?: string[]): SecretScope => ({
    files,
    ...(excludeFiles ? { excludeFiles } : {}),
    "secret-at-source": {},
  });
  const reported = async (
    files: readonly string[],
    config: ZotlitCheckConfig,
    git = true,
  ) => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const root = await realpath(dir.path);
    for (const file of files) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), SECRET);
    }
    if (git) {
      await writeFile(join(root, ".gitignore"), ".scratch/\n");
      execFileSync("git", ["init", "--quiet"], { cwd: root });
    }
    const { findings } = await runCheck(root, config);
    return [
      ...new Set(
        findings.map(({ file }) => relative(root, file).replaceAll("\\", "/")),
      ),
    ].toSorted();
  };

  it.each([
    ["in a git work tree", true],
    ["outside git", false],
  ])(
    "reports a secret in a path with a part that starts with a dot, %s",
    async (_, git) => {
      expect(
        await reported(
          [".github/x.ts", "a/.b/x.ts", ".x.ts", "src/.h/x.ts"],
          { secrets: [scope(["**/*.ts"])] },
          git,
        ),
      ).toEqual([".github/x.ts", ".x.ts", "a/.b/x.ts", "src/.h/x.ts"]);
    },
  );

  it("reports a secret under a dot folder of a src/** scope", async () => {
    expect(
      await reported(["src/.h/x.ts", "lib/x.ts"], {
        secrets: [scope(["src/**"])],
      }),
    ).toEqual(["src/.h/x.ts"]);
  });

  it("leaves out a dot path that excludeFiles names", async () => {
    expect(
      await reported([".c/test/x.ts", ".c/x.ts"], {
        secrets: [scope([".c/**"], ["**/test/**"])],
      }),
    ).toEqual([".c/x.ts"]);
  });

  it("skips a dot path that ignore covers", async () => {
    expect(
      await reported([".d/x.gen.ts", ".d/x.ts"], {
        secrets: [scope([".d/**"])],
        ignore: ["**/*.gen.ts"],
      }),
    ).toEqual([".d/x.ts"]);
  });

  it("matches a glob with no slash at any depth, as oxlint does", async () => {
    expect(
      await reported(["x.ts", "src/x.ts", ".github/x.ts", "src/y.tsx"], {
        secrets: [scope(["*.ts"])],
      }),
    ).toEqual([".github/x.ts", "src/x.ts", "x.ts"]);
  });

  it("reads [!…] as a negated class, @(…) as literal text and {…} as a brace set", async () => {
    expect(
      await reported(
        ["src/ca.ts", "src/c9.ts", "src/a.ts", "src/@(a).ts", "src/b.tsx"],
        {
          secrets: [scope(["src/c[!0-9].ts", "src/@(a).ts", "src/*.{tsx,js}"])],
        },
      ),
    ).toEqual(["src/@(a).ts", "src/b.tsx", "src/ca.ts"]);
  });

  it("matches a glob that starts with ./ at the root only", async () => {
    expect(
      await reported(["a.ts", "src/a.ts"], { secrets: [scope(["./a.ts"])] }),
    ).toEqual(["a.ts"]);
  });

  it("negates a glob that starts with !, as oxlint does", async () => {
    expect(
      await reported(["src/a.ts", "src/b.ts"], {
        secrets: [scope(["!src/a.ts"])],
      }),
    ).toEqual(["src/b.ts"]);
  });

  it("skips the config file that it loaded, and no other file", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const root = await realpath(dir.path);
    const names = 'export const names = ["authorization"];\n';
    await mkdir(join(root, "src"));
    for (const file of ["zotlit-check.config.ts", "src/headers.ts"])
      await writeFile(join(root, file), names);
    execFileSync("git", ["init", "--quiet"], { cwd: root });
    const { findings } = await runCheck(
      root,
      {
        secrets: [
          { files: ["**/*.ts"], "secret-sink": { names: ["authorization"] } },
        ],
      },
      { configFile: join(root, "zotlit-check.config.ts") },
    );
    expect(findings.map(({ file }) => relative(root, file))).toEqual([
      join("src", "headers.ts"),
    ]);
  });

  it("skips a git-ignored dot folder", async () => {
    expect(
      await reported([".scratch/x.ts", "src/x.ts"], {
        secrets: [scope(["**/*.ts"])],
      }),
    ).toEqual(["src/x.ts"]);
  });
});

describe("the program rules", () => {
  const firstStatement: ProgramRule = {
    name: "test/flag",
    files: ["src/**"],
    check(file) {
      const first = file.source.statements[0];
      if (first) file.report(first, "flagged by the test rule");
    },
  };
  const write = async (
    root: string,
    files: Record<string, string>,
  ): Promise<void> => {
    for (const [file, content] of Object.entries(files)) {
      await mkdir(dirname(join(root, file)), { recursive: true });
      await writeFile(join(root, file), content);
    }
  };

  it("prints a program rule finding with its name and exits 1", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const cwd = await realpath(dir.path);
    await write(cwd, {
      "src/x.ts": "export const x = 1;\n",
      "zotlit-check.config.ts": `export default {
  rules: [{
    name: "test/flag",
    files: ["src/**"],
    check({ source, report }) {
      const first = source.statements[0];
      if (first) report(first, "flagged by the test rule");
    },
  }],
};
`,
    });
    const result = spawnSync(process.execPath, [bin], {
      cwd,
      encoding: "utf8",
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "src/x.ts:1:1: flagged by the test rule [test/flag]",
    );
  });

  it("gives a program rule only TypeScript and JavaScript files", async () => {
    const paths: string[] = [];
    await checkRule(
      {
        name: "test/paths",
        files: ["**/*"],
        check(file) {
          paths.push(file.path);
        },
      },
      {
        files: {
          "src/a.ts": "export const a = 1;\n",
          "src/b.mjs": "export const b = 1;\n",
          "src/c.json": "{}\n",
        },
        compilerOptions: { allowJs: true },
      },
    );
    expect(paths.toSorted()).toEqual(["src/a.ts", "src/b.mjs"]);
  });

  it("checks a file of excludeUnbundled only when an entry imports a value of it", async () => {
    const paths: string[] = [];
    await checkRule(
      {
        name: "test/paths",
        files: ["**/*.ts"],
        excludeUnbundled: { files: ["ui/**"], entries: ["src/*-root.ts"] },
        check(file) {
          paths.push(file.path);
        },
      },
      {
        files: {
          "src/a-root.ts":
            'import type { Typed } from "../ui/typed.ts";\nexport { b } from "./b.ts";\nexport const typed: Typed = 1;\n',
          "src/b.ts":
            'import { direct } from "../ui/direct.ts";\nexport const b = async () => [direct, await import("../ui/lazy.ts")];\n',
          "ui/direct.ts": "export const direct = 1;\n",
          "ui/lazy.ts": "export const lazy = 1;\n",
          "ui/typed.ts": "export type Typed = number;\n",
          "ui/unused.ts": "export const unused = 1;\n",
        },
      },
    );
    expect(paths.toSorted()).toEqual([
      "src/a-root.ts",
      "src/b.ts",
      "ui/direct.ts",
      "ui/lazy.ts",
    ]);
  });

  it("counts only the files that a program rule checks", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const root = await realpath(dir.path);
    await write(root, {
      "src/a.ts": "export const a = 1;\n",
      "src/b.js": "export const b = 1;\n",
    });
    const { programFileCount } = await runCheck(root, {
      rules: [{ name: "test/none", files: ["src/**"], check() {} }],
    });
    expect(programFileCount).toBe(1);
  });

  it("runs one rule in a temporary directory with checkRule", async () => {
    const findings = await checkRule(
      {
        name: "test/flag",
        files: ["src/**"],
        check(file) {
          const first = file.source.statements[0];
          if (first) file.report(first, "flagged by the test rule");
        },
      },
      { files: { "src/x.ts": "export const x = 1;\n" } },
    );
    expect(findings.map(({ rule, message }) => ({ rule, message }))).toEqual([
      { rule: "test/flag", message: "flagged by the test rule" },
    ]);
  });

  it("turns off a program rule finding with disable-next-line", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const root = await realpath(dir.path);
    await write(root, {
      "src/x.ts":
        "// zotlit-check-disable-next-line test/flag -- a test\nconst x = 1;\n",
    });
    const { findings } = await runCheck(root, { rules: [firstStatement] });
    expect(findings).toEqual([]);
  });

  it("turns off a program rule finding from disable to enable", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const root = await realpath(dir.path);
    await write(root, {
      "src/x.ts": `/* zotlit-check-disable test/flag -- a test */
const a = 1;
/* zotlit-check-enable test/flag */
const b = 2;
`,
    });
    const result = await runCheck(root, {
      rules: [
        {
          name: "test/flag",
          files: ["src/**"],
          check(file) {
            for (const statement of file.source.statements)
              file.report(statement, "flagged by the test rule");
          },
        },
      ],
    });
    expect(result.findings.map(({ rule }) => rule)).toEqual(["test/flag"]);
    const { ok, summary } = formatResult(root, result, "0.0");
    expect(ok).toBe(false);
    expect(summary).toBe(
      "zotlit-check: 1 finding(s) in 1 file(s) under the program rules (0.0 s).",
    );
  });

  it("reports an unused directive for a program rule", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const root = await realpath(dir.path);
    await write(root, {
      "src/x.ts":
        "// zotlit-check-disable-next-line test/flag -- turns off nothing\nconst x = 1;\n",
    });
    const { findings } = await runCheck(root, {
      rules: [{ name: "test/flag", files: ["src/**"], check() {} }],
    });
    expect(findings).toEqual([
      expect.objectContaining({
        rule: "directive",
        message:
          "zotlit-check-disable-next-line test/flag turns off no finding on the next line; remove it.",
      }),
    ]);
  });

  it.each([
    [
      "without a name",
      'rules: [{ files: ["src/**"], check() {} }]',
      "rules[0].name must be a non-empty string.",
    ],
    [
      "with an empty name",
      'rules: [{ name: "", files: ["src/**"], check() {} }]',
      "rules[0].name must be a non-empty string.",
    ],
    [
      "with empty files",
      'rules: [{ name: "test/x", files: [], check() {} }]',
      "rules[0].files must be a non-empty array of globs.",
    ],
    [
      "without check",
      'rules: [{ name: "test/x", files: ["src/**"] }]',
      "rules[0].check must be a function.",
    ],
    [
      "with a duplicate name",
      'rules: [{ name: "test/x", files: ["src/**"], check() {} }, { name: "test/x", files: ["src/**"], check() {} }]',
      'rules[1].name is "test/x", the name of rules[0].',
    ],
    [
      "with a built-in name",
      'rules: [{ name: "secret-at-source", files: ["src/**"], check() {} }]',
      'rules[0].name is "secret-at-source", the name of a built-in rule.',
    ],
    [
      "named as directive problems are",
      'rules: [{ name: "directive", files: ["src/**"], check() {} }]',
      'rules[0].name is "directive", the name of a built-in rule.',
    ],
    [
      "with an unknown key",
      'rules: [{ name: "test/x", files: ["src/**"], check() {}, severity: "warn" }]',
      "rules[0] has the unknown key severity",
    ],
    [
      "with an invalid files glob",
      'rules: [{ name: "test/x", files: ["src/[ab.ts"], check() {} }]',
      'rules[0].files[0] is the invalid glob "src/[ab.ts": unclosed character class',
    ],
    [
      "with an invalid excludeFiles glob",
      'rules: [{ name: "test/x", files: ["src/**"], excludeFiles: ["src/**/*.{ts"], check() {} }]',
      'rules[0].excludeFiles[0] is the invalid glob "src/**/*.{ts": unclosed brace expansion',
    ],
    [
      "with an entry that matches no file",
      'rules: [{ name: "test/x", files: ["src/**"], excludeUnbundled: { files: ["src/ui/**"], entries: ["src/moved.ts"] }, check() {} }]',
      'rule "test/x": the entry "src/moved.ts" of excludeUnbundled matches no file.',
    ],
  ])("rejects a rule %s and exits 2", async (_, rules, expected) => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const cwd = await realpath(dir.path);
    await write(cwd, {
      "src/x.ts": "export const x = 1;\n",
      "zotlit-check.config.ts": `export default { ${rules} };\n`,
    });
    const result = spawnSync(process.execPath, [bin], {
      cwd,
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(expected);
  });

  it("names the rule and file of a check that throws and exits 2", async () => {
    await using dir = await mkdtempDisposable(join(tmpdir(), "zotlit-check-"));
    const cwd = await realpath(dir.path);
    await write(cwd, {
      "src/x.ts": "export const x = 1;\n",
      "zotlit-check.config.ts": `export default {
  rules: [{
    name: "test/boom",
    files: ["src/**"],
    check() {
      throw new Error("boom");
    },
  }],
};
`,
    });
    const result = spawnSync(process.execPath, [bin], {
      cwd,
      encoding: "utf8",
    });
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      'rule "test/boom" failed on src/x.ts: boom',
    );
    expect(result.stderr).not.toContain("    at ");
  });
});
