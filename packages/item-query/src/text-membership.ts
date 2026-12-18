import type { Steps } from "./operation-race.ts";
import { race } from "./operation-race.ts";
import type { CallContext } from "./work-budget.ts";
import { literalSearchWork, WORK_UNITS } from "./work-budget.ts";

interface AhoCorasickNode {
  readonly children: Map<string, AhoCorasickNode>;
  suffix?: AhoCorasickNode;
  seen?: boolean;
  terminal?: boolean;
}

interface Search {
  needles: readonly string[];
  all: boolean;
}
export function containsTexts(
  text: string,
  search: Search,
  context: CallContext,
): boolean {
  if (search.needles.length === 0) return search.all;
  return race(
    context.clock.work,
    scan(text, search, context),
    indexedSearch(text, search, context),
  );
}

function* scan(
  text: string,
  { needles, all }: Search,
  context: CallContext,
): Steps<boolean> {
  const { work } = context.clock;
  work?.charge(WORK_UNITS.record);
  const seen = new Set<string>();
  const pending: string[] = [];
  let prepared = false;
  function hit(needle: string, start: number, end: number) {
    const from = Math.max(0, start - Math.max(0, needle.length - 1));
    work?.charge(WORK_UNITS.comparison);
    const window = text.slice(from, end);
    const at = window.indexOf(needle);
    work?.charge(WORK_UNITS.comparison);
    const scanned = at < 0 ? window : window.slice(0, at + needle.length);
    work?.charge(WORK_UNITS.comparison);
    context.chargeRescan(scanned);
    context.clock.work?.charge(
      WORK_UNITS.comparison + literalSearchWork(scanned, needle),
    );
    return at >= 0;
  }
  const head = Math.min(128, text.length);
  function prepare() {
    if (prepared) return;
    work?.charge(WORK_UNITS.comparison);
    context.setTextRateFromSources?.(text);
    prepared = true;
  }
  function* rest(needle: string): Steps<boolean> {
    prepare();
    for (let start = head; start < text.length; start += 1024) {
      yield WORK_UNITS.comparison;
      if (hit(needle, start, start + 1024)) return true;
    }
    return false;
  }
  if (head === text.length) prepare();
  for (const needle of needles) {
    yield WORK_UNITS.listElement;
    if (seen.has(needle)) continue;
    work?.charge(WORK_UNITS.listElement);
    seen.add(needle);
    if (hit(needle, 0, head)) {
      if (!all) return true;
    } else if (head === text.length) {
      if (all) return false;
    } else if (all) {
      if (!(yield* rest(needle))) return false;
    } else {
      work?.charge(WORK_UNITS.listElement);
      pending.push(needle);
    }
  }
  for (const needle of pending) if (yield* rest(needle)) return true;
  return all;
}

function* indexedSearch(
  text: string,
  { needles, all }: Search,
  { clock: { work } }: CallContext,
): Steps<boolean> {
  work?.charge(WORK_UNITS.record);
  const root: AhoCorasickNode = { children: new Map(), seen: true };
  let remaining = 0;
  let built = 0;
  yield 0;
  for (let index = 0; index < needles.length; index++) {
    const needle = needles[index]!;
    if (needle.length === 0) {
      if (!all) return true;
      continue;
    }

    let node = root;
    for (let i = 0; i < needle.length; i++) {
      work?.charge(WORK_UNITS.listElement);
      if (++built % 24 === 0) yield 0;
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
    if (!node.terminal) {
      node.terminal = true;
      remaining++;
    }
  }
  if (remaining === 0) return all;
  function advance(from: AhoCorasickNode, unit: string): AhoCorasickNode {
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
      if (++built % 24 === 0) yield 0;
      work?.charge(WORK_UNITS.listElement);
      queue.push(child);
    }
  }
  let state = root;
  for (let i = 0; i < text.length; i++) {
    if (i % 12 === 0)
      yield WORK_UNITS.listElement * Math.min(12, text.length - i);
    state = advance(state, text[i]!);
    for (let node = state; !node.seen; node = node.suffix!) {
      work?.charge(WORK_UNITS.listElement);
      node.seen = true;
      if (node.terminal && (!all || --remaining === 0)) return true;
    }
  }
  return false;
}
