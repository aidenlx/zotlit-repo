import type { SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";

export interface HitCondition {
  /** The hit is an annotation of one of these colors (hex, lower case); null when no condition names a color. */
  readonly colors: readonly string[] | null;
  /** The hit is no annotation of these colors (hex, lower case). */
  readonly notColors: readonly string[];
  /** For each set: the hit, its attachment or its paper has a tag of the set (exact names). */
  readonly tags: readonly (readonly string[])[];
  /** Neither the hit, nor its attachment, nor its paper has one of these tags. */
  readonly notTags: readonly string[];
}

export interface HitColumns {
  /** The item ID of the hit. */
  readonly unit: SQL;
  /** The item ID of the attachment of an annotation hit, null for any other hit; null when no hit of the statement has one. */
  readonly attachment: SQL | null;
  /** The item ID of its paper. */
  readonly paper: SQL;
  /** The color of an annotation hit, null for any other hit; null when no hit of the statement is an annotation. */
  readonly color: SQL | null;
}

const listed = (values: readonly string[]) =>
  sql`(select value from json_each(${JSON.stringify(values)}))`;

const tagged = (
  names: readonly string[],
  { unit, attachment, paper }: HitColumns,
) =>
  sql`exists (select 1 from itemTags as ht cross join tags as hn on hn.tagID = ht.tagID
    where ht.itemID in (${sql.join(attachment === null ? [unit, paper] : [unit, attachment, paper], sql`, `)}) and hn.name in ${listed(names)})`;

/** The test of the hit condition on one hit, for the statement that joins the window to its units. */
export function hitHolds(hit: HitCondition | null, at: HitColumns): SQL {
  if (hit === null) return sql`1`;
  const { color } = at;
  const tests: SQL[] = [
    ...(hit.colors === null
      ? []
      : [
          color === null
            ? sql`0`
            : sql`lower(${color}) in ${listed(hit.colors)}`,
        ]),
    ...(hit.notColors.length === 0 || color === null
      ? []
      : [
          sql`(${color} is null or lower(${color}) not in ${listed(hit.notColors)})`,
        ]),
    ...hit.tags.map((names) => tagged(names, at)),
    ...(hit.notTags.length === 0 ? [] : [sql`not ${tagged(hit.notTags, at)}`]),
  ];
  return tests.length === 0 ? sql`1` : sql.join(tests, sql` and `);
}
