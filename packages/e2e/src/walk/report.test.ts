import { describe, expect, it } from "vitest";

import { reportBody } from "./report.ts";

describe("reportBody", () => {
  it("shows the preview, links the recording, and lists each step with its time, line and screenshot", () => {
    const body = reportBody(
      {
        stamp: "2026-12-09T08-33-16",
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
});
