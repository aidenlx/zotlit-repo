import { describe, expect, it } from "vitest";

import type { ZoteroFileProblem } from "./refusal.ts";
import { refusalOf } from "./refusal.ts";

const image = (pageLabel: string | null, problem: ZoteroFileProblem) => ({
  subject: { kind: "annotation" as const, key: "FDRFQ7C2", pageLabel },
  problem,
});

describe("ZoteroFilesRefused", () => {
  it("gives each reason once, and each image or file of it once", () => {
    const refused = refusalOf([
      image("3", { reason: "missing" }),
      image(null, { reason: "missing" }),
      image("3", { reason: "missing" }),
      {
        subject: { kind: "file", key: "SCAN2345", name: "scan.pdf" },
        problem: { reason: "folder-not-approved", folder: "/Users/ada/Scans" },
      },
    ])!;

    expect(refused.groups.map(({ subjects }) => subjects.length)).toEqual([
      2, 1,
    ]);
  });
});
