import type { PageFacts } from "#pdf-record/index.ts";

/** Gives a page when it is asked for, because all pages of a long book take too much memory at one time. Undefined past the end. */
export interface PageList {
  readonly at: (page: number) => PageFacts | undefined;
}

/** So that a search does not wait for a whole book. */
export const STEP_PAGES = 50;

export function* mapInSteps<Result>(
  pageCount: number,
  use: (page: number) => Result,
): Generator<void, Result[]> {
  const results: Result[] = [];
  for (let page = 0; page < pageCount; page++) {
    if (page % STEP_PAGES === 0) yield;
    results.push(use(page));
  }
  return results;
}

/** Holds the last `count` values that it read. */
export function holdLast<Value>(
  count: number,
  read: (key: number) => Value,
): (key: number) => Value {
  const held = new Map<number, Value>();
  return (key) => {
    if (!held.has(key)) {
      held.set(key, read(key));
      const [oldest] = held.keys();
      if (held.size > count) held.delete(oldest!);
    }
    return held.get(key)!;
  };
}
