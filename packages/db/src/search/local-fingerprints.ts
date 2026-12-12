import type { ZoteroDatabase } from "#client/database.ts";
import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { goneUnitSources } from "./units.ts";

type ItemRows = readonly [last: number, count: number, mixed: number];

type Fingerprint = readonly [count: number, mixed: number];

export interface RowMark {
  readonly rows: ItemRows;
  readonly children: Fingerprint;
}

interface KeptRows {
  readonly rows: Fingerprint;
  readonly children: Fingerprint;
}

export interface RowChange {
  readonly removed: readonly SQL[];
  readonly childrenMoved: boolean;
}

const WORD = sql.raw("4294967295");

const ITEM_FACTOR = sql.raw("2654435761");

const PARENT_FACTOR = sql.raw("2246822519");

const MIX_FACTOR = sql.raw("2146121005");

const MIXED_RANGE = 2 ** 52;

const mixed = sql`((y | (y >> 16)) - (y & (y >> 16))) * ${MIX_FACTOR} & ${WORD}`;

interface Fingerprints {
  readonly last: number;
  readonly all: Fingerprint;
  readonly kept: Fingerprint;
}

function readFingerprints(
  db: ZoteroDatabase,
  hashes: SQL,
  keptUpTo: number | null,
): Fingerprints {
  const row = db.get<{
    last: number | null;
    count: number;
    mixed: number | null;
    keptCount?: number;
    keptMixed?: number | null;
  }>(
    sql`select max(itemID) as last, count(*) as count, sum(h) % ${sql.raw(String(MIXED_RANGE))} as mixed${
      keptUpTo === null
        ? sql``
        : sql`, count(*) filter (where itemID <= ${keptUpTo}) as keptCount,
            sum(h) filter (where itemID <= ${keptUpTo}) % ${sql.raw(String(MIXED_RANGE))} as keptMixed`
    }
      from (select itemID, ${mixed} as h from (${hashes} limit -1))`,
  );
  const all = [Number(row?.count ?? 0), Number(row?.mixed ?? 0)] as const;
  return {
    last: Number(row?.last ?? 0),
    all,
    kept:
      keptUpTo === null
        ? all
        : [Number(row?.keptCount ?? 0), Number(row?.keptMixed ?? 0)],
  };
}

const largestItemID = (db: ZoteroDatabase) =>
  Number(
    db.get<{ last: number | null }>(sql`select max(itemID) as last from items`)
      ?.last ?? 0,
  );

const itemHashes = sql`select itemID, itemID * ${ITEM_FACTOR} & ${WORD} as y from items`;

const pairHashes = (pairs: SQL) =>
  sql`select itemID, ((itemID * ${ITEM_FACTOR} & ${WORD}) + (parentItemID * ${PARENT_FACTOR} & ${WORD})) & ${WORD} as y
    from (${pairs})`;

const childParents = sql`select itemID, parentItemID from itemNotes where parentItemID is not null
  union all select itemID, parentItemID from itemAttachments where parentItemID is not null
  union all select itemID, parentItemID from itemAnnotations`;

const trashedChildParents = sql`select n.itemID, n.parentItemID from deletedItems as d
    cross join itemNotes as n on n.itemID = d.itemID where n.parentItemID is not null
  union all select a.itemID, a.parentItemID from deletedItems as d
    cross join itemAttachments as a on a.itemID = d.itemID where a.parentItemID is not null
  union all select n.itemID, n.parentItemID from deletedItems as d
    cross join itemAnnotations as n on n.itemID = d.itemID`;

const withoutTrashed = (
  [count, mixed]: Fingerprint,
  [trashedCount, trashedMixed]: Fingerprint,
): Fingerprint => [
  count - trashedCount,
  (mixed - trashedMixed + MIXED_RANGE) % MIXED_RANGE,
];

export function readRowMark(
  db: ZoteroDatabase,
  before: RowMark | null,
): { readonly mark: RowMark; readonly kept: KeptRows } {
  const keptUpTo =
    before !== null && largestItemID(db) > before.rows[0]
      ? before.rows[0]
      : null;
  const items = readFingerprints(db, itemHashes, keptUpTo);
  const children = readFingerprints(db, pairHashes(childParents), keptUpTo);
  const trashed = readFingerprints(
    db,
    pairHashes(trashedChildParents),
    keptUpTo,
  );
  return {
    mark: {
      rows: [items.last, ...items.all],
      children: withoutTrashed(children.all, trashed.all),
    },
    kept: {
      rows: items.kept,
      children: withoutTrashed(children.kept, trashed.kept),
    },
  };
}

export function rowChange(before: RowMark, kept: KeptRows): RowChange {
  const [last, count, mixed] = before.rows;
  const removed = [
    sql`select k.itemID from itemIndexItems as k where k.itemID > ${last}
      and not exists (select 1 from items as i where i.itemID = k.itemID)`,
    goneUnitSources(last),
  ];
  const [keptCount, keptMixed] = kept.rows;
  if (keptCount !== count || keptMixed !== mixed)
    removed.push(
      sql`select itemID from itemIndexItems where itemID not in (select itemID from items)`,
      goneUnitSources(null),
    );
  const [keptChildren, keptChildMixed] = kept.children;
  return {
    removed,
    childrenMoved:
      keptChildren !== before.children[0] ||
      keptChildMixed !== before.children[1],
  };
}
