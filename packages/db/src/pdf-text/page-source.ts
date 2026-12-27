import type { LineFacts, PageFacts, ReadPage } from "#pdf-record/index.ts";

import { decodePages } from "#pdf-record/index.ts";

export type PrintedPage =
  | (Pick<ReadPage, "status" | "view" | "rotate"> & {
      readonly lines: readonly Pick<
        LineFacts,
        "text" | "box" | "fontSize" | "rotation"
      >[];
    })
  | { readonly status: "failed" };

export interface PageSource<Page extends PrintedPage = PageFacts> {
  readonly at: (page: number) => Page | undefined;
}

export const withoutClipped = (page: PageFacts): PageFacts =>
  page.status === "read" && page.lines.some(({ clipped }) => clipped)
    ? {
        ...page,
        lines: page.lines.filter(({ clipped }) => !clipped),
        tags: [],
      }
    : page;

export const decodeShownPages = (part: string): PageFacts[] =>
  decodePages(part).map(withoutClipped);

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

export function resultOf<Result>(steps: Generator<void, Result>): Result {
  let step = steps.next();
  while (!step.done) step = steps.next();
  return step.value;
}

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
