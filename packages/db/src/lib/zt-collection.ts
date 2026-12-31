import type { ZoteroDatabase } from "#client/database.ts";

import { sql } from "@zotlit/sqlite";

import { defineToString } from "./to-string.ts";

/**
 * A Zotero collection an item belongs to, in the template vocabulary. Coerces
 * to `name` in string contexts (like a tag coerces to its name).
 */
export interface TemplateCollection {
  /** Zotero collection key. */
  key: string;
  /** Collection name. */
  name: string;
  /**
   * Ancestor chain from top-level root to this collection: `path[0]` is the
   * top-level ancestor, `path[path.length - 1]` is this collection. A plain
   * array — render with `path.join(" > ")` (or `"/"` for filename folders), or
   * pipe the collection list through the `collection_paths` filter, which
   * joins each full ancestor path by a separator (`"/"` by default).
   */
  path: readonly string[];
}

const byName = (a: TemplateCollection, b: TemplateCollection): number =>
  a.name.localeCompare(b.name);

export function getItemCollections(
  db: ZoteroDatabase,
  itemIDs: readonly number[],
): Map<number, TemplateCollection[]> {
  const result = new Map<number, TemplateCollection[]>(
    itemIDs.map((itemID) => [itemID, []]),
  );
  if (itemIDs.length === 0) return result;
  const rows = db.all<{
    itemID: number;
    key: string;
    name: string;
    path: string;
  }>(sql`with recursive branch(itemID, leaf, key, leafName, ancestor, parentID, depth) as (
      select m.itemID, c.collectionID, c.key, c.collectionName, c.collectionName, c.parentCollectionID, 0
        from json_each(${JSON.stringify([...new Set(itemIDs)])}) j
        cross join collectionItems m on m.itemID = j.value
        cross join collections c on c.collectionID = m.collectionID
        where not exists (select 1 from deletedCollections d where d.collectionID = c.collectionID)
          and not exists (select 1 from deletedItems d where d.itemID = m.itemID)
      union all
      select b.itemID, b.leaf, b.key, b.leafName, p.collectionName, p.parentCollectionID, b.depth + 1
        from branch b cross join collections p on p.collectionID = b.parentID
        where not exists (select 1 from deletedCollections d where d.collectionID = p.collectionID)
    )
    select itemID, key, leafName as name, json_group_array(ancestor order by depth desc) as path
      from branch group by itemID, leaf order by itemID, leaf`);
  for (const row of rows)
    result.get(row.itemID)?.push({
      key: row.key,
      name: row.name,
      path: JSON.parse(row.path) as string[],
    });
  for (const collections of result.values()) collections.sort(byName);
  return result;
}

export function toTemplateCollection(
  collection: TemplateCollection,
): TemplateCollection {
  return defineToString(
    { key: collection.key, name: collection.name, path: [...collection.path] },
    function () {
      return this.name;
    },
  );
}
