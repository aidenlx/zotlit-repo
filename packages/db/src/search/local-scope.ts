import { sql } from "@zotlit/sqlite";

import { childTypes } from "./records.ts";

export const inScope = sql`+i.libraryID in (select libraryID from libraries where type in ('user', 'group'))
  and i.itemTypeID not in (select itemTypeID from itemTypesCombined where typeName in (${childTypes}))
  and i.itemID not in (select itemID from deletedItems)`;
