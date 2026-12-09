import { describe, expect, it } from "vitest";

import {
  checkDocReferences,
  docReferences,
  githubSlug,
  headingAnchors,
  missingFromWorkTree,
  readsReferences,
  trackedTree,
} from "./agent-doc-refs.ts";

const tree = trackedTree(
  [
    "AGENTS.md",
    "docs/guide.md",
    "packages/db/AGENTS.md",
    "packages/db/scripts/generate.ts",
    "packages/db/src/index.ts",
    ".agents/skills/wayfinder/SKILL.md",
    ".claude/skills/wayfinder",
  ],
  new Map([[".claude/skills/wayfinder", ".agents/skills/wayfinder"]]),
);
const texts: Record<string, string> = {
  "docs/guide.md":
    "# Guide\n\n## Run the `pnpm verify` step\n\n## Notes\n\n## Notes\n",
  "packages/db/AGENTS.md": "# DB\n",
};
const source = {
  tree,
  anchors: (path: string) => headingAnchors(texts[path] ?? ""),
};
const problems = (doc: string, text: string) =>
  checkDocReferences(doc, text, source).map(({ message }) => message);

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
    ].join("\n");
    expect(docReferences(text)).toEqual([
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
          "[self](#db), [skill](../../.claude/skills/wayfinder/SKILL.md), [dir](src/)",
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
});

describe("readsReferences", () => {
  it.each([
    "AGENTS.md",
    "docs/adr/0076-checks-run-before-push-and-ci-runs-only-to-release.md",
    "apps/docs/docs/adr/0004-docs-chrome-adapts-owned-fumadocs-slots.md",
    "apps/obsidian/docs/obsidian-errors.md",
    "skills/zotlit-query/SKILL.md",
    "apps/docs/DESIGN.md",
    "packages/account/models/MANIFEST.md",
    "packages/db/drizzle/ZOTERO_MIGRATION.md",
    ".github/pull_request_template.md",
  ])("reads %s", (path) => {
    expect(readsReferences(path)).toBe(true);
  });

  it.each([
    "TRADEMARKS.md",
    "licences/sqlite-wasm-LICENSE.md",
    "packages/scripts/lib/fixture/vault-pages/Scan target.md",
    "packages/zotero-reads/src/worker/web-api-machine.table.md",
    "apps/docs/content/docs/index.md",
  ])("skips %s", (path) => {
    expect(readsReferences(path)).toBe(false);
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
