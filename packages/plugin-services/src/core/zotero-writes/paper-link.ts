import { Result, Schema } from "effect";

import { titleOf } from "@zotlit/plugin-kernel/item-summary.ts";
import type { Item, ItemChange } from "@zotlit/zotero-api";
import { INDEXED_KEY_RE } from "@zotlit/zotero-types/keys";

import { itemKeyOf } from "./item-key.ts";

const IndexedKey = Schema.String.check(Schema.isPattern(INDEXED_KEY_RE));
const CollectionKeys = Schema.Array(Schema.String);

export const PaperLink = Schema.Struct({
  target: Schema.Union([Schema.Int, Schema.String]),
  attachmentKey: IndexedKey,
  paperKey: IndexedKey,
  fileCollections: CollectionKeys,
  paper: Schema.Union([
    Schema.TaggedStruct("New", { version: Schema.Int }),
    /**
     * `gained`: the desktop Zotero puts the paper into the collections that the
     * file leaves. These are the ones that the paper was not in.
     */
    Schema.TaggedStruct("Existing", { gained: CollectionKeys }),
  ]),
});
export type PaperLink = typeof PaperLink.Type;

export const PaperLinkReason = Schema.Literals([
  "unauthorized",
  "read-only",
  "changed",
  "paper-missing",
  "has-parent",
  "unavailable",
  "error",
]);
export type PaperLinkReason = typeof PaperLinkReason.Type;

export const PaperLinkFailed = Schema.TaggedStruct("Failed", {
  reason: PaperLinkReason,
});

export const PaperLinkResult = Schema.Union([
  Schema.TaggedStruct("Done", {
    paperKey: IndexedKey,
    title: Schema.String,
    attachmentVersion: Schema.Int,
    link: PaperLink,
  }),
  PaperLinkFailed,
]);
export type PaperLinkResult = typeof PaperLinkResult.Type;

export const PaperUndoResult = Schema.Union([
  Schema.TaggedStruct("Undone", { attachmentVersion: Schema.Int }),
  PaperLinkFailed,
]);
export type PaperUndoResult = typeof PaperUndoResult.Type;

export interface ZoteroItem {
  readonly key: string;
  readonly version: number;
  readonly title: string;
  readonly parentItem: string | null;
  readonly collections: readonly string[];
  readonly trashed: boolean;
  /** `null`: a file, or a paper whose notes the key does not show. */
  readonly childCount: number | null;
}

export function zoteroItem({ version, meta, data }: Item): ZoteroItem {
  const childCount = meta?.numChildren;
  return {
    key: data.key,
    version,
    title: titleOf(data) ?? "",
    parentItem: typeof data.parentItem === "string" ? data.parentItem : null,
    collections: data.collections ?? [],
    trashed: data.deleted === true || data.deleted === 1,
    childCount: typeof childCount === "number" ? childCount : null,
  };
}

export const putUnder = (file: ZoteroItem, paperKey: string): ItemChange => ({
  key: file.key,
  version: file.version,
  parentItem: paperKey,
  collections: [],
});

export const toTrash = ({
  key,
  version,
}: Pick<ZoteroItem, "key" | "version">): ItemChange => ({
  key,
  version,
  deleted: 1,
});

/**
 * The requests that undo a link, in their order: a paper in the trash takes its
 * files with it, so the file leaves first.
 */
export function undoRequests(
  link: PaperLink,
  { file, paper }: { file: ZoteroItem; paper: ZoteroItem | null },
): Result.Result<readonly (readonly ItemChange[])[], PaperLinkReason> {
  const isUnder = file.parentItem === itemKeyOf(link.paperKey);
  if (file.parentItem !== null && !isUnder) return Result.fail("changed");
  const takeOut: readonly ItemChange[][] = isUnder
    ? [
        [
          {
            key: file.key,
            version: file.version,
            parentItem: false,
            collections: link.fileCollections,
          },
        ],
      ]
    : [];
  if (link.paper._tag === "Existing") {
    const { gained } = link.paper;
    if (!paper?.collections.some((key) => gained.includes(key)))
      return Result.succeed(takeOut);
    const { key, version } = paper;
    const collections = paper.collections.filter(
      (collection) => !gained.includes(collection),
    );
    return Result.succeed([...takeOut, [{ key, version, collections }]]);
  }
  const isPaperGone = !paper || paper.trashed;
  if (isPaperGone)
    return isUnder ? Result.fail("changed") : Result.succeed(takeOut);
  if (paper.childCount === null) return Result.fail("unauthorized");
  // A new note of a paper does not change the version of the paper.
  const hasOnlyTheFile = paper.childCount === (isUnder ? 1 : 0);
  return paper.version === link.paper.version && hasOnlyTheFile
    ? Result.succeed([...takeOut, [toTrash(paper)]])
    : Result.fail("changed");
}
