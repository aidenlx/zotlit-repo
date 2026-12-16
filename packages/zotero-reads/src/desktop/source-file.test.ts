import { describe, expect, it } from "vitest";

import { sourceFile } from "./source-file.ts";

describe("sourceFile", () => {
  it.each([
    {
      case: "a new file at the path of a deleted one on Linux ext4, with the inode number of the deleted file",
      platform: "linux",
      before: { ino: 33776325n, birthtimeNs: 1797463274401997011n },
      after: { ino: 33776325n, birthtimeNs: 1797463275688997011n },
      same: false,
    },
    {
      case: "the same file on a Linux FAT32 drive after the kernel gave it another inode number",
      platform: "linux",
      before: { ino: 164n, birthtimeNs: 1797463519490000000n },
      after: { ino: 167n, birthtimeNs: 1797463519490000000n },
      same: true,
    },
    {
      case: "a Finder copy of a backup on macOS, which keeps the birth time of the file",
      platform: "darwin",
      before: { ino: 431730869n, birthtimeNs: 1797463596784585405n },
      after: { ino: 431730887n, birthtimeNs: 1797463596784585405n },
      same: false,
    },
    {
      case: "a backup put at the path on a Linux file system with no birth time",
      platform: "linux",
      before: { ino: 431720178n, birthtimeNs: 0n },
      after: { ino: 431720261n, birthtimeNs: 0n },
      same: false,
    },
  ] as const)("$case ($platform)", ({ platform, before, after, same }) => {
    expect(
      sourceFile(before, "XmplKey8", platform) ===
        sourceFile(after, "XmplKey8", platform),
    ).toBe(same);
  });

  it("names another Zotero database copied over the file as another file", () => {
    const stat = { ino: 431718590n, birthtimeNs: 1797463162909334023n };
    expect(sourceFile(stat, "XmplKey8", "darwin")).not.toBe(
      sourceFile(stat, "OtherKy9", "darwin"),
    );
  });
});
