import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import {
  appendFileSync,
  copyFileSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { snapshotSource } from "./read-source.ts";
import { sourceFile } from "./source-file.ts";

describe("sourceFile", () => {
  it.each([
    {
      case: "the same file on a Linux FAT32 drive of a kernel before 6.0, which gives no birth time and another inode number at each mount",
      platform: "linux",
      before: { ino: 172n, birthtimeNs: 0n, ctimeNs: 978307200000000000n },
      after: { ino: 180n, birthtimeNs: 0n, ctimeNs: 978307200000000000n },
      same: true,
    },
    {
      case: "the same file on a Linux exFAT drive through exfat-fuse after the kernel gave it another inode number",
      platform: "linux",
      before: { ino: 2n, birthtimeNs: 0n, ctimeNs: 978307200000000000n },
      after: { ino: 10n, birthtimeNs: 0n, ctimeNs: 978307200000000000n },
      same: true,
    },
    {
      case: "the same file after a write where Linux refuses statx, so that Node gives the change time as the birth time",
      platform: "linux",
      before: {
        ino: 6255491n,
        birthtimeNs: 1797465972548215051n,
        ctimeNs: 1797465972548215051n,
      },
      after: {
        ino: 6255491n,
        birthtimeNs: 1797465974859792011n,
        ctimeNs: 1797465974859792011n,
      },
      same: true,
    },
    {
      case: "the same file on a Linux FAT32 drive of kernel 7.0 after the kernel gave it another inode number",
      platform: "linux",
      before: {
        ino: 172n,
        birthtimeNs: 1797465896700000000n,
        ctimeNs: 978307200000000000n,
      },
      after: {
        ino: 180n,
        birthtimeNs: 1797465896700000000n,
        ctimeNs: 978307200000000000n,
      },
      same: true,
    },
    {
      case: "a delete then a copy on Linux ext4, which gives the new file the inode number of the deleted one",
      platform: "linux",
      before: {
        ino: 14n,
        birthtimeNs: 1797463425433489011n,
        ctimeNs: 1797463425434331428n,
      },
      after: {
        ino: 14n,
        birthtimeNs: 1797463426697489012n,
        ctimeNs: 1797463426698036262n,
      },
      same: false,
    },
    {
      case: "a Finder copy of a backup on macOS APFS, which keeps the birth time of the file",
      platform: "darwin",
      before: {
        ino: 431730869n,
        birthtimeNs: 1797463596784585405n,
        ctimeNs: 1797463599327765144n,
      },
      after: {
        ino: 431730887n,
        birthtimeNs: 1797463596784585405n,
        ctimeNs: 1797463599435323660n,
      },
      same: false,
    },
    {
      case: "a delete then a copy on a FAT32 drive under macOS, where the birth time equals the change time",
      platform: "darwin",
      before: {
        ino: 22n,
        birthtimeNs: 1797463208000000000n,
        ctimeNs: 1797463208000000000n,
      },
      after: {
        ino: 22n,
        birthtimeNs: 1797463210000000000n,
        ctimeNs: 1797463210000000000n,
      },
      same: false,
    },
    {
      case: "the same file on an exFAT drive under macOS after a write and a remount",
      platform: "darwin",
      before: {
        ino: 2984n,
        birthtimeNs: 1797463244180000000n,
        ctimeNs: 1797463244180000000n,
      },
      after: {
        ino: 2984n,
        birthtimeNs: 1797463244180000000n,
        ctimeNs: 1797463245170000000n,
      },
      same: true,
    },
    {
      case: "a delete then a copy on Windows NTFS within 15 s, where Windows gives the new file the creation time of the deleted one",
      platform: "win32",
      before: {
        ino: 1407374883553285n,
        birthtimeNs: 1797463596784585400n,
        ctimeNs: 1797463599327765100n,
      },
      after: {
        ino: 1688849860263942n,
        birthtimeNs: 1797463596784585400n,
        ctimeNs: 1797463599435323600n,
      },
      same: false,
    },
  ] as const)("$case ($platform)", ({ platform, before, after, same }) => {
    expect(
      sourceFile(before, "XmplKey8", platform) ===
        sourceFile(after, "XmplKey8", platform),
    ).toBe(same);
  });

  it("names a Zotero database that was not copied from this one as another file where Linux gives no birth time", () => {
    const stat = { ino: 172n, birthtimeNs: 0n, ctimeNs: 978307200000000000n };
    expect(sourceFile(stat, "XmplKey8", "linux")).not.toBe(
      sourceFile(stat, "OtherKy9", "linux"),
    );
  });

  it.effect(
    "gives another name to the file that a delete then a copy puts at the path, on the system of this run",
    () =>
      Effect.gen(function* () {
        const path = join(
          mkdtempSync(join(tmpdir(), "source-file-")),
          "zotero.sqlite",
        );
        const nameOf = Effect.map(snapshotSource(path), ({ main }) =>
          main.exists ? sourceFile(main, "XmplKey8") : null,
        );
        writeFileSync(`${path}.bak`, "a backup");
        writeFileSync(path, "a database");
        const zoteroWrites = Effect.sync(() => {
          appendFileSync(path, " that Zotero wrote");
          const { birthtimeNs, ctimeNs } = statSync(path, { bigint: true });
          return ctimeNs !== birthtimeNs;
        });
        yield* Effect.sleep("1 millis").pipe(
          Effect.andThen(zoteroWrites),
          Effect.repeat({ times: 1000, until: (written) => written }),
          TestClock.withLive,
        );
        const before = yield* nameOf;
        rmSync(path);
        copyFileSync(`${path}.bak`, path);
        const after = yield* nameOf;
        expect(after).not.toBe(before);
      }).pipe(Effect.provide(NodeFileSystem.layer)),
  );
});
