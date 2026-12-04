import { describe, expect, it } from "vitest";

import { releaseCli, releaseRequest } from "./site-release.ts";

async function parse(args: string[]) {
  const argv = await releaseCli(args, "origin/main")
    .exitProcess(false)
    .fail((message, error) => {
      throw error ?? new Error(message);
    })
    .parseAsync();
  return releaseRequest(argv);
}

describe("site:release arguments", () => {
  it.each([
    [
      ["--pick", "271"],
      { pick: [{ pr: 271 }], bootstrap: false, dryRun: false },
    ],
    [
      ["--pick", "271", "275", "--dry-run"],
      { pick: [{ pr: 271 }, { pr: 275 }], bootstrap: false, dryRun: true },
    ],
    [
      ["--pick", "478:04f807253", "271"],
      {
        pick: [{ pr: 478, commit: "04f807253" }, { pr: 271 }],
        bootstrap: false,
        dryRun: false,
      },
    ],
    [["--to", "abc123"], { to: "abc123", bootstrap: false, dryRun: false }],
    [["--to"], { to: undefined, bootstrap: false, dryRun: false }],
    [
      ["--revert-to", "site-1"],
      { revertTo: "site-1", bootstrap: false, dryRun: false },
    ],
    [
      ["--revert-content", "abc123", "--dry-run"],
      { revertContent: "abc123", bootstrap: false, dryRun: true },
    ],
    [["--code"], { code: { commit: undefined }, bootstrap: false }],
    [
      ["--code", "abc123", "--dry-run"],
      { code: { commit: "abc123" }, dryRun: true },
    ],
    [
      ["--bootstrap", "--to", "abc123"],
      { to: "abc123", bootstrap: true, dryRun: false },
    ],
  ])("accepts the mode %j", async (args, request) => {
    expect(await parse(args)).toMatchObject(request);
  });

  it.each([
    [["--pick", "271", "--bootstrap"], "pick and bootstrap"],
    [["--pick", "271", "--to", "abc123"], "pick and to"],
    [["--pick", "271", "--revert-to", "site-1"], "pick and revert-to"],
    [["--revert-to", "site-1", "--bootstrap"], "revert-to and bootstrap"],
    [["--revert-to", "site-1", "--to", "abc123"], "revert-to and to"],
    [
      ["--revert-content", "abc123", "--pick", "271"],
      "revert-content and pick",
    ],
    [["--revert-content", "abc123", "--to", "abc123"], "revert-content and to"],
    [
      ["--revert-content", "abc123", "--revert-to", "site-1"],
      "revert-content and revert-to",
    ],
    [
      ["--revert-content", "abc123", "--bootstrap"],
      "revert-content and bootstrap",
    ],
    [["--code", "--to", "abc123"], "code and to"],
    [["--code", "--pick", "271"], "code and pick"],
    [
      ["--code", "abc123", "--revert-content", "def456"],
      "code and revert-content",
    ],
  ])("refuses the conflicting modes %j", async (args, pair) => {
    await expect(parse(args)).rejects.toThrow(
      `Arguments ${pair} are mutually exclusive`,
    );
  });

  it.each([["478:"], ["478:xyz"], ["pr478"], ["478:04f8"]])(
    "refuses the pick %j",
    async (pick) => {
      await expect(parse(["--pick", pick])).rejects.toThrow(
        "--pick takes a record PR number",
      );
    },
  );

  it("asks for a mode when none is named", async () => {
    await expect(parse(["--dry-run"])).rejects.toThrow("Name a mode");
  });
});
