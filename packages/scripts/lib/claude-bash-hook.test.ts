import { execFile } from "node:child_process";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ROOT = join(import.meta.dirname, "../../..");
const toolPath = (name: string) => {
  try {
    return execFileSync("/bin/sh", ["-c", `command -v ${name}`], {
      encoding: "utf8",
    }).trim();
  } catch {
    return undefined;
  }
};
const CAT = toolPath("cat");
const JQ = toolPath("jq");

const settings = JSON.parse(
  await readFile(join(ROOT, ".claude/settings.json"), "utf8"),
) as {
  hooks: { PreToolUse: { matcher: string; hooks: { command: string }[] }[] };
};

interface Run {
  code: number | null;
  stdout: string;
  stderr: string;
}
function sh(
  command: string,
  opts: { env: Record<string, string>; stdin?: string },
): Promise<Run> {
  return new Promise((done) => {
    const child = execFile("/bin/sh", ["-c", command], opts, () => {});
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (d: string) => (stdout += d));
    child.stderr?.on("data", (d: string) => (stderr += d));
    child.on("close", (code) => done({ code, stdout, stderr }));
    child.stdin?.on("error", () => {});
    child.stdin?.end(opts.stdin ?? "");
  });
}

describe("the Bash tool hook of .claude/settings.json", () => {
  const handler = settings.hooks.PreToolUse.find((h) => h.matcher === "Bash");
  const dirs: Record<string, string> = {};
  beforeAll(async () => {
    const root = await mkdtemp(join(tmpdir(), "tool-hook-"));
    for (const [name, tools] of [
      ["with jq", [CAT, JQ]],
      ["without jq", [CAT]],
    ] as const) {
      const dir = join(root, name.replace(" ", "-"));
      await mkdir(dir);
      for (const tool of tools)
        if (tool) await symlink(tool, join(dir, tool.split("/").pop() ?? ""));
      dirs[name] = dir;
    }
    dirs.root = root;
  });
  afterAll(async () => {
    await rm(dirs.root ?? "", { recursive: true, force: true });
  });
  const run = (
    command: string,
    description: string,
    opts: { mode: string; raw?: string },
  ) =>
    sh(handler?.hooks[0]?.command ?? "exit 9", {
      env: { PATH: dirs[opts.mode] ?? "" },
      stdin:
        opts.raw ??
        JSON.stringify({
          cwd: "/repo",
          hook_event_name: "PreToolUse",
          tool_name: "Bash",
          tool_input: { command, description },
        }),
    });

  describe.each(["with jq", "without jq"])("%s", (mode) => {
    it.skipIf(mode === "with jq" && !JQ).each([
      ["wt remove x --no-hooks", "Run the command without --no-hooks."],
      [
        "git -C /repo worktree remove --force ../x",
        "remove a worktree with: wt remove <branch>",
      ],
    ])("refuses %s", async (command, text) => {
      const result = await run(command, "test", { mode });
      expect(result.code).toBe(2);
      expect(result.stderr).toContain(text);
      expect(result.stderr).not.toContain("file");
    });

    it
      .skipIf(mode === "with jq" && !JQ)
      .each([
        "git status",
        "wt remove x",
        "rg worktree",
        "pnpm land --no-verify --no-ci",
      ])("passes %s", async (command) => {
      expect(await run(command, "Land the wt guide", { mode })).toEqual({
        code: 0,
        stdout: "",
        stderr: "",
      });
    });

    it.each(["echo 'run git worktree remove'"])(
      "refuses the mention %s with the way forward",
      async (command) => {
        const result = await run(command, "test", { mode });
        expect(result.code).toBe(2);
        expect(result.stderr).toContain(
          "If the command only mentions these words, reword it.",
        );
      },
    );
  });

  it.skipIf(!JQ)("reads only the command when jq is on PATH", async () => {
    const search = "rg -- '--no-hooks' docs";
    expect(
      (await run(search, "Search the docs", { mode: "without jq" })).code,
    ).toBe(0);
    expect(
      (await run(search, "Search the wt docs", { mode: "with jq" })).code,
    ).toBe(0);
    const fallback = await run(search, "Search the wt docs", {
      mode: "without jq",
    });
    expect(fallback.code).toBe(2);
    expect(fallback.stderr).toContain(
      "If the command does not run wt, leave the word wt out of its description.",
    );
    const read = await run("rg -- 'wt remove --no-hooks' docs", "Search", {
      mode: "with jq",
    });
    expect(read.code).toBe(2);
    expect(read.stderr).toContain(
      "If the command only mentions --no-hooks, reword the command.",
    );
    expect(read.stderr).not.toContain("description");
  });

  it.skipIf(!JQ)(
    "checks the raw input when jq cannot parse the event",
    async () => {
      const truncated =
        '{"tool_name":"Bash","tool_input":{"command":"git worktree remove ../x"';
      expect(
        (await run("", "", { mode: "with jq", raw: truncated })).code,
      ).toBe(2);
    },
  );
});
