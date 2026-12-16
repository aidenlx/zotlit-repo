import { describe, expect, it } from "vitest";

import type { SessionEvidence } from "./report.ts";
import {
  IMAGES_PER_ARTIFACT,
  commentBody,
  judgeBuild,
  judgeSource,
  readPublished,
  reportParts,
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
  video: "walk.mp4",
};

const onHead = { ran: "da6146d19", problem: null };

describe("reportParts", () => {
  it("plays the recording, and lists and attaches each step and each shot", () => {
    const [part, ...others] = reportParts(evidence, onHead);
    expect(others).toEqual([]);
    expect(part!.name).toBe("Walk 2026-12-09T08-33-16");
    expect(part!.attachments).toEqual([
      "walk.mp4",
      "steps/01-command.png",
      "steps/02-click.png",
      "shots/no-match.png",
    ]);
    const { body } = part!;
    expect(body).toContain(
      "Walk session 2026-12-09T08-33-16 on da6146d19: 2 steps in 1:05.",
    );
    expect(body).toContain("This is the head of the pull request.");
    expect(body).toContain(
      "\n\n![Recording of the whole display](./walk.mp4)\n\n",
    );
    expect(body).toContain(
      '| 2 | 1:05 | `await walk.click(run.vaultId, { role: "button", name: run.m.welcome_show_steps() });` | ![Step 2](./steps/02-click.png) |',
    );
    expect(body).toContain("| no-match | ![no-match](./shots/no-match.png) |");
  });

  it("puts the problem of the source in a warning", () => {
    const [part] = reportParts(evidence, {
      ran: "9f68a2abf",
      problem: "the walk ran on 9f68a2abf.",
    });
    expect(part!.body).toContain(
      "> This evidence is not of the head of the pull request: the walk ran on 9f68a2abf.",
    );
  });

  it("splits a long walk, so that each image is in one part and no part is above the limit of 50 attachments", () => {
    const steps = Array.from({ length: 128 }, (_, index) => ({
      ...evidence.steps[0]!,
      n: index + 1,
      shot: `steps/${index + 1}.png`,
    }));
    const parts = reportParts({ ...evidence, steps }, onHead);
    expect(parts.map(({ name }) => name)).toEqual([
      "Walk 2026-12-09T08-33-16",
      "Walk 2026-12-09T08-33-16 part 2",
      "Walk 2026-12-09T08-33-16 part 3",
    ]);
    expect(parts.map(({ attachments }) => attachments.length)).toEqual([
      IMAGES_PER_ARTIFACT + 1,
      IMAGES_PER_ARTIFACT,
      129 - 2 * IMAGES_PER_ARTIFACT,
    ]);
    expect(parts.flatMap(({ attachments }) => attachments)).toEqual([
      "walk.mp4",
      ...steps.map(({ shot }) => shot),
      "shots/no-match.png",
    ]);
    for (const { body, attachments } of parts)
      for (const file of attachments) expect(body).toContain(`(./${file})`);
  });

  it("reports a session with no step and no recording", () => {
    const [part] = reportParts(
      { ...evidence, steps: [], shots: [], video: null },
      onHead,
    );
    expect(part!.attachments).toEqual([]);
    expect(part!.body).toContain("0 steps in 0:00.");
  });

  it("names each flag that changes what runs", () => {
    const [part] = reportParts(
      {
        ...evidence,
        source: {
          commit: "da6146d19abcdef",
          copy: "copy-of-head",
          flags: { ANNOTATION_SUGGESTER_ENABLED: "true" },
        },
      },
      onHead,
    );
    expect(part!.body).toContain(
      "Run with `ANNOTATION_SUGGESTER_ENABLED=true`.",
    );
  });
});

describe("commentBody", () => {
  const links = [
    { name: "Walk a", url: "https://e/1" },
    { name: "Walk a part 2", url: "https://e/2" },
  ];

  it("gives the session and a link to each part in one line", () => {
    expect(commentBody(evidence, onHead, links)).toBe(
      "Walk session 2026-12-09T08-33-16 on da6146d19: 2 steps in 1:05. Recording and screenshots: [Walk a](https://e/1), [Walk a part 2](https://e/2).\n",
    );
  });

  it("keeps the warning about another source", () => {
    expect(
      commentBody(evidence, { ran: "x", problem: "other files." }, links),
    ).toContain(
      "> [!WARNING]\n> This evidence is not of the head of the pull request: other files.",
    );
  });
});

describe("readPublished", () => {
  it("reads the number of a created or updated artifact", () => {
    expect(readPublished("created\t7\tWalk\treport-1.md\t\n")).toEqual({
      number: 7,
    });
    expect(readPublished("updated\t7\tWalk\treport-1.md\t\n")).toEqual({
      number: 7,
    });
  });

  it("reports a failed save, a failed attachment and no output", () => {
    expect(readPublished("failed\t\tWalk\treport-1.md\tHTTP 404\n")).toEqual({
      problem: "HTTP 404",
    });
    expect(
      readPublished("created\t7\tWalk\treport-1.md\tcould not upload\n"),
    ).toEqual({ problem: "could not upload" });
    expect(readPublished("")).toEqual({ problem: "it printed no result" });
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
