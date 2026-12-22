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
      case: "the same file on macOS APFS after Zotero writes it",
      platform: "darwin",
      before: {
        ino: 431730869n,
        birthtimeNs: 1797463596784585405n,
        ctimeNs: 1797463599327765144n,
      },
      after: {
        ino: 431730869n,
        birthtimeNs: 1797463596784585405n,
        ctimeNs: 1797463612204518733n,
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
