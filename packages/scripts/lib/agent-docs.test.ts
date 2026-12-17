import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { ReferenceSource } from "./agent-docs.ts";
import {
  checkAdrNames,
  checkAgentDocs,
  checkClaudeImports,
  checkDocReferences,
  checkFeatureRecipes,
  checkNoSubmodules,
  compareWithBaseline,
  docReferences,
  githubSlug,
  headingAnchors,
  isAgentDoc,
  isAgentDocsOnly,
  missingFromWorkTree,
  trackedTree,
} from "./agent-docs.ts";

const PATH_ROOTS = [
  "apps",
  "packages",
  "docs",
  "policies",
  ".agents",
  "skills",
  "scripts",
];

const tempDirs: string[] = [];

function git(root: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: root,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null",
    },
  });
}

function write(root: string, path: string, content: string): void {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function makeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "agent-docs-"));
  tempDirs.push(root);
  git(root, ["init", "-q"]);
  for (const [path, content] of Object.entries(files))
    write(root, path, content);
  git(root, ["add", "-A"]);
  git(root, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "init",
  ]);
  return root;
}

function commit(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files))
    write(root, path, content);
  git(root, ["add", "-A"]);
  git(root, [
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.com",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "-q",
    "-m",
    "change",
  ]);
}

afterEach(() => {
  for (const dir of tempDirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

const tree = trackedTree(
  [
    "AGENTS.md",
    "docs/guide.md",
    "packages/db/AGENTS.md",
    "packages/db/scripts/generate.ts",
    "packages/db/src/index.ts",
    ".agents/skills/grilling/SKILL.md",
    ".claude/skills/grilling",
  ],
  new Map([[".claude/skills/grilling", ".agents/skills/grilling"]]),
);
const texts: Record<string, string> = {
  "docs/guide.md":
    "# Guide\n\n## Run the `pnpm verify` step\n\n## Notes\n\n## Notes\n",
  "packages/db/AGENTS.md": "# DB\n",
};
const source: ReferenceSource = {
  tree,
  anchors: (path: string) => headingAnchors(texts[path] ?? ""),
  pathRoots: PATH_ROOTS,
};
const problems = (
  doc: string,
  text: string,
  extra: Partial<typeof source> = {},
) =>
  checkDocReferences(doc, text, { ...source, ...extra }).map(
    ({ message }) => message,
  );

describe("isAgentDoc", () => {
  it.each([
    "AGENTS.md",
    "apps/obsidian/AGENTS.md",
    "CLAUDE.md",
    "CODING_STANDARDS.md",
    "apps/obsidian/CODING_STANDARDS.md",
    "packages/db/GLOSSARY.md",
    "README.md",
    "CONTRIBUTING.md",
    "policies/logging.md",
    "apps/obsidian/policies/services.md",
    "docs/adr/0076-checks-run-before-push-and-ci-runs-only-to-release.md",
    "docs/agents/issue-tracker.md",
    ".agents/skills/obsidian-actions/SKILL.md",
    ".claude/skills/codex/SKILL.md",
  ])("counts %s", (path) => {
    expect(isAgentDoc(path)).toBe(true);
  });

  it.each([
    "apps/obsidian/src/services/note-import/turndown/__snapshots__/zt-note-example.md",
    "packages/scripts/lib/fixture/vault-pages/Scan target.md",
    "pnpm-lock.yaml",
    "apps/obsidian/src/main.ts",
    ".claude/settings.json",
  ])("does not count %s", (path) => {
    expect(isAgentDoc(path)).toBe(false);
  });
});

describe("isAgentDocsOnly", () => {
  it("is true when every changed file is an agent doc", () => {
    expect(isAgentDocsOnly(["AGENTS.md", "policies/logging.md"])).toBe(true);
  });

  it("is false when one changed file is not", () => {
    expect(isAgentDocsOnly(["AGENTS.md", "pnpm-lock.yaml"])).toBe(false);
  });

  it("is true for a guide that holds a generated block, which keeps the fast path", () => {
    expect(isAgentDocsOnly(["packages/zotero-compat/AGENTS.md"])).toBe(true);
  });

  it("is false when nothing changed", () => {
    expect(isAgentDocsOnly([])).toBe(false);
  });
});

describe("githubSlug", () => {
  it.each([
    ["Bootstrap & toolchain", "bootstrap--toolchain"],
    ["Run the `pnpm verify` step", "run-the-pnpm-verify-step"],
    ["Edit a [journey](x.md)", "edit-a-journey"],
    ["Custom columns [experimental]", "custom-columns-experimental"],
    ["Über *große* Dateien", "über-große-dateien"],
  ])("slugs %s as %s", (heading, slug) => {
    expect(githubSlug(heading)).toBe(slug);
  });
});

describe("headingAnchors", () => {
  it("numbers a repeated heading and reads HTML anchors", () => {
    expect([
      ...headingAnchors('# A\n## A\n<a id="here"></a>\n```\n# Code\n```\n'),
    ]).toEqual(["a", "a-1", "here"]);
  });
});

describe("docReferences", () => {
  it("reads links and backticked repo paths outside code blocks, code spans and generated blocks", () => {
    const text = [
      "See [the guide](docs/guide.md#notes) and `packages/db/src/index.ts:12`.",
      "[ref]: <docs/guide.md>",
      "Skip [site](https://example.com), `[x](nope.md)`, `packages/*/src` and `packages/<name>`.",
      "```md",
      "[inside](missing.md)",
      "```",
      "<!-- BEGIN:turborepo-agent-rules -->",
      "Read `docs/README.md` of the package.",
      "<!-- END:turborepo-agent-rules -->",
      "<!-- intent-skills:start -->",
      "Read `docs/start.md` of the package.",
      "<!-- intent-skills:end -->",
    ].join("\n");
    expect(docReferences(text, PATH_ROOTS)).toEqual([
      { line: 1, kind: "link", target: "docs/guide.md#notes" },
      { line: 1, kind: "path", target: "packages/db/src/index.ts:12" },
      { line: 2, kind: "link", target: "docs/guide.md" },
    ]);
  });
});

describe("checkDocReferences", () => {
  it("passes links, anchors and paths that resolve", () => {
    expect(
      problems(
        "packages/db/AGENTS.md",
        [
          "[root](../../AGENTS.md), [guide](../../docs/guide.md#notes-1), [step](/docs/guide.md#run-the-pnpm-verify-step)",
          "[self](#db), [skill](../../.claude/skills/grilling/SKILL.md), [dir](src/)",
          "`scripts/generate.ts`, `packages/db/src/index.ts:3-9`, `docs/guide.md#notes`",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  it("reports a missing file, a missing heading, a path outside the repository and a missing backticked path", () => {
    expect(
      problems(
        "docs/guide.md",
        [
          "[gone](gone.md) [anchor](guide.md#missing) [out](../../x.md)",
          "`packages/db/scripts/removed.ts`",
        ].join("\n"),
      ),
    ).toEqual([
      "docs/guide.md:1: the link gone.md names no tracked file or directory.",
      "docs/guide.md:1: the link guide.md#missing names no heading of docs/guide.md.",
      "docs/guide.md:1: the link ../../x.md points outside the repository.",
      "docs/guide.md:2: the backticked path packages/db/scripts/removed.ts names no tracked file or directory.",
    ]);
  });

  it("ignores links that leave the repository when the option is set", () => {
    expect(
      problems("AGENTS.md", "[home](../../../zotlit-home/WORKSPACE.md)", {
        ignoreLinksOutsideRoot: true,
      }),
    ).toEqual([]);
  });

  it("resolves a backticked path under a directory named by another path on the same line only when the option is set", () => {
    const text = "`packages/db` owns the schema in `src/index.ts`.";
    const pathRoots = [...PATH_ROOTS, "src"];
    expect(problems("AGENTS.md", text, { pathRoots })).toEqual([
      "AGENTS.md:1: the backticked path src/index.ts names no tracked file or directory.",
    ]);
    expect(
      problems("AGENTS.md", text, { pathRoots, lineDirectories: true }),
    ).toEqual([]);
  });

  it("resolves a Unicode heading anchor", () => {
    const doc = "# Guide\n\n## Über *große* Dateien\n";
    expect(
      checkDocReferences(
        "AGENTS.md",
        "[file](docs/guide.md#über-große-dateien)",
        {
          tree: trackedTree(["AGENTS.md", "docs/guide.md"]),
          anchors: () => headingAnchors(doc),
          pathRoots: PATH_ROOTS,
        },
      ),
    ).toEqual([]);
  });
});

describe("missingFromWorkTree", () => {
  it("drops a deleted path and says how to stage or restore it", () => {
    const { present, notices } = missingFromWorkTree(
      ["AGENTS.md", "policies/gone.md"],
      new Set(["policies/gone.md"]),
    );
    expect(present).toEqual(["AGENTS.md"]);
    expect(notices).toEqual([
      "policies/gone.md is tracked but missing from the working tree, so references to it count as broken. Run git rm policies/gone.md to stage the removal, or git restore policies/gone.md to bring it back.",
    ]);
  });
});

describe("compareWithBaseline", () => {
  it("fails on a new problem and on a baseline entry that no longer breaks", () => {
    const problem = {
      key: "AGENTS.md -> gone.md",
      message: "AGENTS.md:1: gone.",
      candidates: [],
    };
    const baseline = (keys: string[]) => ({
      keys: new Set(keys),
      file: "scripts/checks/agent-docs.ts",
    });
    expect(compareWithBaseline([problem], baseline([problem.key]))).toEqual([]);
    expect(compareWithBaseline([problem], baseline([]))).toEqual([
      "AGENTS.md:1: gone. Point it at the tracked file or heading that holds the fact, or remove the reference.",
    ]);
    expect(compareWithBaseline([], baseline([problem.key]))).toEqual([
      "AGENTS.md -> gone.md resolves now or is gone: remove it from DOC_REFERENCE_BASELINE in scripts/checks/agent-docs.ts.",
    ]);
  });
});

describe("checkClaudeImports", () => {
  const read = (texts: Record<string, string>) => (path: string) =>
    texts[path] ?? "";

  it("passes an AGENTS.md whose sibling CLAUDE.md only imports it", () => {
    expect(
      checkClaudeImports(
        [
          "AGENTS.md",
          "CLAUDE.md",
          "packages/db/AGENTS.md",
          "packages/db/CLAUDE.md",
        ],
        read({
          "CLAUDE.md": "@AGENTS.md\n",
          "packages/db/CLAUDE.md": "@AGENTS.md\n",
        }),
      ),
    ).toEqual([]);
  });

  it("reports a missing CLAUDE.md, a CLAUDE.md with its own text and a CLAUDE.md without AGENTS.md", () => {
    expect(
      checkClaudeImports(
        [
          "apps/a/AGENTS.md",
          "apps/b/AGENTS.md",
          "apps/b/CLAUDE.md",
          "apps/c/CLAUDE.md",
        ],
        read({ "apps/b/CLAUDE.md": "@AGENTS.md\nMore rules.\n" }),
      ),
    ).toEqual([
      "apps/a/AGENTS.md has no sibling CLAUDE.md: add apps/a/CLAUDE.md that holds only the line @AGENTS.md, so Claude sessions load the guide.",
      "apps/b/CLAUDE.md must hold only the line @AGENTS.md: put its instructions in apps/b/AGENTS.md.",
      "apps/c/CLAUDE.md has no sibling AGENTS.md: move its instructions to apps/c/AGENTS.md and keep only the line @AGENTS.md in apps/c/CLAUDE.md.",
    ]);
  });
});

describe("checkAdrNames", () => {
  it("passes named ADRs with unique numbers", () => {
    expect(
      checkAdrNames([
        "docs/adr/0001-one.md",
        "apps/a/docs/adr/0002-two.md",
        "docs/adr-notes.md",
      ]),
    ).toEqual([]);
  });

  it("reports a malformed name and a repeated number", () => {
    expect(
      checkAdrNames([
        "docs/adr/new.md",
        "docs/adr/0001-one.md",
        "docs/adr/0001-two.md",
      ]),
    ).toEqual([
      "docs/adr/new.md: name an ADR NNNN-kebab-case-title.md, with the next free four-digit number of docs/adr.",
      "docs/adr/0001-two.md has the number 0001 of docs/adr/0001-one.md: give it the next free number of docs/adr.",
    ]);
  });
});

describe("checkNoSubmodules", () => {
  it("passes plain files and symlinks", () => {
    expect(
      checkNoSubmodules([
        { mode: "100644", path: "AGENTS.md" },
        { mode: "120000", path: ".claude/skills/grilling" },
      ]),
    ).toEqual([]);
  });

  it("reports .gitmodules and a gitlink", () => {
    expect(
      checkNoSubmodules([
        { mode: "100644", path: ".gitmodules" },
        { mode: "160000", path: "packages/pdfjs-dist" },
      ]),
    ).toEqual([
      ".gitmodules: the repository has no submodules (ADR 0082). Vendor upstream files with the vendor-upstream script of @zotlit/scripts.",
      "packages/pdfjs-dist is a submodule (ADR 0082): vendor its files with the vendor-upstream script of @zotlit/scripts instead.",
    ]);
  });
});

describe("checkFeatureRecipes", () => {
  const read = (texts: Record<string, string>) => (path: string) =>
    texts[path] ?? "";
  const dir = ".agents/skills/verify-zotlit-plugin/features";
  const recipes = {
    folder: dir,
    tools: ["mise run walk", "pnpm e2e:mobile"],
  } as const;
  const recipe = [
    "# Insert a citation",
    "",
    "The user inserts a citation.",
    "",
    "## Sub-features",
    "",
    "```sh",
    "## not a heading",
    "```",
    "",
    "## How to get to it (user POV)",
    "## Driving it with mise run walk",
    "## Gotchas",
  ].join("\n");

  it("passes recipes that the index lists, each with the four sections in order", () => {
    expect(
      checkFeatureRecipes(
        [`${dir}/README.md`, `${dir}/insert-citation.md`],
        read({
          [`${dir}/README.md`]:
            "- [Insert a citation](./insert-citation.md) covers it.",
          [`${dir}/insert-citation.md`]: recipe,
        }),
        recipes,
      ),
    ).toEqual([]);
  });

  it("passes a recipe that names the Android journey as its tool, and reports an unknown tool", () => {
    const check = (tool: string) =>
      checkFeatureRecipes(
        [`${dir}/README.md`, `${dir}/open-pdf.md`],
        read({
          [`${dir}/README.md`]: "- [Open a PDF](./open-pdf.md) covers it.",
          [`${dir}/open-pdf.md`]: recipe.replace("mise run walk", tool),
        }),
        recipes,
      );
    expect(check("pnpm e2e:mobile")).toEqual([]);
    expect(check("my hands")).toHaveLength(1);
  });

  it("reports a recipe that the index leaves out, a missing opening paragraph and sections out of order", () => {
    expect(
      checkFeatureRecipes(
        [`${dir}/README.md`, `${dir}/search.md`],
        read({
          [`${dir}/README.md`]: "- nothing yet",
          [`${dir}/search.md`]: [
            "# Search",
            "## Gotchas",
            "## Sub-features",
          ].join("\n"),
        }),
        recipes,
      ),
    ).toEqual([
      `${dir}/search.md is a feature recipe that ${dir}/README.md does not list: add a line that links it under "Features" in ${dir}/README.md.`,
      `${dir}/search.md: start the recipe with an H1 title and then one paragraph that says what the user does.`,
      `${dir}/search.md: give the recipe the H2 sections "Sub-features", "How to get to it (user POV)", "Driving it with mise run walk", "Gotchas", in this order and no others ("Driving it with pnpm e2e:mobile" for a recipe of that tool); it has "Gotchas", "Sub-features".`,
    ]);
  });
});

describe("checkAgentDocs", () => {
  it("returns failures, notices and the count of docs without printing or exiting", () => {
    const root = makeRepo({ "AGENTS.md": "# Guide\n" });
    const result = checkAgentDocs(root, {
      docGlobs: ["**/AGENTS.md"],
      pathRoots: PATH_ROOTS,
    });
    expect(result).toEqual({
      failures: [],
      notices: [],
      docs: 1,
      files: ["AGENTS.md"],
    });
  });

  it("reports a broken link, anchor and backticked path in a small repository", () => {
    const root = makeRepo({
      "AGENTS.md": [
        "[gone](docs/gone.md)",
        "[anchor](docs/guide.md#missing)",
        "`packages/db/gone.ts`",
      ].join("\n"),
      "docs/guide.md": "# Guide\n",
    });
    expect(
      checkAgentDocs(root, {
        docGlobs: ["**/AGENTS.md", "docs/**/*.md"],
        pathRoots: PATH_ROOTS,
      }).failures,
    ).toEqual([
      "AGENTS.md:1: the link docs/gone.md names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
      "AGENTS.md:2: the link docs/guide.md#missing names no heading of docs/guide.md. Point it at the tracked file or heading that holds the fact, or remove the reference.",
      "AGENTS.md:3: the backticked path packages/db/gone.ts names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
    ]);
  });

  it("ignores references inside fenced and generated blocks", () => {
    const root = makeRepo({
      "AGENTS.md": [
        "```md",
        "[gone](docs/gone.md)",
        "```",
        "<!-- BEGIN:rules -->",
        "`packages/db/gone.ts`",
        "<!-- END:rules -->",
        "<!-- tools:start -->",
        "[gone](docs/gone.md)",
        "<!-- tools:end -->",
      ].join("\n"),
    });
    const result = checkAgentDocs(root, {
      docGlobs: ["**/AGENTS.md"],
      pathRoots: PATH_ROOTS,
    });
    expect(result.failures).toEqual([]);
    expect(result.docs).toBe(1);
  });

  it("resolves a Unicode heading anchor in a small repository", () => {
    const root = makeRepo({
      "AGENTS.md": "[dateien](docs/guide.md#über-große-dateien)",
      "docs/guide.md": "# Guide\n\n## Über *große* Dateien\n",
    });
    expect(
      checkAgentDocs(root, {
        docGlobs: ["**/AGENTS.md", "docs/**/*.md"],
        pathRoots: PATH_ROOTS,
      }).failures,
    ).toEqual([]);
  });

  it("follows a symlink to a skill file and leaves the symlink out of the docs count", () => {
    const root = makeRepo({
      "AGENTS.md": "[skill](.claude/skills/own/SKILL.md)",
      ".agents/skills/own/SKILL.md": "# Own\n",
    });
    mkdirSync(join(root, ".claude/skills"), { recursive: true });
    symlinkSync("../../.agents/skills/own", join(root, ".claude/skills/own"));
    git(root, ["add", ".claude/skills/own"]);
    git(root, [
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.com",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "symlink",
    ]);
    const result = checkAgentDocs(root, {
      docGlobs: ["**/AGENTS.md", ".agents/**/*.md", ".claude/**/*.md"],
      pathRoots: PATH_ROOTS,
    });
    expect(result.failures).toEqual([]);
    expect(result.docs).toBe(2);
  });

  it("reads no text through a symlink whose target is missing", () => {
    const root = makeRepo({ "AGENTS.md": "# Guide\n" });
    symlinkSync("gone.md", join(root, "README.md"));
    git(root, ["add", "README.md"]);
    const result = checkAgentDocs(root, {
      docGlobs: ["**/AGENTS.md", "**/README.md"],
      pathRoots: PATH_ROOTS,
    });
    expect(result.failures).toEqual([]);
    expect(result.docs).toBe(1);
  });

  it("reports a link to a symlink whose target is missing, and still ignores a git-ignored target", () => {
    const root = makeRepo({
      ".gitignore": "packages/generated/\n",
      "AGENTS.md":
        "[gone](docs/link.md)\n[beyond](docs/link.md/inner.md)\n`packages/generated/out.ts`",
      "docs/README.md": "# Docs\n",
    });
    symlinkSync("gone.md", join(root, "docs/link.md"));
    git(root, ["add", "docs/link.md"]);
    expect(
      checkAgentDocs(root, {
        docGlobs: ["**/AGENTS.md"],
        pathRoots: ["packages"],
      }).failures,
    ).toEqual([
      "AGENTS.md:1: the link docs/link.md names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
      "AGENTS.md:2: the link docs/link.md/inner.md names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
    ]);
  });

  it("reports a link beyond an untracked symlink", () => {
    const root = makeRepo({ "AGENTS.md": "[beyond](out/inner.md)" });
    symlinkSync("elsewhere", join(root, "out"));
    expect(
      checkAgentDocs(root, {
        docGlobs: ["**/AGENTS.md"],
        pathRoots: PATH_ROOTS,
      }).failures,
    ).toEqual([
      "AGENTS.md:1: the link out/inner.md names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
    ]);
  });

  it("reports a tracked doc deleted from the work tree in notices and breaks references to it", () => {
    const root = makeRepo({
      "AGENTS.md": "[gone](docs/gone.md)",
      "docs/gone.md": "# Gone\n",
    });
    rmSync(join(root, "docs/gone.md"));
    const result = checkAgentDocs(root, {
      docGlobs: ["**/AGENTS.md", "docs/**/*.md"],
      pathRoots: PATH_ROOTS,
    });
    expect(result.docs).toBe(1);
    expect(result.notices).toEqual([
      "docs/gone.md is tracked but missing from the working tree, so references to it count as broken. Run git rm docs/gone.md to stage the removal, or git restore docs/gone.md to bring it back.",
    ]);
    expect(result.failures).toEqual([
      "AGENTS.md:1: the link docs/gone.md names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
    ]);
  });

  it("ignores a broken reference to a git-ignored target and reports a non-ignored one", () => {
    const root = makeRepo({
      ".gitignore": "packages/generated/\n",
      "AGENTS.md": "`packages/generated/out.ts`\n`packages/missing.ts`",
    });
    expect(
      checkAgentDocs(root, {
        docGlobs: ["**/AGENTS.md"],
        pathRoots: ["packages"],
      }).failures,
    ).toEqual([
      "AGENTS.md:2: the backticked path packages/missing.ts names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
    ]);
  });

  it("reads a skills-lock.json for the root and each apps skill root", () => {
    const root = makeRepo({
      "AGENTS.md": "# Guide\n",
      "skills-lock.json": JSON.stringify({
        skills: { vendored: { computedHash: "abc" } },
      }),
      ".agents/skills/own/SKILL.md": "# Own\n",
      ".agents/skills/vendored/SKILL.md": "[gone](missing.md)",
      "apps/a/skills-lock.json": JSON.stringify({
        skills: { "app-vendored": { computedHash: "xyz" } },
      }),
      "apps/a/.agents/skills/app-vendored/SKILL.md": "[gone](missing.md)",
      "apps/a/.agents/skills/app-own/SKILL.md": "# App own\n",
    });
    const result = checkAgentDocs(root, {
      docGlobs: [
        "**/AGENTS.md",
        ".agents/skills/*/**/*.md",
        "apps/*/.agents/skills/*/**/*.md",
      ],
      pathRoots: PATH_ROOTS,
    });
    expect(result.failures).toEqual([]);
    expect(result.docs).toBe(3);
  });

  it("reads untracked new files only when includeUntracked is set", () => {
    const root = makeRepo({
      "AGENTS.md": "[new](docs/new.md)",
    });
    write(root, "docs/new.md", "# New\n");
    expect(
      checkAgentDocs(root, {
        docGlobs: ["**/AGENTS.md", "docs/**/*.md"],
        pathRoots: PATH_ROOTS,
      }),
    ).toEqual({
      failures: [
        "AGENTS.md:1: the link docs/new.md names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
      ],
      notices: [],
      docs: 1,
      files: ["AGENTS.md"],
    });
    const result = checkAgentDocs(root, {
      docGlobs: ["**/AGENTS.md", "docs/**/*.md"],
      pathRoots: PATH_ROOTS,
      includeUntracked: true,
    });
    expect(result.failures).toEqual([]);
    expect(result.docs).toBe(2);
  });

  it("checks CLAUDE.md beside each AGENTS.md only when claudeImports runs", () => {
    const root = makeRepo({ "AGENTS.md": "# Guide\n" });
    const options = {
      docGlobs: ["**/AGENTS.md"],
      pathRoots: PATH_ROOTS,
    };
    expect(checkAgentDocs(root, options).failures).toEqual([]);
    expect(
      checkAgentDocs(root, {
        ...options,
        structure: { claudeImports: true },
      }).failures,
    ).toEqual([
      "AGENTS.md has no sibling CLAUDE.md: add CLAUDE.md that holds only the line @AGENTS.md, so Claude sessions load the guide.",
    ]);
    commit(root, { "CLAUDE.md": "@AGENTS.md\n" });
    expect(
      checkAgentDocs(root, {
        ...options,
        structure: { claudeImports: true },
      }).failures,
    ).toEqual([]);
  });

  it("checks ADR names and numbers only when adrNames runs", () => {
    const root = makeRepo({
      "docs/adr/0001-one.md": "# One\n",
      "docs/adr/0001-two.md": "# Two\n",
      "docs/adr/new.md": "# New\n",
    });
    const options = {
      docGlobs: ["docs/**/*.md"],
      pathRoots: PATH_ROOTS,
    };
    expect(checkAgentDocs(root, options).failures).toEqual([]);
    expect(
      checkAgentDocs(root, { ...options, structure: { adrNames: true } })
        .failures,
    ).toEqual([
      "docs/adr/0001-two.md has the number 0001 of docs/adr/0001-one.md: give it the next free number of docs/adr.",
      "docs/adr/new.md: name an ADR NNNN-kebab-case-title.md, with the next free four-digit number of docs/adr.",
    ]);
  });

  it("reports submodules only when noSubmodules runs", () => {
    const root = makeRepo({ ".gitmodules": "[submodule]\n" });
    const options = {
      docGlobs: ["**/AGENTS.md"],
      pathRoots: PATH_ROOTS,
    };
    expect(checkAgentDocs(root, options).failures).toEqual([]);
    expect(
      checkAgentDocs(root, { ...options, structure: { noSubmodules: true } })
        .failures,
    ).toEqual([
      ".gitmodules: the repository has no submodules (ADR 0082). Vendor upstream files with the vendor-upstream script of @zotlit/scripts.",
    ]);
  });

  it("checks feature recipes in the configured folder with the configured tool", () => {
    const folder = "custom/features";
    const recipe = [
      "# A recipe",
      "",
      "What the user does.",
      "",
      "## Sub-features",
      "## How to get to it (user POV)",
      "## Driving it with the playwright MCP",
      "## Gotchas",
    ].join("\n");
    const root = makeRepo({
      [`${folder}/README.md`]: "- [A recipe](./recipe.md)",
      [`${folder}/recipe.md`]: recipe,
    });
    const options = {
      docGlobs: ["**/AGENTS.md"],
      pathRoots: PATH_ROOTS,
    };
    expect(
      checkAgentDocs(root, {
        ...options,
        structure: {
          featureRecipes: { folder, tools: ["the playwright MCP"] },
        },
      }).failures,
    ).toEqual([]);
    commit(root, { [`${folder}/unlisted.md`]: "Unlisted\n" });
    expect(
      checkAgentDocs(root, {
        ...options,
        structure: {
          featureRecipes: { folder, tools: ["the playwright MCP"] },
        },
      }).failures,
    ).toEqual([
      `${folder}/unlisted.md is a feature recipe that ${folder}/README.md does not list: add a line that links it under "Features" in ${folder}/README.md.`,
      `${folder}/unlisted.md: start the recipe with an H1 title and then one paragraph that says what the user does.`,
      `${folder}/unlisted.md: give the recipe the H2 sections "Sub-features", "How to get to it (user POV)", "Driving it with the playwright MCP", "Gotchas", in this order and no others; it has none.`,
    ]);
  });

  it("uses the configured path roots for backticked paths", () => {
    const root = makeRepo({
      "AGENTS.md": "`custom/missing.ts`",
    });
    expect(
      checkAgentDocs(root, {
        docGlobs: ["**/AGENTS.md"],
        pathRoots: PATH_ROOTS,
      }).failures,
    ).toEqual([]);
    expect(
      checkAgentDocs(root, {
        docGlobs: ["**/AGENTS.md"],
        pathRoots: ["custom"],
      }).failures,
    ).toEqual([
      "AGENTS.md:1: the backticked path custom/missing.ts names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
    ]);
  });

  it("suppresses baseline keys and reports a stale entry with its baseline file", () => {
    const root = makeRepo({
      "AGENTS.md": "[gone](docs/gone.md)",
    });
    const options = {
      docGlobs: ["**/AGENTS.md"],
      pathRoots: PATH_ROOTS,
    };
    expect(
      checkAgentDocs(root, {
        ...options,
        baseline: {
          keys: new Set(["AGENTS.md -> docs/gone.md"]),
          file: "scripts/check.ts",
        },
      }).failures,
    ).toEqual([]);
    expect(
      checkAgentDocs(root, {
        ...options,
        baseline: {
          keys: new Set(["AGENTS.md -> docs/other.md"]),
          file: "scripts/check.ts",
        },
      }).failures,
    ).toEqual([
      "AGENTS.md:1: the link docs/gone.md names no tracked file or directory. Point it at the tracked file or heading that holds the fact, or remove the reference.",
      "AGENTS.md -> docs/other.md resolves now or is gone: remove it from DOC_REFERENCE_BASELINE in scripts/check.ts.",
    ]);
  });
});
