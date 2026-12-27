import type { OpenTarget } from "#obsidian/attachment-open/open-target.ts";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";

import {
  DATA_DIR,
  FILES,
  openerFixture,
  VAULT,
} from "#__fixtures__/attachment-open.ts";
import { defaults } from "#__fixtures__/settings.ts";
import { passageUri } from "#obsidian/attachment-open/open-target.ts";

const ANNOTATION: OpenTarget = {
  kind: "annotation",
  attachmentKey: "RGRPDF24",
  annotationKey: "FDRFQ7C2",
  pageIndex: 1,
  pageLabel: "2",
};

const PAGE = {
  kind: "page",
  attachmentKey: "RGRPDF24",
  anchor: {
    exact: "simple rules",
    prefix: "Ten ",
    suffix: " for figures",
    hint: { kind: "pdf", pageIndex: 1 },
  },
} satisfies OpenTarget;

describe("open", () => {
  it.effect(
    "opens an Obsidian-Openable Attachment in the ZotLit PDF Reader, in the pane asked for",
    () =>
      Effect.gen(function* () {
        const { opener, opened, handed } = yield* openerFixture();

        const openResult = yield* opener.open(
          { kind: "attachment", attachmentKey: "PDFSTR22" },
          "tab",
        );
        expect(openResult).toEqual({ kind: "reader" });

        expect(opened).toEqual([
          {
            attachment: {
              indexedKey: "PDFSTR22",
              label: "sakimas song.pdf",
              openPath: `file:${FILES.stored.replaceAll(sep, "/")}`,
              absolutePath: FILES.stored,
            },
            pane: "tab",
          },
        ]);
        expect(handed).toEqual([]);
      }),
  );

  it.effect.each<[what: string, target: OpenTarget, subpath: string]>([
    [
      "an Annotation at its page, with its Annotation Anchor",
      ANNOTATION,
      "#page=2&zt-annotation=FDRFQ7C2",
    ],
    [
      "a page with the passage to mark",
      PAGE,
      "#page=2&exact=simple+rules&prefix=Ten+&suffix=+for+figures",
    ],
  ])("opens %s", ([, target, subpath]) =>
    Effect.gen(function* () {
      const { opener, opened } = yield* openerFixture();

      yield* opener.open(target, false);

      expect(opened).toEqual([
        {
          attachment: {
            indexedKey: "RGRPDF24",
            label: "rougier-2014.pdf",
            openPath: "attachments/rougier-2014.pdf",
            absolutePath: FILES.rougier,
            subpath,
          },
          pane: false,
        },
      ]);
    }),
  );

  it.effect(
    "tells the reader the MD5 of the file when the link of a page has one",
    () =>
      Effect.gen(function* () {
        const { opener, opened } = yield* openerFixture({
          md5ByPath: { [FILES.rougier]: "b".repeat(32) },
        });
        const { anchor } = PAGE;

        yield* opener.open(PAGE, false);
        yield* opener.open(
          {
            ...PAGE,
            anchor: {
              ...anchor,
              hint: { ...anchor.hint, md5: "a".repeat(32) },
            },
          },
          false,
        );

        expect(opened.map(({ attachment }) => attachment.md5)).toEqual([
          undefined,
          "b".repeat(32),
        ]);
      }),
  );

  it.effect(
    "opens the Attachment it was asked for where another keeps the same file",
    () =>
      Effect.gen(function* () {
        const { opener, opened, service } = yield* openerFixture();
        const resolveResult = yield* service.resolve(FILES.rougier);
        expect(resolveResult).toMatchObject({
          attachmentKey: "RGRPDF24",
        });

        yield* opener.open(
          { kind: "attachment", attachmentKey: "RGRCPYB8" },
          false,
        );

        expect(opened.map(({ attachment }) => attachment.indexedKey)).toEqual([
          "RGRCPYB8",
        ]);
      }),
  );

  it.effect("hands an Attachment Obsidian cannot host to Zotero", () =>
    Effect.gen(function* () {
      const { opener, opened, handed } = yield* openerFixture();

      const openResult = yield* opener.open(
        { kind: "attachment", attachmentKey: "EPUBSTR2" },
        "tab",
      );
      expect(openResult).toEqual({
        kind: "zotero",
        url: "zotero://open/library/items/EPUBSTR2",
      });

      expect(handed).toEqual(["zotero://open/library/items/EPUBSTR2"]);
      expect(opened).toEqual([]);
    }),
  );

  it.effect(
    "hands an Attachment that keeps no file Zotero knows of to Zotero",
    () =>
      Effect.gen(function* () {
        const { opener, opened, handed } = yield* openerFixture();

        yield* opener.open(
          { kind: "attachment", attachmentKey: "LINKURL2" },
          false,
        );

        expect(handed).toEqual(["zotero://open/library/items/LINKURL2"]);
        expect(opened).toEqual([]);
      }),
  );

  it.effect(
    "hands the target to Zotero when the reader finds no file at the open",
    () =>
      Effect.gen(function* () {
        const { opener, opened, handed } = yield* openerFixture({
          notFoundByReader: [FILES.rougier],
        });

        const openResult = yield* opener.open(ANNOTATION, "tab");
        expect(openResult).toEqual({
          kind: "zotero",
          url: "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=2",
        });

        expect(handed).toEqual([
          "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=2",
        ]);
        expect(opened).toEqual([]);
      }),
  );

  it.effect.each<[what: string, target: OpenTarget, inReader: boolean]>([
    ["a page", PAGE, true],
    ["an Annotation that Zotero opens", ANNOTATION, false],
  ])(
    "opens nothing and says so for %s of a file that is gone",
    ([, target, inReader]) =>
      Effect.gen(function* () {
        const { opener, opened, handed, notices } = yield* openerFixture({
          notOnDisk: [FILES.rougier],
          settings: { ...defaults, "reader.open-annotation-links": inReader },
        });

        const openResult = yield* opener.open(target, false);
        expect(openResult).toEqual({ kind: "file-missing" });

        expect(opened).toEqual([]);
        expect(handed).toEqual([]);
        expect(notices).toHaveLength(1);
      }),
  );

  it.effect("names a group-library target to Zotero by its group", () =>
    Effect.gen(function* () {
      const { opener, handed } = yield* openerFixture();

      yield* opener.open(
        {
          kind: "annotation",
          attachmentKey: "GRPMISS9g4200309",
          annotationKey: "FDRFQ7C2g4200309",
          pageIndex: null,
          pageLabel: null,
        },
        false,
      );

      expect(handed).toEqual([
        "zotero://open/groups/4200309/items/GRPMISS9?annotation=FDRFQ7C2",
      ]);
    }),
  );

  it.effect("waits for the first index before it decides", () =>
    Effect.gen(function* () {
      const { opener, opened, handed, service } = yield* openerFixture({
        prime: false,
      });
      const lookupResult = yield* service.lookup("RGRPDF24");
      expect(lookupResult).toEqual({ kind: "pending" });

      const openResult = yield* opener.open(
        { kind: "attachment", attachmentKey: "RGRPDF24" },
        false,
      );
      expect(openResult).toEqual({ kind: "reader" });
      expect(opened).toHaveLength(1);
      expect(handed).toEqual([]);
    }),
  );

  it.effect("opens in Zotero once the first index outlasts the wait", () =>
    Effect.gen(function* () {
      const { opener, opened, handed, failReads } = yield* openerFixture({
        prime: false,
      });
      failReads(true);

      const outcome = yield* opener
        .open(ANNOTATION, false)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* TestClock.adjust(4_999);
      expect(handed).toEqual([]);
      yield* TestClock.adjust(1);

      const outcomeResult = yield* Fiber.join(outcome);
      expect(outcomeResult).toEqual({
        kind: "zotero",
        url: "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=2",
      });
      expect(opened).toEqual([]);
      expect(handed).toHaveLength(1);
    }),
  );

  it.effect("opens nothing and reports nothing once interrupted", () =>
    Effect.gen(function* () {
      const { opener, opened, handed, notices, failReads } =
        yield* openerFixture({ prime: false });
      failReads(true);

      const outcome = yield* opener
        .open(ANNOTATION, false)
        .pipe(Effect.forkScoped({ startImmediately: true }));
      yield* TestClock.adjust(1_000);
      yield* Fiber.interrupt(outcome);
      yield* TestClock.adjust(10_000);

      expect(opened).toEqual([]);
      expect(handed).toEqual([]);
      expect(notices).toEqual([]);
    }),
  );

  it.effect("reports a reader that fails through the Notifier", () =>
    Effect.gen(function* () {
      const { opener, opened, handed, notices } = yield* openerFixture({
        broken: [FILES.rougier],
      });

      const openResult = yield* opener.open(ANNOTATION, false);
      expect(openResult).toEqual({
        kind: "failed",
      });

      expect(notices).toHaveLength(1);
      expect(opened).toEqual([]);
      expect(handed).toEqual([]);
    }),
  );

  it.effect("opens nothing for a key that is no Indexed Key", () =>
    Effect.gen(function* () {
      const { opener, opened, handed } = yield* openerFixture();

      const openResult = yield* opener.open(
        { kind: "attachment", attachmentKey: "not a key" },
        false,
      );
      expect(openResult).toEqual({ kind: "unknown" });

      expect(opened).toEqual([]);
      expect(handed).toEqual([]);
    }),
  );

  it.effect.each([
    "reader.open-annotation-links",
    "reader.open-file-links",
  ] as const)("hands an Annotation to Zotero while %s is off", (key) =>
    Effect.gen(function* () {
      const { opener, opened, handed } = yield* openerFixture({
        settings: { ...defaults, [key]: false },
      });

      const openResult = yield* opener.open(ANNOTATION, false);
      expect(openResult).toEqual({
        kind: "zotero",
        url: "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=2",
      });

      expect(opened).toEqual([]);
      expect(handed).toEqual([
        "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=2",
      ]);
    }),
  );

  it.effect(
    "opens an Attachment in the ZotLit PDF Reader while the Reader settings are off",
    () =>
      Effect.gen(function* () {
        const { opener, opened, handed } = yield* openerFixture({
          settings: {
            ...defaults,
            "reader.open-file-links": false,
            "reader.open-annotation-links": false,
          },
        });

        const openResult = yield* opener.open(
          { kind: "attachment", attachmentKey: "PDFSTR22" },
          false,
        );
        expect(openResult).toEqual({ kind: "reader" });

        expect(opened).toHaveLength(1);
        expect(handed).toEqual([]);
      }),
  );
});

const STORED_LINK = pathToFileURL(FILES.stored).href;
const DURABLE =
  "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=2";

const followed = Effect.fnUntraced(function* (
  opener: Effect.Success<ReturnType<typeof openerFixture>>["opener"],
  url: string,
  pane: Parameters<typeof opener.follow>[1],
) {
  const open = yield* opener.follow(url, pane);
  assert(open !== null, `the opener left ${url} to the caller`);
  return yield* open;
});

describe("follow", () => {
  it.effect.each<[string, string]>([
    ["a web link", "https://example.com/paper.pdf"],
    ["a string that is no URL", "not a url"],
    [
      "a file Zotero does not know",
      pathToFileURL(join(VAULT, "attachments", "other.pdf")).href,
    ],
    [
      "a file Obsidian cannot host",
      pathToFileURL(join(DATA_DIR, "storage", "EPUBSTR2", "sakimas-song.epub"))
        .href,
    ],
    ["a link that names no Annotation", "zotero://open/library/items/RGRPDF24"],
    [
      "a link that names only a page",
      "zotero://open-pdf/library/items/RGRPDF24?page=2",
    ],
  ])("leaves %s to the caller", ([, url]) =>
    Effect.gen(function* () {
      const { opener, opened, handed } = yield* openerFixture();

      const followResult = yield* opener.follow(url, false);
      expect(followResult).toBeNull();

      expect(opened).toEqual([]);
      expect(handed).toEqual([]);
    }),
  );

  it.effect("leaves every link to the caller while the index is building", () =>
    Effect.gen(function* () {
      const { opener } = yield* openerFixture({ prime: false });

      const followResult = yield* opener.follow(STORED_LINK, false);
      expect(followResult).toBeNull();
      const durableFollow = yield* opener.follow(DURABLE, false);
      expect(durableFollow).toBeNull();
    }),
  );

  it.effect("decides at once, and opens only when its open runs", () =>
    Effect.gen(function* () {
      const { opener, opened, bridge } = yield* openerFixture();

      const open = bridge.runSync(opener.follow(DURABLE, false));

      expect(open).not.toBeNull();
      expect(opened).toEqual([]);
    }),
  );

  it.effect(
    "opens the link of a passage as a click on its search hit does",
    () =>
      Effect.gen(function* () {
        const { opener, opened } = yield* openerFixture();
        const anchor = { ...PAGE.anchor, exact: "(simple) 规则 & rules" };

        yield* opener.open({ ...PAGE, anchor }, "tab");
        const url = passageUri(PAGE.attachmentKey, anchor)!;
        const outcome = yield* followed(opener, url, "tab");

        expect(outcome).toEqual({ kind: "reader" });
        expect(url).toContain("/RGRPDF24?page=2&");
        expect(opened[1]).toEqual(opened[0]);
      }),
  );

  it.effect(
    "opens an Attachment File Link in the ZotLit PDF Reader at the page it names",
    () =>
      Effect.gen(function* () {
        const { opener, opened } = yield* openerFixture();

        const followedResult = yield* followed(
          opener,
          `${STORED_LINK}#page=7`,
          "split",
        );
        expect(followedResult).toEqual({ kind: "reader" });

        expect(opened).toEqual([
          {
            attachment: {
              indexedKey: "PDFSTR22",
              label: "sakimas song.pdf",
              openPath: `file:${FILES.stored.replaceAll(sep, "/")}`,
              absolutePath: FILES.stored,
              subpath: "#page=7",
            },
            pane: "split",
          },
        ]);
      }),
  );

  it.effect(
    "opens an in-vault Attachment File Link by its vault-relative path",
    () =>
      Effect.gen(function* () {
        const { opener, opened } = yield* openerFixture();

        yield* followed(opener, pathToFileURL(FILES.rougier).href, false);

        expect(opened[0]?.attachment).toMatchObject({
          indexedKey: "RGRPDF24",
          openPath: "attachments/rougier-2014.pdf",
        });
      }),
  );

  it.effect(
    "reports a missing file behind an Attachment File Link, and hands nothing to Zotero",
    () =>
      Effect.gen(function* () {
        const { opener, handed, notices } = yield* openerFixture({
          notOnDisk: [FILES.stored],
        });

        const followedResult = yield* followed(opener, STORED_LINK, false);
        expect(followedResult).toEqual({
          kind: "file-missing",
        });

        expect(handed).toEqual([]);
        expect(notices).toHaveLength(1);
      }),
  );

  it.effect.each<[file: string, notOnDisk: string[], handed: string[]]>([
    ["is there", [], [DURABLE]],
    ["is gone", [FILES.rougier], []],
  ])(
    "with annotation links set to open in Zotero, hands a Durable Annotation Link to it only when the file is there: the file %s",
    ([, notOnDisk, toZotero]) =>
      Effect.gen(function* () {
        const { opener, opened, handed, notices } = yield* openerFixture({
          notOnDisk,
          settings: { ...defaults, "reader.open-annotation-links": false },
        });

        yield* followed(opener, DURABLE, false);

        expect(handed).toEqual(toZotero);
        expect(notices).toHaveLength(notOnDisk.length);
        expect(opened).toEqual([]);
      }),
  );

  it.effect("opens a Durable Annotation Link at the Annotation it names", () =>
    Effect.gen(function* () {
      const { opener, opened } = yield* openerFixture();

      const followedResult = yield* followed(opener, DURABLE, "tab");
      expect(followedResult).toEqual({
        kind: "reader",
      });

      expect(opened).toEqual([
        {
          attachment: {
            indexedKey: "RGRPDF24",
            label: "rougier-2014.pdf",
            openPath: "attachments/rougier-2014.pdf",
            absolutePath: FILES.rougier,
            subpath: "#page=2&zt-annotation=FDRFQ7C2",
          },
          pane: "tab",
        },
      ]);
    }),
  );

  it.effect("leaves out a page label that is no page number", () =>
    Effect.gen(function* () {
      const { opener, opened } = yield* openerFixture();

      yield* followed(
        opener,
        "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=iv",
        false,
      );

      expect(opened[0]?.attachment.subpath).toBe("#zt-annotation=FDRFQ7C2");
    }),
  );
});
