import { describe, expect, it } from "vitest";

import { readPublished } from "./pr-artifact.ts";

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
