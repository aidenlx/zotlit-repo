import type { OpenTarget } from "#obsidian/attachment-open/open-target.ts";
import { assert, describe, expect, it } from "@effect/vitest";
import { Effect, Fiber } from "effect";
import { TestClock } from "effect/testing";
import { join, sep } from "node:path";
import { pathToFileURL } from "node:url";

import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  DATA_DIR,
  FILES,
  openerFixture,
  VAULT,
} from "#__fixtures__/attachment-open.ts";
import { defaults } from "#__fixtures__/settings.ts";

const ANNOTATION: OpenTarget = {
  kind: "annotation",
  attachmentKey: "RGRPDF24",
  annotationKey: "FDRFQ7C2",
  pageIndex: 1,
  pageLabel: "2",
};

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

  it.effect("opens an Annotation at its page, with its Annotation Anchor", () =>
    Effect.gen(function* () {
      const { opener, opened } = yield* openerFixture();

      yield* opener.open(ANNOTATION, false);

      expect(opened).toEqual([
        {
          attachment: {
            indexedKey: "RGRPDF24",
            label: "rougier-2014.pdf",
            openPath: "attachments/rougier-2014.pdf",
            absolutePath: FILES.rougier,
            subpath: "#page=2&zt-annotation=FDRFQ7C2",
          },
          pane: false,
        },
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
    "hands an Annotation Obsidian cannot host to Zotero, at the Annotation",
    () =>
      Effect.gen(function* () {
        const { opener, handed } = yield* openerFixture();

        yield* opener.open(
          { ...ANNOTATION, attachmentKey: "EPUBSTR2", pageLabel: "iv" },
          false,
        );

        expect(handed).toEqual([
          "zotero://open/library/items/EPUBSTR2?annotation=FDRFQ7C2&page=iv",
        ]);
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
          missing: [FILES.rougier],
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

      expect(notices.map(({ messages }) => messages)).toEqual([
        [m.notice_attachment_open_failed()],
      ]);
      expect(opened).toEqual([]);
      expect(handed).toEqual([]);
    }),
  );

  it.effect("reports a system handler that fails through the Notifier", () =>
    Effect.gen(function* () {
      const { opener, notices } = yield* openerFixture({
        native: () => {
          throw new Error("no handler for zotero://");
        },
      });

      const openResult = yield* opener.open(
        { kind: "attachment", attachmentKey: "EPUBSTR2" },
        false,
      );
      expect(openResult).toEqual({ kind: "failed" });

      expect(notices.map(({ messages }) => messages)).toEqual([
        [m.notice_attachment_open_failed()],
      ]);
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
      "a link to an Attachment Zotero holds no file for",
      "zotero://open/library/items/LINKURL2?annotation=FDRFQ7C2",
    ],
    [
      "a link to an Attachment Obsidian cannot host",
      "zotero://open/library/items/EPUBSTR2?annotation=FDRFQ7C2",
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
          missing: [FILES.stored],
        });

        const followedResult = yield* followed(opener, STORED_LINK, false);
        expect(followedResult).toEqual({
          kind: "file-missing",
        });

        expect(handed).toEqual([]);
        expect(notices.map(({ messages }) => messages)).toEqual([
          [m.notice_pdf_file_missing()],
        ]);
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

  it.effect(
    "leaves a Durable Annotation Link to Zotero when the Reader setting is off",
    () =>
      Effect.gen(function* () {
        const { opener, opened, handed } = yield* openerFixture({
          settings: {
            ...defaults,
            "reader.open-annotation-links": false,
          },
        });

        const followResult = yield* opener.follow(DURABLE, false);
        expect(followResult).toBeNull();
        expect(opened).toEqual([]);
        expect(handed).toEqual([]);
      }),
  );

  it.effect(
    "opens the Attachment a Durable Annotation Link names where another keeps the same file",
    () =>
      Effect.gen(function* () {
        const { opener, opened } = yield* openerFixture();

        yield* followed(
          opener,
          "zotero://open/library/items/RGRCPYB8?annotation=FDRFQ7C2",
          false,
        );

        expect(opened.map(({ attachment }) => attachment.indexedKey)).toEqual([
          "RGRCPYB8",
        ]);
      }),
  );

  it.effect("names a group-library Annotation by its Indexed Key", () =>
    Effect.gen(function* () {
      const { opener, opened } = yield* openerFixture();

      yield* followed(
        opener,
        "zotero://open/groups/4200309/items/RGRGRUP9?annotation=FDRFQ7C2&page=2",
        false,
      );

      expect(opened[0]?.attachment).toMatchObject({
        indexedKey: "RGRGRUP9g4200309",
        absolutePath: FILES.grouped,
        subpath: "#page=2&zt-annotation=FDRFQ7C2g4200309",
      });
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

  it.effect(
    "hands a Durable Annotation Link to Zotero as written when the reader finds no file",
    () =>
      Effect.gen(function* () {
        const { opener, handed } = yield* openerFixture({
          missing: [FILES.rougier],
        });
        const link =
          "zotero://open/library/items/RGRPDF24?annotation=FDRFQ7C2&page=iv";

        const followedResult = yield* followed(opener, link, false);
        expect(followedResult).toEqual({
          kind: "zotero",
          url: link,
        });

        expect(handed).toEqual([link]);
      }),
  );

  it.effect(
    "reports a reader that fails a followed link through the Notifier",
    () =>
      Effect.gen(function* () {
        const { opener, notices } = yield* openerFixture({
          broken: [FILES.stored],
        });

        const followedResult = yield* followed(opener, STORED_LINK, false);
        expect(followedResult).toEqual({
          kind: "failed",
        });

        expect(notices.map(({ messages }) => messages)).toEqual([
          [m.notice_attachment_open_failed()],
        ]);
      }),
  );
});
