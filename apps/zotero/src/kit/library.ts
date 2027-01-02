import { Context, Layer } from "effect";

import { parseIndexedKey } from "@zotlit/zotero-types/keys";

type ZoteroLibrary = Exclude<ReturnType<typeof Zotero.Libraries.get>, false>;

/** Plain functions: Zotero reads a menu entry or a column cell in one synchronous call. */
export class Library extends Context.Service<
  Library,
  {
    readonly item: (id: number) => Zotero.Item | undefined;
    readonly items: (ids: number[]) => Zotero.Item[];
    readonly itemID: (libraryID: number, key: string) => number | undefined;
    readonly library: (libraryID: number) => ZoteroLibrary | undefined;
    readonly groupID: (libraryID: number) => number;
  }
>()("zotlit/zotero/Library") {}

const found = <A>(value: A | false): A | undefined =>
  value === false ? undefined : value;

export const layerLibrary = Layer.succeed(Library, {
  item: (id) => found(Zotero.Items.get(id)),
  items: (ids) => Zotero.Items.get(ids),
  itemID: (libraryID, key) =>
    found(Zotero.Items.getIDFromLibraryAndKey(libraryID, key)),
  library: (libraryID) => found(Zotero.Libraries.get(libraryID)),
  groupID: (libraryID) =>
    libraryID === Zotero.Libraries.userLibraryID
      ? 0
      : Zotero.Groups.getGroupIDFromLibraryID(libraryID),
});

export async function findItem(
  indexedKey: string,
): Promise<Zotero.Item | undefined> {
  const parsed = parseIndexedKey(indexedKey);
  if (!parsed) return undefined;
  const libraryID =
    parsed.groupID === null
      ? Zotero.Libraries.userLibraryID
      : Zotero.Groups.getLibraryIDFromGroupID(parsed.groupID);
  if (libraryID === false) return undefined;
  return found(
    await Zotero.Items.getByLibraryAndKeyAsync(libraryID, parsed.key),
  );
}
