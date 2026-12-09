import { describe, expect, it } from "vitest";

import type { SessionEvidence } from "./report.ts";
import {
  IMAGE_PROXY_LIMIT,
  evidenceKey,
  judgeBuild,
  judgeSource,
  reportBody,
} from "./report.ts";

const evidence: SessionEvidence = {
  stamp: "2026-12-09T08-33-16",
  source: { commit: "da6146d19abcdef", copy: "copy-of-head" },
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
      step: { verb: "click", loc: { role: "button", name: "Show steps" } },
      line: 'await walk.click(run.vaultId, { role: "button", name: run.m.welcome_show_steps() });',
      startMs: 65_000,
      endMs: 65_400,
      shot: "steps/02-click.png",
    },
  ],
  shots: ["shots/no-match.png"],
  files: [],
  video: "walk.mp4",
  preview: "walk.gif",
};

describe("reportBody", () => {
  it("shows the preview, links the recording, and lists each step and each shot", () => {
    const body = reportBody(
      evidence,
      (file) => `https://example.test/${file}`,
      {
        verdict: { ran: "da6146d19", problem: null },
        bytes: (file) => (file === "walk.mp4" ? 3_145_728 : 1000),
      },
    );
    expect(body).toContain(
      "Walk session 2026-12-09T08-33-16 on da6146d19: 2 steps in 1:05.",
    );
    expect(body).toContain("This is the head of the pull request.");
    expect(body).toContain(
      "![The walk with each step named](https://example.test/walk.gif)",
    );
    expect(body).toContain(
      "[Recording of the whole display (MP4, 3.0 MiB)](https://example.test/walk.mp4)",
    );
    expect(body).toContain(
      '| 2 | 1:05 | `await walk.click(run.vaultId, { role: "button", name: run.m.welcome_show_steps() });` | <a href="https://example.test/steps/02-click.png"><img src="https://example.test/steps/02-click.png" width="240"></a> |',
    );
    expect(body).toContain(
      '| no-match | <a href="https://example.test/shots/no-match.png"><img src="https://example.test/shots/no-match.png" width="240"></a> |',
    );
  });

  it("puts the problem of the source in a warning", () => {
    const body = reportBody(evidence, (file) => file, {
      verdict: { ran: "9f68a2abf", problem: "the walk ran on 9f68a2abf." },
      bytes: () => 1000,
    });
    expect(body).toContain(
      "> This evidence is not of the head of the pull request: the walk ran on 9f68a2abf.",
    );
  });
});

describe("judgeSource", () => {
  const check = {
    head: "c2914715c0000",
    headCopy: "copy-of-head",
    commitCopy: "copy-of-head",
  };

  it("accepts a copy whose files are those of the head", () => {
    expect(
      judgeSource({ commit: "c2914715c0000", copy: "copy-of-head" }, check),
    ).toEqual({ ran: "c2914715c", problem: null });
  });

  it("names the head when the copy is the head, also when the worktree was at another commit when the walk was ready", () => {
    expect(
      judgeSource({ commit: "05b5fcdd10000", copy: "copy-of-head" }, check),
    ).toEqual({ ran: "c2914715c", problem: null });
  });

  it("names another commit when the copy is that commit", () => {
    expect(
      judgeSource(
        { commit: "05b5fcdd10000", copy: "copy-of-parent" },
        { ...check, commitCopy: "copy-of-parent" },
      ),
    ).toEqual({
      ran: "05b5fcdd1",
      problem:
        "the walk ran on 05b5fcdd1, not on the head c2914715c of the pull request.",
    });
  });

  it("refuses a copy that matches no commit, even when the worktree was back at the head when the walk was ready", () => {
    expect(
      judgeSource({ commit: "c2914715c0000", copy: "copy-of-parent" }, check)
        .problem,
    ).toBe(
      "the copied files are not those of the head c2914715c of the pull request: uncommitted edits, or a change to the worktree while the walk started (the worktree was at c2914715c when the walk was ready).",
    );
  });

  it("refuses a session that recorded no copy", () => {
    expect(judgeSource(null, check).problem).toMatch(
      /no hash of the copied files/,
    );
  });
});

describe("the evidence in the bucket", () => {
  it("links a preview above GitHub's image proxy limit in place of showing it", () => {
    const body = reportBody(evidence, (file) => file, {
      verdict: { ran: "da6146d19", problem: null },
      bytes: (file) => (file === "walk.gif" ? IMAGE_PROXY_LIMIT + 1 : 1000),
    });
    expect(body).not.toContain("![The walk with each step named]");
    expect(body).toContain(
      "[Preview of the walk (GIF, 5.0 MiB; GitHub shows a GIF inline only up to 5 MiB)](walk.gif)",
    );
    expect(body).toContain(
      "The files of this report are deleted 180 days after the upload.",
    );
  });

  it("puts each file under the report's token with the hash of its bytes", () => {
    expect(
      evidenceKey({
        repo: "aidenlx/zotlit-repo",
        pr: 957,
        token: "0123456789abcdef0123456789abcdef",
        file: "steps/01-command.png",
        bytes: new TextEncoder().encode("abc"),
      }),
    ).toBe(
      "aidenlx/zotlit-repo/pr-957/0123456789abcdef0123456789abcdef/ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad.png",
    );
  });
});

describe("judgeBuild", () => {
  const stored = {
    digest: "abcdef0123456789",
    sha256: { "a.so": "1111", "b.wasm": "2222" },
  };

  it("accepts the binaries of the stored build of the head", () => {
    expect(
      judgeBuild({ "a.so": "1111", "b.wasm": "2222", SHA256SUMS: "x" }, stored),
    ).toBeNull();
  });

  it("refuses a changed binary, also when the SHA256SUMS of the copy states its hash", () => {
    expect(judgeBuild({ "a.so": "9999", "b.wasm": "2222" }, stored)).toBe(
      "the Tokenizer Build that the walk ran is not the stored build of the head: a.so differs.",
    );
  });

  it("refuses when the store has no build of the head, or the session recorded none", () => {
    expect(judgeBuild({}, { ...stored, sha256: null })).toMatch(
      /the store has no Tokenizer Build of the source digest abcdef012345/,
    );
    expect(judgeBuild(undefined, stored)).toMatch(
      /no hash of the Tokenizer Build/,
    );
  });
});

describe("the flags of the run", () => {
  it("names each flag that changes what runs", () => {
    const body = reportBody(
      {
        ...evidence,
        source: {
          commit: "da6146d19abcdef",
          copy: "copy-of-head",
          flags: { ANNOTATION_SUGGESTER_ENABLED: "true" },
        },
      },
      (file) => file,
      { verdict: { ran: "da6146d19", problem: null }, bytes: () => 1000 },
    );
    expect(body).toContain("Run with `ANNOTATION_SUGGESTER_ENABLED=true`.");
  });
});

describe("the sizes and the files of the session", () => {
  it("gives a small recording in KiB and links steps.ts, steps.json and steps.srt", () => {
    const body = reportBody(
      { ...evidence, files: ["steps.ts", "steps.json", "steps.srt"] },
      (file) => `u/${file}`,
      { verdict: { ran: "da6146d19", problem: null }, bytes: () => 49_801 },
    );
    expect(body).toContain("(MP4, 49 KiB)");
    expect(body).toContain(
      "Files of the session: [steps.ts](u/steps.ts), [steps.json](u/steps.json), [steps.srt](u/steps.srt).",
    );
  });
});
