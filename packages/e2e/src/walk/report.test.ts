import { describe, expect, it } from "vitest";

import type { SessionEvidence } from "./report.ts";
import { EVIDENCE_IDENTITY, reportBody, sourceProblem } from "./report.ts";

describe("reportBody", () => {
  it("shows the preview, links the recording, and lists each step with its time, line and screenshot", () => {
    const body = reportBody(
      {
        stamp: "2026-12-09T08-33-16",
        source: { commit: "da6146d19abcdef", dirty: false },
        steps: [
          {
            n: 1,
            step: { verb: "command", id: "zotlit:open-library-view" },
            line: 'await walk.command(run.vaultId, "zotlit:open-library-view");',
            startMs: 2100,
            endMs: 2600,
            shot: "steps/01-command.png",
          },
          {
            n: 2,
            step: {
              verb: "click",
              loc: { role: "button", name: "Show steps" },
            },
            line: 'await walk.click(run.vaultId, { role: "button", name: run.m.welcome_show_steps() });',
            startMs: 65_000,
            endMs: 65_400,
            shot: "steps/02-click.png",
          },
        ],
        files: [],
        video: "walk.mp4",
        preview: "walk.gif",
      },
      (file) => `https://example.test/${file}`,
      { head: "da6146d19abcdef", videoBytes: 3_145_728 },
    );
    expect(body).toContain(
      "Walk session 2026-12-09T08-33-16 on da6146d19: 2 steps in 1:05.",
    );
    expect(body).toContain("This is the head of the pull request.");
    expect(body).toContain(
      "![The walk with each step named](https://example.test/walk.gif)",
    );
    expect(body).toContain(
      "[Recording of the whole display (MP4, 3.0 MB)](https://example.test/walk.mp4)",
    );
    expect(body).toContain(
      '| 2 | 1:05 | `await walk.click(run.vaultId, { role: "button", name: run.m.welcome_show_steps() });` | <a href="https://example.test/steps/02-click.png"><img src="https://example.test/steps/02-click.png" width="240"></a> |',
    );
  });

  it("warns in the comment when the walk ran on another commit or with uncommitted edits", () => {
    const evidence: SessionEvidence = {
      stamp: "2026-12-09T10-34-11",
      source: { commit: "9f68a2abf0000", dirty: true },
      steps: [],
      files: [],
      video: null,
      preview: null,
    };
    const body = reportBody(evidence, (file) => file, {
      head: "687e3c5af0000",
      videoBytes: null,
    });
    expect(body).toContain(
      "Walk session 2026-12-09T10-34-11 on 9f68a2abf with uncommitted edits: 0 steps in 0:00.",
    );
    expect(body).toContain(
      "> This evidence is not of the head of the pull request: the walk ran on 9f68a2abf, not on the head 687e3c5af of the pull request, and the worktree had uncommitted edits.",
    );
  });
});

describe("sourceProblem", () => {
  it("accepts only a clean walk of the head", () => {
    expect(sourceProblem({ commit: "abc", dirty: false }, "abc")).toBeNull();
    expect(sourceProblem({ commit: "abc", dirty: true }, "abc")).toBe(
      "the worktree had uncommitted edits.",
    );
    expect(sourceProblem(null, "abc")).toMatch(/recorded no commit/);
  });
});

describe("the evidence commit", () => {
  it("names no person and no machine", () => {
    expect(Object.values(EVIDENCE_IDENTITY)).toEqual([
      "ZotLit walk evidence",
      "walk-evidence@zotlit.invalid",
      "ZotLit walk evidence",
      "walk-evidence@zotlit.invalid",
    ]);
  });
});
