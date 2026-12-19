import type { ZoteroDatabase } from "#client/database.ts";
import { sql } from "drizzle-orm";
import { Effect } from "effect";

import { onlineReadLimits } from "@zotlit/shared/worker-memory";

import {
  itemQueryClient,
  recordSortChanges,
  sortOperation,
} from "./database.ts";

export class ItemQuerySortRecordTooLarge extends RangeError {
  constructor() {
    super("One Item Query sort record exceeds the Worker memory budget");
  }
}

let nextJob = 0;

export type SortedQueryPages<T, G> = ReturnType<
  typeof createSortedQueryPages<T, G>
>;

export const sortedQueryPages = <T, G>(
  options: Parameters<typeof createSortedQueryPages<T, G>>[1],
) =>
  Effect.flatMap(itemQueryClient, (client) =>
    sortOperation(() => createSortedQueryPages<T, G>(client, options)),
  );

export function createSortedQueryPages<T, G>(
  db: ZoteroDatabase,
  options: {
    readonly budgetBytes: number;
    readonly compare: (a: T, b: T) => number;
    readonly grouped: boolean;
    readonly mergeStepSize: number;
  },
) {
  const job = ++nextJob;
  const pageChars = Math.max(128, Math.floor(options.budgetBytes / 512));
  const rowLimit = Math.min(500, Math.max(1, Math.floor(pageChars / 64)));
  const runChars = Math.max(pageChars, Math.floor(options.budgetBytes / 16));
  const runRows = Math.max(rowLimit, Math.floor(options.budgetBytes / 512));
  db.run(
    sql`create temp table if not exists query_rows(job integer not null,run integer not null,page integer not null,data text not null,primary key(job,run,page)) without rowid`,
  );
  if (options.grouped)
    db.run(
      sql`create temp table if not exists query_groups(job integer not null,idx integer not null,data text not null,n integer not null,primary key(job,idx)) without rowid`,
    );
  let storedPages = 0;
  let storedGroups = 0;
  const write = (run: number, page: number, encoded: string[]) => {
    db.run(
      sql`insert into temp.query_rows(job,run,page,data) values(${job},${run},${page},${`[${encoded.join(",")}]`})`,
    );
    storedPages++;
    recordSortChanges(db, 1);
  };
  function* pages(run: number): Generator<T[]> {
    for (let page = 0; ; page++) {
      const found = db.get<{ data: string }>(
        sql`select data from temp.query_rows where job=${job} and run=${run} and page=${page}`,
      );
      if (!found) return;
      yield JSON.parse(found.data) as T[];
    }
  }
  function* consumeRun(run: number) {
    let pageNumber = 0;
    for (const page of pages(run)) {
      yield* page;
      db.run(
        sql`delete from temp.query_rows where job=${job} and run=${run} and page=${pageNumber++}`,
      );
      storedPages--;
      recordSortChanges(db, 1);
    }
  }
  let current: T[] = [],
    chars = 0,
    nextRun = 0;
  const resultRuns: number[] = [];
  function* sortCurrent() {
    const step = Math.min(500, options.mergeStepSize);
    for (let start = 0; start < current.length; start += step) {
      const chunk = current.slice(start, start + step).sort(options.compare);
      for (let i = 0; i < chunk.length; i++) current[start + i] = chunk[i]!;
      yield;
    }
    let buffer: T[] = [];
    let steps = 0;
    for (let width = step; width < current.length; width *= 2) {
      for (let start = 0; start < current.length; start += width * 2) {
        const middle = Math.min(start + width, current.length);
        const end = Math.min(start + width * 2, current.length);
        let left = start,
          right = middle;
        for (let target = start; target < end; target++) {
          buffer[target] =
            right >= end ||
            (left < middle &&
              options.compare(current[left]!, current[right]!) <= 0)
              ? current[left++]!
              : current[right++]!;
          if (++steps === step) {
            steps = 0;
            yield;
          }
        }
      }
      [current, buffer] = [buffer, current];
    }
  }
  function* flush() {
    if (current.length === 0) return;
    yield* sortCurrent();
    let out: string[] = [],
      length = 0,
      page = 0;
    for (const value of current) {
      const encoded = JSON.stringify(value);
      if (
        out.length > 0 &&
        (out.length >= rowLimit || length + encoded.length > pageChars)
      ) {
        write(nextRun, page++, out);
        out = [];
        length = 0;
        yield;
      }
      out.push(encoded);
      length += encoded.length + 1;
    }
    if (out.length > 0) write(nextRun, page, out);
    nextRun++;
    current = [];
    chars = 0;
    yield;
  }
  function* merge(left: number, right: number, target: number) {
    const a = consumeRun(left),
      b = consumeRun(right);
    let x = a.next(),
      y = b.next(),
      out: string[] = [],
      length = 0,
      page = 0,
      steps = 0;
    while (!x.done || !y.done) {
      let row: T;
      if (x.done) {
        row = y.value!;
        y = b.next();
      } else if (y.done || options.compare(x.value, y.value) <= 0) {
        row = x.value;
        x = a.next();
      } else {
        row = y.value;
        y = b.next();
      }
      const encoded = JSON.stringify(row);
      if (
        out.length > 0 &&
        (out.length >= rowLimit || length + encoded.length > pageChars)
      ) {
        write(target, page++, out);
        out = [];
        length = 0;
        yield;
      }
      out.push(encoded);
      length += encoded.length + 1;
      if (++steps === options.mergeStepSize) {
        steps = 0;
        yield;
      }
    }
    if (out.length > 0) write(target, page, out);
    yield;
  }
  function* sortRange(start: number, end: number) {
    const levels: (number | undefined)[] = [];
    for (let leaf = start; leaf < end; leaf++) {
      let run = leaf;
      let level = 0;
      while (levels[level] !== undefined) {
        const target = nextRun++;
        yield* merge(levels[level]!, run, target);
        levels[level++] = undefined;
        run = target;
      }
      levels[level] = run;
    }
    let result: number | undefined;
    for (const run of levels) {
      if (run === undefined) continue;
      if (result === undefined) result = run;
      else {
        const target = nextRun++;
        yield* merge(run, result, target);
        result = target;
      }
    }
    return result!;
  }
  function* orderedRows() {
    if (current.length > 0) {
      for (const value of current)
        yield { value, encoded: JSON.stringify(value) };
      return;
    }
    const streams = resultRuns.map(function* (run) {
      for (const page of pages(run)) yield* page;
    });
    const heads = streams.map((stream) => stream.next());
    for (;;) {
      let first = -1;
      for (const [index, head] of heads.entries()) {
        if (
          !head.done &&
          (first < 0 || options.compare(head.value, heads[first]!.value!) < 0)
        )
          first = index;
      }
      if (first < 0) return;
      const value = heads[first]!.value!;
      yield { value, encoded: JSON.stringify(value) };
      heads[first] = streams[first]!.next();
    }
  }
  function* readResult() {
    if (resultRuns.length === 1) {
      yield* pages(resultRuns[0]!);
      return;
    }
    let page: T[] = [],
      chars = 0;
    for (const row of orderedRows()) {
      if (
        page.length > 0 &&
        (page.length >= rowLimit || chars + row.encoded.length > pageChars)
      ) {
        yield page;
        page = [];
        chars = 0;
      }
      page.push(row.value);
      chars += row.encoded.length + 1;
    }
    if (page.length > 0) yield page;
  }
  const groupAt = (idx: number) => {
    const row = db.get<{ data: string; n: number }>(
      sql`select data,n from temp.query_groups where job=${job} and idx=${idx}`,
    );
    return row
      ? { value: JSON.parse(row.data) as G, count: Number(row.n) }
      : undefined;
  };
  return {
    *add(value: T) {
      if (
        encodedChars(value, onlineReadLimits.sortRecordChars) >
        onlineReadLimits.sortRecordChars
      )
        throw new ItemQuerySortRecordTooLarge();
      const encoded = JSON.stringify(value);
      if (
        current.length > 0 &&
        (current.length >= runRows || chars + encoded.length > runChars)
      )
        yield* flush();
      current.push(JSON.parse(encoded) as T);
      chars += encoded.length + 1;
    },
    *sort() {
      if (nextRun === 0) {
        yield* sortCurrent();
        yield;
        return;
      }
      yield* flush();
      yield;
      const count = nextRun;
      const maxReadRuns = 4;
      const runsPerRange = Math.max(
        1,
        2 ** Math.ceil(Math.log2(count / maxReadRuns)),
      );
      for (let start = 0; start < count; start += runsPerRange)
        resultRuns.push(
          yield* sortRange(start, Math.min(count, start + runsPerRange)),
        );
    },
    read: readResult,
    putGroup(idx: number, value: G, count: number) {
      db.run(
        sql`insert into temp.query_groups(job,idx,data,n) values(${job},${idx},${JSON.stringify(value)},${count})`,
      );
      storedGroups++;
      recordSortChanges(db, 1);
    },
    groups: {
      at: groupAt,
      *[Symbol.iterator]() {
        for (let i = 0; ; i++) {
          const row = groupAt(i);
          if (!row) return;
          yield row;
        }
      },
    },
    close() {
      current = [];
      try {
        db.run(sql`delete from temp.query_rows where job=${job}`);
        recordSortChanges(db, storedPages);
        storedPages = 0;
      } finally {
        if (options.grouped) {
          db.run(sql`delete from temp.query_groups where job=${job}`);
          recordSortChanges(db, storedGroups);
          storedGroups = 0;
        }
      }
    },
  };
}

function encodedChars(value: unknown, remaining: number): number {
  if (typeof value === "string") {
    if (value.length + 2 > remaining) return remaining + 1;
    if (value.length * 6 + 2 <= remaining) return value.length * 6 + 2;
    let length = 2;
    for (let i = 0; i < value.length; i++) {
      const code = value.charCodeAt(i);
      length +=
        code < 32 || (code >= 0xd800 && code <= 0xdfff)
          ? 6
          : code === 34 || code === 92
            ? 2
            : 1;
      if (length > remaining) break;
    }
    return length;
  }
  if (!value || typeof value !== "object") return 32;
  let length = 2;
  for (const key in value) {
    if (!Object.hasOwn(value, key)) continue;
    if (!Array.isArray(value))
      length += encodedChars(key, remaining - length) + 1;
    length +=
      encodedChars(
        (value as Record<string, unknown>)[key],
        remaining - length,
      ) + 1;
    if (length > remaining) break;
  }
  return length;
}
