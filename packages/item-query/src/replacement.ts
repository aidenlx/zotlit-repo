import { chargeEngineSteps } from "re2js";

import type { MemoryBudget } from "./memory-budget.ts";
import type { Program } from "./regexp-runtime.ts";
import { WORK_UNITS } from "./work-budget.ts";

const BEFORE = -2;
const AFTER = -1;

interface Reference {
  readonly positions: number[];
  readonly slot: number;
  count: number;
  value: string;
}

type Part = string | Reference | { ref: Reference; count: number };

function expandPart(part: Part) {
  if (typeof part === "string") return part;
  if ("value" in part) return part.value;
  const { value } = part.ref;
  if (value.length === 1) {
    chargeEngineSteps(WORK_UNITS.listElement);
    return value.repeat(part.count);
  }
  chargeEngineSteps(part.count);
  let text = "";
  for (let i = 0; i < part.count; i++) text += value;
  return text;
}

function mergePositions(left: number[], right: number[]) {
  if (left.length === 0) return right;
  const positions: number[] = [];
  let i = 0,
    j = 0;
  while (i < left.length || j < right.length) {
    chargeEngineSteps(WORK_UNITS.listElement);
    positions.push(
      (left[i] ?? Infinity) < (right[j] ?? Infinity) ? left[i++]! : right[j++]!,
    );
  }
  return positions;
}

export function replacementTemplate(
  template: string,
  program: Program,
  memory?: MemoryBudget,
) {
  const first = template.indexOf("$", 0);
  if (first < 0) {
    chargeEngineSteps(template.length);
    return undefined;
  }
  chargeEngineSteps(WORK_UNITS.record);
  memory?.charge("text", template.length);
  const parts: Part[] = [];
  chargeEngineSteps(WORK_UNITS.record);
  const references = new Map<number, Reference>();
  const literals: number[] = [];
  let literal = 0;
  let captures = 0;
  function reference(index: number, count: number) {
    let ref = references.get(index);
    if (!ref) {
      if (program.empty.has(index)) return;
      captures = Math.max(captures, index);
      chargeEngineSteps(WORK_UNITS.record);
      memory?.charge("reference", 1);
      ref = { positions: [], slot: index, count: 0, value: "" };
      chargeEngineSteps(WORK_UNITS.listElement);
      references.set(index, ref);
    }
    chargeEngineSteps(WORK_UNITS.listElement);
    memory?.charge("entry", 1);
    ref.positions.push(parts.length);
    ref.count += count;
    parts[parts.length] = count === 1 ? ref : { ref, count };
  }
  let named = program.names.size > 0;
  let start = 0;
  let text = "";
  function flush(end: number) {
    chargeEngineSteps(end - start);
    text += template.slice(start, end);
    if (text !== "") {
      literal += text.length;
      chargeEngineSteps(WORK_UNITS.listElement);
      memory?.charge("entry", 1);
      literals.push(parts.length);
      chargeEngineSteps(WORK_UNITS.listElement);
      parts.push(text);
      text = "";
    }
  }
  function runLength(offset: number, marker: string, numeric: boolean) {
    let at = offset;
    let count = 1;
    while (count < 128 && template[at] === "$" && template[at + 1] === marker) {
      const secondDigit = template.charCodeAt(at + 2) - 48;
      if (numeric && secondDigit >= 0 && secondDigit <= 9) break;
      count++;
      at += 2;
    }
    if (count > 1) chargeEngineSteps((count - 1) * WORK_UNITS.templateUnit);
    return count;
  }
  for (let at = first; at < template.length;) {
    chargeEngineSteps(WORK_UNITS.templateUnit);
    const dollar = template.indexOf("$", at);
    if (dollar < 0 || dollar === template.length - 1) break;
    const next = template[dollar + 1]!;
    at = dollar + 2;
    let part: number | readonly number[] | undefined;
    if (next === "$") {
      chargeEngineSteps(dollar - start);
      text += template.slice(start, dollar);
      const count = runLength(at, next, false);
      at += 2 * (count - 1);
      chargeEngineSteps(count);
      text += "$".repeat(count);
      start = at;
      continue;
    }
    if (next === "&") {
      part = 0;
    } else if (next === "`") {
      part = BEFORE;
    } else if (next === "'") {
      part = AFTER;
    } else if (next === "<" && named) {
      const close = template.indexOf(">", at);
      if (close < 0) {
        named = false;
        continue;
      }
      chargeEngineSteps(WORK_UNITS.comparison + close - at);
      part = program.names.get(template.slice(at, close));
      at = close + 1;
    } else if (next >= "0" && next <= "9") {
      let group = next.charCodeAt(0) - 48;
      const digit = template.charCodeAt(at) - 48;
      if (digit >= 0 && digit <= 9) {
        chargeEngineSteps(WORK_UNITS.comparison);
        const pair = 10 * group + digit;
        if (pair <= program.captures) {
          group = pair;
          at++;
        }
      }
      if (group === 0 || group > program.captures) continue;
      part = group;
    } else continue;

    if (dollar > start || text !== "") flush(dollar);
    if (typeof part === "number") {
      const count = at === dollar + 2 ? runLength(at, next, part > 0) : 1;
      at += 2 * (count - 1);
      reference(part, count);
    } else if (part) {
      for (const group of part) reference(group, 1);
    }
    start = at;
  }
  flush(template.length);

  function bound(length: number, bounds: readonly number[]) {
    let size = literal;
    chargeEngineSteps(WORK_UNITS.listElement);
    for (const [, { slot, count }] of references) {
      chargeEngineSteps(WORK_UNITS.comparison);
      const width =
        slot === BEFORE
          ? bounds[0]!
          : slot === AFTER
            ? length - bounds[1]!
            : bounds[2 * slot + 1]! - bounds[2 * slot]!;
      size += count * width;
    }
    return size;
  }

  let previous: string | undefined;
  function expand(input: string, bounds: readonly number[]) {
    let changed = previous === undefined;
    let present = literals.length;
    chargeEngineSteps(WORK_UNITS.listElement);
    for (const [, ref] of references) {
      const { slot } = ref;
      const start =
        slot === BEFORE ? 0 : slot === AFTER ? bounds[1]! : bounds[2 * slot]!;
      const end =
        slot === BEFORE
          ? bounds[0]!
          : slot === AFTER
            ? input.length
            : bounds[2 * slot + 1]!;
      chargeEngineSteps(WORK_UNITS.listElement + end - start);
      const value = start === end ? "" : input.slice(start, end);
      if (ref.value !== value) changed = true;
      ref.value = value;
      if (value.length > 0) present += ref.positions.length;
    }
    if (!changed) return previous!;
    if (present === 0) return (previous = "");
    memory?.charge("part", present);
    let out = "";
    if (present === parts.length) {
      for (let i = 0; i < parts.length; i++) {
        if (i % 128 === 0) chargeEngineSteps();
        out += expandPart(parts[i]!);
      }
    } else {
      let active = literals;
      chargeEngineSteps(WORK_UNITS.listElement);
      for (const [, ref] of references) {
        if (ref.value) {
          if (active.length > 0)
            memory?.charge("list", active.length + ref.positions.length);
          active = mergePositions(active, ref.positions);
        }
      }
      for (const i of active) {
        chargeEngineSteps(WORK_UNITS.listElement);
        out += expandPart(parts[i]!);
      }
    }
    return (previous = out);
  }
  return { captures, bound, expand };
}
