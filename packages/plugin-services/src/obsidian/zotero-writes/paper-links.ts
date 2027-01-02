import type {
  ItemWrite,
  ItemWritten,
  WriteFailure,
} from "#core/zotero-writes/answers.ts";
import type {
  PaperLink,
  PaperLinkResult,
  PaperUndoResult,
} from "#core/zotero-writes/paper-link.ts";
import { Context, Effect, Layer, Result, Schema } from "effect";
import { HttpClient } from "effect/http";

import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { formatIndexedKey, parseIndexedKey } from "@zotlit/zotero-types/keys";

import type { ZoteroConnection } from "./connection.ts";

import { newItemKey } from "#core/zotero-writes/item-key.ts";
import {
  PaperLinkReason,
  putUnder,
  toTrash,
  undoRequests,
  zoteroItem,
} from "#core/zotero-writes/paper-link.ts";

export class PaperLinks extends Context.Service<
  PaperLinks,
  {
    /** Puts the file under a paper of the same library. */
    readonly attach: (
      attachmentKey: string,
      paperKey: string,
    ) => Effect.Effect<PaperLinkResult>;
    readonly attachToNew: (
      attachmentKey: string,
      title: string,
    ) => Effect.Effect<PaperLinkResult>;
    /**
     * Takes the file out again. A paper that `attachToNew` made goes to the
     * trash of Zotero, and only while it is as ZotLit made it.
     */
    readonly undo: (link: PaperLink) => Effect.Effect<PaperUndoResult>;
  }
>()("zotlit/zotero-writes/PaperLinks") {}

class Refused extends Schema.TaggedError<
  Refused,
  { readonly brand: unique symbol }
>()("PaperLinkRefused", { reason: PaperLinkReason }) {}

const refused = (reason: PaperLinkReason) => Refused.make({ reason });

const failed = ({ reason }: Refused) =>
  Effect.as(
    Effect.logDebug("The file did not get or leave its paper").pipe(
      Effect.annotateLogs({ reason }),
    ),
    { _tag: "Failed", reason } as const,
  );

const logged = withLogCategory("zotero-writes");

const groupOf = (indexedKey: string) =>
  parseIndexedKey(indexedKey)?.groupID ?? null;

const makePaperLinks = Effect.fnUntraced(function* (
  connect: Effect.Effect<ZoteroConnection | null, never, HttpClient.HttpClient>,
) {
  const http = yield* HttpClient.HttpClient;
  const connected = Effect.gen(function* () {
    const zotero = yield* connect;
    return zotero ? itemsOf(zotero) : yield* refused("unavailable");
  }).pipe(Effect.provideService(HttpClient.HttpClient, http));

  const looseFile = Effect.fnUntraced(function* (attachmentKey: string) {
    const zotero = yield* connected;
    const file = yield* zotero.read(attachmentKey);
    if (!file) return yield* refused("changed");
    if (file.parentItem !== null) return yield* refused("has-parent");
    return { zotero, file };
  });

  return PaperLinks.of({
    attach: Effect.fn("PaperLinks.attach")(
      function* (attachmentKey, paperKey) {
        const { zotero, file } = yield* looseFile(attachmentKey);
        const paper =
          groupOf(attachmentKey) === groupOf(paperKey)
            ? yield* zotero.read(paperKey)
            : null;
        if (!paper || paper.trashed) return yield* refused("paper-missing");

        const [moved] = yield* zotero.write(attachmentKey, [
          putUnder(file, paper.key),
        ]);
        const { version } = yield* zotero.taken(attachmentKey, moved!);
        // The desktop Zotero puts the paper into the collections of the file, and zotero.org does not.
        const paperNow = yield* zotero
          .read(paperKey)
          .pipe(Effect.orElseSucceed(() => null));
        const gained = file.collections.filter(
          (key) =>
            paperNow?.collections.includes(key) &&
            !paper.collections.includes(key),
        );
        return {
          _tag: "Done",
          paperKey,
          title: paper.title,
          attachmentVersion: version,
          link: {
            target: zotero.target,
            attachmentKey,
            paperKey,
            fileCollections: file.collections,
            paper: { _tag: "Existing", gained },
          },
        } as const;
      },
      Effect.catch((error) => failed(error)),
      logged,
    ),

    attachToNew: Effect.fn("PaperLinks.attachToNew")(
      function* (attachmentKey, title) {
        const { zotero, file } = yield* looseFile(attachmentKey);
        const key = newItemKey();
        const { collections } = file;
        const [made, moved] = yield* zotero.write(attachmentKey, [
          { key, version: 0, itemType: "document", title, collections },
          putUnder(file, key),
        ]);
        const paper = yield* zotero.taken(attachmentKey, made!);
        if (moved!.kind !== "item")
          yield* zotero.write(attachmentKey, [toTrash(paper)]);
        const { version } = yield* zotero.taken(attachmentKey, moved!);
        const paperKey = formatIndexedKey(key, groupOf(attachmentKey));
        return {
          _tag: "Done",
          paperKey,
          title: paper.title,
          attachmentVersion: version,
          link: {
            target: zotero.target,
            attachmentKey,
            paperKey,
            fileCollections: collections,
            paper: { _tag: "New", version: paper.version },
          },
        } as const;
      },
      Effect.catch((error) => failed(error)),
      logged,
    ),

    undo: Effect.fn("PaperLinks.undo")(
      function* (link) {
        const { attachmentKey } = link;
        const zotero = yield* connected;
        if (zotero.target !== link.target) return yield* refused("unavailable");
        const file = yield* zotero.read(attachmentKey);
        const paper = yield* zotero.read(link.paperKey);
        if (!file) return yield* refused("changed");
        const steps = yield* undoRequests(link, { file, paper }).pipe(
          Result.mapError((reason) => refused(reason)),
          Effect.fromResult,
        );

        let attachmentVersion = file.version;
        for (const writes of steps) {
          for (const answer of yield* zotero.write(attachmentKey, writes)) {
            const { key, version } = yield* zotero.taken(attachmentKey, answer);
            if (key === file.key) attachmentVersion = version;
          }
        }
        return { _tag: "Undone", attachmentVersion } as const;
      },
      Effect.catch((error) => failed(error)),
      logged,
    ),
  });
});

export const layerPaperLinks = (
  connect: Parameters<typeof makePaperLinks>[0],
) => Layer.effect(PaperLinks, makePaperLinks(connect));

function itemsOf({
  target,
  readItem,
  writeItems,
  whyForbidden,
}: ZoteroConnection) {
  const notDone = Effect.fnUntraced(function* (
    indexedKey: string,
    { kind }: WriteFailure | { readonly kind: "unchanged" },
  ): Effect.fn.Return<never, Refused> {
    switch (kind) {
      case "forbidden":
        return yield* Effect.flatMap(whyForbidden(indexedKey), (reason) =>
          refused(reason),
        );
      case "other-version":
      case "missing-reference":
        return yield* refused("changed");
      case "busy":
        return yield* refused("unavailable");
      default:
        return yield* refused("error");
    }
  });

  return {
    target,
    read: Effect.fnUntraced(function* (indexedKey: string) {
      const { answer } = yield* readItem(indexedKey);
      if (answer.kind === "item") return zoteroItem(answer.item);
      if (answer.kind === "no-item") return null;
      return answer.kind === "no-answer"
        ? yield* refused("unavailable")
        : yield* notDone(indexedKey, answer);
    }),
    write: (indexedKey: string, writes: readonly ItemWrite[]) =>
      Effect.map(writeItems(indexedKey, writes), ({ answer }) => answer),
    taken: (indexedKey: string, answer: ItemWritten) =>
      answer.kind === "item"
        ? Effect.succeed(zoteroItem(answer.item))
        : notDone(indexedKey, answer),
  };
}
