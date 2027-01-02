import type { Scope } from "effect";
import { Effect, Layer, Schema } from "effect";
import { HttpClient } from "effect/http";
import { assert, expect } from "vitest";

import { newItemKey } from "@zotlit/plugin-services/core/zotero-writes/item-key.ts";
import type {
  PaperLinkReason,
  PaperLinkResult,
  PaperUndoResult,
  ZoteroItem,
} from "@zotlit/plugin-services/core/zotero-writes/paper-link.ts";
import {
  PaperLink,
  zoteroItem,
} from "@zotlit/plugin-services/core/zotero-writes/paper-link.ts";
import type { ZoteroConnection } from "@zotlit/plugin-services/obsidian/zotero-writes/connection.ts";
import {
  layerPaperLinks,
  PaperLinks,
} from "@zotlit/plugin-services/obsidian/zotero-writes/paper-links.ts";

import type { ContractZotero } from "./contract.ts";
import { NO_HTTP } from "./contract.ts";

const TITLE = "A paper with a title only";

export const openPapers = Effect.fnUntraced(function* ({
  sendTarget: { connection },
  http = NO_HTTP,
  ...zotero
}: ContractZotero) {
  const services = yield* Layer.build(
    layerPaperLinks(connection).pipe(Layer.provideMerge(http)),
  );
  const links = yield* PaperLinks.pipe(Effect.provideContext(services));
  const client = yield* HttpClient.HttpClient.pipe(
    Effect.provideContext(services),
  );
  const read = (key: string): Effect.Effect<ZoteroItem> =>
    Effect.gen(function* () {
      const connected = yield* connection;
      const { answer } = yield* connected!.readItem(key);
      assert(answer.kind === "item", `Zotero has no ${key}`);
      return zoteroItem(answer.item);
    }).pipe(Effect.provideService(HttpClient.HttpClient, client));
  const inbox = yield* zotero.makeCollection;
  const file = yield* zotero.makeItem({
    itemType: "attachment",
    linkMode: "imported_file",
    contentType: "application/pdf",
    title: "scan",
    filename: "scan.pdf",
    collections: [inbox],
  });
  return {
    links,
    read,
    inbox,
    file,
    shows: (key: string, item: Partial<ZoteroItem>) =>
      Effect.map(read(key), (now) => expect(now).toMatchObject(item)),
    attached: (paperKey: string) =>
      Effect.map(links.attach(file, paperKey), (result) => done(result)),
    attachedToNew: Effect.map(links.attachToNew(file, TITLE), (result) =>
      done(result),
    ),
  };
});

const done = (result: PaperLinkResult) => {
  assert(result._tag === "Done", `The result is ${JSON.stringify(result)}`);
  return result;
};

export const gives = <Result extends PaperLinkResult | PaperUndoResult>(
  result: Effect.Effect<Result>,
  reason: PaperLinkReason,
) =>
  Effect.map(result, (now) => expect(now).toEqual({ _tag: "Failed", reason }));

const throughDisk = (link: PaperLink) => {
  const codec = Schema.fromJsonString(PaperLink);
  return Schema.decodeSync(codec)(Schema.encodeSync(codec)(link));
};

type Case = (
  zotero: ContractZotero,
) => Effect.Effect<void, never, Scope.Scope>;

export const PAPER_CONTRACT: Readonly<Record<string, Case>> = {
  "puts a file under a paper, and takes it back": Effect.fnUntraced(
    function* (zotero) {
      const { links, read, shows, attached, inbox, file } =
        yield* openPapers(zotero);
      const other = yield* zotero.makeCollection;
      const paper = yield* zotero.makeItem({
        itemType: "journalArticle",
        title: "A known paper",
        collections: [other],
      });

      const { link, ...told } = yield* attached(paper);
      const under = yield* read(file);
      expect(under).toMatchObject({ parentItem: paper, collections: [] });
      expect(told).toEqual({
        _tag: "Done",
        paperKey: paper,
        title: "A known paper",
        attachmentVersion: under.version,
      });

      const undone = yield* links.undo(throughDisk(link));
      const loose = yield* read(file);
      expect(loose).toMatchObject({
        parentItem: null,
        collections: [inbox],
        title: "scan",
      });
      expect(undone).toEqual({
        _tag: "Undone",
        attachmentVersion: loose.version,
      });
      yield* shows(paper, {
        trashed: false,
        childCount: 0,
        collections: [other],
      });
    },
  ),

  "keeps a paper in the collections that the user chose for it":
    Effect.fnUntraced(function* (zotero) {
      const { links, read, shows, attached, inbox } =
        yield* openPapers(zotero);
      const other = yield* zotero.makeCollection;
      const paper = yield* zotero.makeItem({ itemType: "book", title: "A book" });
      const { link } = yield* attached(paper);
      const { collections: fromZotero } = yield* read(paper);
      for (const collection of [inbox, other])
        yield* zotero.addToCollection(paper, collection);
      const undone = yield* links.undo(link);
      expect(undone).toMatchObject({ _tag: "Undone" });
      const chosen = [inbox, other].filter((key) => !fromZotero.includes(key));
      yield* shows(paper, { collections: chosen });

      const filed = yield* zotero.makeItem({
        itemType: "book",
        title: "A filed book",
        collections: [inbox],
      });
      const { link: toFiled } = yield* attached(filed);
      yield* links.undo(toFiled);
      yield* shows(filed, { collections: [inbox] });
    }),

  "makes a paper with a title for a file, and moves it to the trash":
    Effect.fnUntraced(function* (zotero) {
      const { links, read, shows, attachedToNew, inbox, file } =
        yield* openPapers(zotero);
      const { link, paperKey, title } = yield* attachedToNew;
      expect(title).toBe(TITLE);
      yield* shows(file, { parentItem: paperKey });
      yield* shows(paperKey, {
        title: TITLE,
        collections: [inbox],
        childCount: 1,
        trashed: false,
      });

      const undone = yield* links.undo(throughDisk(link));
      expect(undone).toMatchObject({ _tag: "Undone" });
      const loose = yield* read(file);
      expect(loose).toMatchObject({
        parentItem: null,
        collections: [inbox],
        trashed: false,
      });
      yield* shows(paperKey, { trashed: true });

      const again = yield* links.undo(link);
      expect(again).toEqual(undone);
      yield* shows(file, loose);
    }),

  "takes a file back after the file itself changed": Effect.fnUntraced(
    function* (zotero) {
      const { links, shows, attachedToNew, file } = yield* openPapers(zotero);
      const { link } = yield* attachedToNew;
      yield* zotero.addTag(file, "read");
      const undone = yield* links.undo(link);
      expect(undone).toMatchObject({ _tag: "Undone" });
      yield* shows(file, { parentItem: null });
    },
  ),

  "keeps a new paper that the user tagged": Effect.fnUntraced(
    function* (zotero) {
      const { links, shows, attachedToNew, file } = yield* openPapers(zotero);
      const { link, paperKey } = yield* attachedToNew;
      yield* zotero.addTag(paperKey, "mine");
      yield* gives(links.undo(link), "changed");
      yield* shows(file, { parentItem: paperKey });
      yield* shows(paperKey, { trashed: false });
    },
  ),

  "keeps a new paper that got a note": Effect.fnUntraced(function* (zotero) {
    const { links, shows, attachedToNew, file } = yield* openPapers(zotero);
    const { link, paperKey } = yield* attachedToNew;
    yield* zotero.makeItem({
      itemType: "note",
      note: "<p>Mine</p>",
      parentItem: paperKey,
    });
    yield* gives(links.undo(link), "changed");
    yield* shows(file, { parentItem: paperKey });
    yield* shows(paperKey, { trashed: false, childCount: 2 });
  }),

  "leaves no new paper when the file changed meanwhile": Effect.fnUntraced(
    function* (zotero) {
      const { links, shows, file } = yield* openPapers(zotero);
      const made: string[] = [];
      const connection = Effect.map(
        zotero.sendTarget.connection,
        (now): ZoteroConnection | null =>
          now && {
            ...now,
            writeItems: Effect.fnUntraced(function* (key, writes) {
              if (made.length === 0) yield* zotero.addTag(file, "read");
              made.push(...writes.map((write) => write.key));
              return yield* now.writeItems(key, writes);
            }),
          },
      );
      const { links: late } = yield* openPapers({
        ...zotero,
        sendTarget: { ...zotero.sendTarget, connection },
      });
      yield* gives(late.attachToNew(file, TITLE), "changed");
      yield* shows(made[0]!, { title: TITLE, trashed: true, childCount: 0 });
      yield* shows(file, { parentItem: null });
      const again = yield* links.attachToNew(file, TITLE);
      expect(again).toMatchObject({ _tag: "Done" });
    },
  ),

  "leaves a file where it is when it or the paper does not fit":
    Effect.fnUntraced(function* (zotero) {
      const { links, shows, attached, attachedToNew, file } =
        yield* openPapers(zotero);
      yield* gives(links.attach(file, newItemKey()), "paper-missing");
      const { link, paperKey } = yield* attachedToNew;
      yield* links.undo(link);
      yield* gives(links.attach(file, paperKey), "paper-missing");
      yield* shows(file, { parentItem: null });

      const paper = yield* zotero.makeItem({ itemType: "book", title: "A book" });
      yield* attached(paper);
      yield* gives(links.attach(file, paper), "has-parent");
      yield* gives(links.attachToNew(file, TITLE), "has-parent");
      yield* gives(links.undo(link), "changed");
      yield* shows(file, { parentItem: paper });
    }),
};
