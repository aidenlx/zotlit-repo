import type { Library } from "#kit/library.ts";

import { formatIndexedKey } from "@zotlit/zotero-types/keys";
import type { ParsedIndexedKey } from "@zotlit/zotero-types/keys";

import { getLogger } from "#kit/log.ts";

const logger = getLogger(["zotlit", "zotero", "indexed-key"]);

type KeyedObject = Pick<Zotero.Item, "key" | "libraryID">;

export function identityForObject(
  { library: libraryOf }: Pick<Library["Service"], "library">,
  object: KeyedObject,
): ParsedIndexedKey | null {
  const library = libraryOf(object.libraryID);
  if (library === undefined) {
    logger.error("library not found for object", {
      key: object.key,
      libraryID: object.libraryID,
    });
    return null;
  }
  switch (library.libraryType) {
    case "group":
      return { key: object.key, groupID: library.libraryTypeID };
    case "user":
      return { key: object.key, groupID: null };
    default:
      logger.error("library type carries no Indexed Key", {
        key: object.key,
        libraryType: library.libraryType,
      });
      return null;
  }
}

export function formatObjectKeys(identities: ParsedIndexedKey[]): string {
  return identities
    .map(({ key, groupID }) => formatIndexedKey(key, groupID))
    .join("\n");
}
