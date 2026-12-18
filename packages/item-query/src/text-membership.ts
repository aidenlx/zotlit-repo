import type { CallContext } from "./work-budget.ts";
import { literalSearchWork, WORK_UNITS } from "./work-budget.ts";

interface Prefix {
  readonly children: Map<string, Prefix>;
  suffix?: Prefix;
  seen?: boolean;
}

// Aho-Corasick over UTF-16 code units, like String.includes. Mark the
// suffixes of a hit only once, even for "a", "aa", ... in a long run of a.
export function containsTexts(
  text: string,
  { needles, all }: { needles: readonly string[]; all: boolean },
  context: CallContext,
): boolean {
  const {
    clock: { work },
    chargeRescan,
  } = context;
  if (needles.length <= 4) {
    for (const needle of needles) {
      chargeRescan(text);
      work?.charge(literalSearchWork(text, needle));
      if (text.includes(needle) !== all) return !all;
    }
    return all;
  }

  work?.charge(WORK_UNITS.record);
  const root: Prefix = { children: new Map(), seen: true };
  const ends: Prefix[] = [];
  for (const needle of needles) {
    work?.charge(WORK_UNITS.listElement * needle.length);
    let node = root;
    for (let i = 0; i < needle.length; i++) {
      const unit = needle[i]!;
      let child = node.children.get(unit);
      if (!child) {
        work?.charge(WORK_UNITS.record);
        child = { children: new Map() };
        work?.charge(WORK_UNITS.listElement);
        node.children.set(unit, child);
      }
      node = child;
    }
    work?.charge(WORK_UNITS.listElement);
    ends.push(node);
  }
  function advance(from: Prefix, unit: string): Prefix {
    let node = from;
    while (!node.children.has(unit) && node.suffix) {
      work?.charge(WORK_UNITS.listElement);
      node = node.suffix;
    }
    return node.children.get(unit) ?? root;
  }
  const queue = [root];
  for (const node of queue) {
    for (const [unit, child] of node.children) {
      child.suffix = node.suffix ? advance(node.suffix, unit) : root;
      work?.charge(WORK_UNITS.comparison);
      queue.push(child);
    }
  }
  let state = root;
  for (let i = 0; i < text.length; i++) {
    work?.charge(WORK_UNITS.listElement);
    state = advance(state, text[i]!);
    for (let node = state; !node.seen; node = node.suffix!) {
      work?.charge(WORK_UNITS.listElement);
      node.seen = true;
    }
  }
  for (const end of ends) {
    work?.charge(WORK_UNITS.listElement);
    if ((end.seen === true) !== all) return !all;
  }
  return all;
}
