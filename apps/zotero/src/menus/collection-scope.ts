import type { Library } from "#kit/library.ts";
import type { LibraryMenuContext } from "#kit/menus.ts";

import { contextRow } from "#kit/menus.ts";

export interface RowScope {
  groupID: number;
  collectionKey?: string;
}

export function contextScope(
  library: Library["Service"],
  context: LibraryMenuContext,
): RowScope | null {
  const row = contextRow(context);
  if (row?.isCollection()) {
    return {
      groupID: library.groupID(row.ref.libraryID),
      collectionKey: row.ref.key as string,
    };
  }
  if (row?.isGroup()) return { groupID: library.groupID(row.ref.libraryID) };
  return row?.isLibrary() ? { groupID: 0 } : null;
}
