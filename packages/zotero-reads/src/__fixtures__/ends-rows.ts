type Rows = (text: string) => readonly Record<string, unknown>[];

type EndsTable = "item" | "page" | "unit";

/** The entries of each row of an ends table, by row ID. */
export function endsRows(rows: Rows, table: EndsTable): Map<number, string> {
  rows(
    `create virtual table if not exists temp.${table}EndsTerms using fts5vocab(main, ${table}Ends, instance)`,
  );
  return new Map(
    rows(
      `select doc, group_concat(term, ' ' order by term) as ends from temp.${table}EndsTerms group by doc order by doc`,
    ).map(({ doc, ends }) => [Number(doc), String(ends)]),
  );
}

/** The row IDs that only one of a word index and its ends table has. */
export const unpairedRows = (rows: Rows, table: EndsTable): number[] =>
  rows(
    `select id from (select rowid as id from ${table}Index union all select rowid from ${table}Ends)
      group by id having count(*) <> 2`,
  ).map(({ id }) => Number(id));
