import type { CallContext } from "./work-budget.ts";
import { literalSearchWork, WORK_UNITS } from "./work-budget.ts";

interface AhoCorasickNode {
  readonly children: Map<string, AhoCorasickNode>;
  suffix?: AhoCorasickNode;
  seen?: boolean;
  terminal?: boolean;
}

export function containsTexts(
  text: string,
  { needles, all }: { needles: readonly string[]; all: boolean },
  context: CallContext,
): boolean {
  const {
    clock: { work },
    chargeRescan,
  } = context;
  if (needles.length === 0) return all;
  const windowSize = 4096;
  const prefix = Math.min(128, text.length);
  const preview =
    all || prefix === text.length ? 0 : Math.min(8, needles.length);
  work?.charge(WORK_UNITS.comparison);
  const head = text.slice(0, prefix);
  for (let i = 0; i < preview; i++) {
    const needle = needles[i]!;
    work?.charge(WORK_UNITS.comparison + literalSearchWork(head, needle));
    chargeRescan(head);
    if (head.includes(needle)) return true;
  }

  work?.charge(WORK_UNITS.comparison);
  context.prepareTextSearch?.(text);
  let first = 0;
  let input = text.length;
  for (const needle of needles) {
    work?.charge(WORK_UNITS.listElement);
    input += needle.length;
  }
  const scanLimit = 64 * input;
  let scannedUnits = 0;
  for (; first < needles.length; first++) {
    if (scannedUnits >= scanLimit && text.length > 0) break;
    const needle = needles[first]!;
    let start = first < preview ? prefix : 0;
    let hit = false;
    do {
      const end =
        start === 0 && all ? prefix : Math.min(start + windowSize, text.length);
      const from = Math.max(0, start - Math.max(0, needle.length - 1));
      work?.charge(WORK_UNITS.comparison);
      const window = text.slice(from, end);
      const at = window.indexOf(needle);
      work?.charge(WORK_UNITS.comparison);
      const scanned = at < 0 ? window : window.slice(0, at + needle.length);
      chargeRescan(scanned);
      work?.charge(literalSearchWork(scanned, needle));
      scannedUnits += scanned.length;
      if (at >= 0) {
        hit = true;
        break;
      }
      start = end;
    } while (start < text.length);
    if (hit !== all) return hit;
  }
  if (first === needles.length) return all;
  return indexedSearch(text, { needles, first, all }, context);
}

function indexedSearch(
  text: string,
  {
    needles,
    first,
    all,
  }: { needles: readonly string[]; first: number; all: boolean },
  { clock: { work } }: CallContext,
) {
  work?.charge(WORK_UNITS.record);
  const root: AhoCorasickNode = { children: new Map(), seen: true };
  let remaining = 0;
  for (let index = first; index < needles.length; index++) {
    const needle = needles[index]!;
    if (needle.length === 0) {
      if (!all) return true;
      continue;
    }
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
      if (node.terminal && (!all || --remaining === 0)) return true;
    }
  }
  return false;
}
