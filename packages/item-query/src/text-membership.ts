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
  if (needles.length <= 4) {
    // Check all short requests in each window before advancing. Include
    // enough of the previous window for a match that straddles the edge.
    if (needles.length === 0) return all;
    let found = 0;
    const complete = (1 << needles.length) - 1;
    let start = 0;
    do {
      const end = Math.min(text.length, start === 0 ? 128 : start + 4096);
      for (let i = 0; i < needles.length; i++) {
        if ((found & (1 << i)) !== 0) continue;
        const needle = needles[i]!;
        const from = Math.max(0, start - Math.max(0, needle.length - 1));
        work?.charge(WORK_UNITS.comparison);
        const window = text.slice(from, end);
        const at = window.indexOf(needle);
        work?.charge(WORK_UNITS.comparison);
        const scanned = at < 0 ? window : window.slice(0, at + needle.length);
        chargeRescan(scanned);
        work?.charge(literalSearchWork(scanned, needle));
        if (at < 0) {
          if (all && end === text.length) return false;
          continue;
        }
        found |= 1 << i;
        if (!all || found === complete) return true;
      }
      start = end;
    } while (start < text.length);
    return false;
  }

  work?.charge(WORK_UNITS.record);
  const root: AhoCorasickNode = { children: new Map(), seen: true };
  let remaining = 0;
  for (const needle of needles) {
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
