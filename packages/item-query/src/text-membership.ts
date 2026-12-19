import type { CallContext } from "./work-budget.ts";
import { WORK_UNITS } from "./work-budget.ts";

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
  { needles, all }: Search,
  { clock: { work }, chargeRescan }: CallContext,
): boolean {
  work?.charge(WORK_UNITS.record);
  work?.memory?.charge("trieNode", 1);
  const root: AhoCorasickNode = { children: new Map(), seen: true };
  let remaining = 0;

  for (let index = 0; index < needles.length; index++) {
    const needle = needles[index]!;
    work?.charge(WORK_UNITS.listElement);
    if (needle.length > text.length) {
      if (all) return false;
      continue;
    }
    if (needle.length === 0) {
      if (!all) return true;
      continue;
    }

    let node = root;
    for (let i = 0; i < needle.length; i++) {
      work?.charge(WORK_UNITS.listElement);

      const unit = needle[i]!;
      let child = node.children.get(unit);
      if (!child) {
        work?.charge(WORK_UNITS.record);
        work?.memory?.charge("trieNode", 1);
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
      work?.charge(1);
      node = node.suffix;
    }
    return node.children.get(unit) ?? root;
  }
  const queue = [root];
  for (const node of queue) {
    for (const [unit, child] of node.children) {
      child.suffix = node.suffix ? advance(node.suffix, unit) : root;
      work?.charge(WORK_UNITS.comparison + WORK_UNITS.listElement);
      queue.push(child);
    }
  }
  let state = root;
  for (let i = 0; i < text.length; i++) {
    if (i % 256 === 0) {
      work?.charge(WORK_UNITS.listElement);
      chargeRescan(text.slice(i, i + 256));
    }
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
