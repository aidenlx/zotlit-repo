import { chargeEngineSteps } from "re2js";

import type { Program } from "./regexp-runtime.ts";
import { WORK_UNITS } from "./work-budget.ts";

type Part = string | number | readonly number[];
interface Run {
  readonly part: Part;
  count: number;
}
const BEFORE = -2;
const AFTER = -1;

// Keep the template order when only some of the referenced groups participate.
function mergePositions(left: number[], right: number[]) {
  if (left.length === 0) return right;
  const merged: number[] = [];
  let i = 0;
  let j = 0;
  while (i < left.length || j < right.length) {
    chargeEngineSteps(WORK_UNITS.listElement);
    merged.push(
      (left[i] ?? Infinity) < (right[j] ?? Infinity) ? left[i++]! : right[j++]!,
    );
  }
  return merged;
}

function indexRuns(runs: Run[]) {
  chargeEngineSteps(WORK_UNITS.record);
  const positions = new Map<number, number[]>();
  const literals: number[] = [];
  for (let i = 0; i < runs.length; i++) {
    const { part } = runs[i]!;
    if (typeof part === "string") {
      chargeEngineSteps(WORK_UNITS.listElement);
      literals.push(i);
      continue;
    }
    for (const index of typeof part === "number" ? [part] : part) {
      let list = positions.get(index);
      if (!list) {
        chargeEngineSteps(WORK_UNITS.record);
        positions.set(index, (list = []));
      }
      chargeEngineSteps(WORK_UNITS.listElement);
      list.push(i);
    }
  }
  return (values: Map<number, string>) => {
    let selected = literals;
    for (const [index, value] of values) {
      chargeEngineSteps(WORK_UNITS.comparison);
      if (value !== "")
        selected = mergePositions(selected, positions.get(index)!);
    }
    return selected;
  };
}

function digit(char: string | undefined) {
  return char !== undefined && char >= "0" && char <= "9";
}

export function replacementTemplate(template: string, program: Program) {
  const first = template.indexOf("$", 0);
  if (first < 0) {
    chargeEngineSteps(template.length);
    return undefined;
  }
  chargeEngineSteps(WORK_UNITS.record);
  const runs: Run[] = [];
  let literal = 0;
  let match = 0;
  let before = 0;
  let after = 0;
  chargeEngineSteps(WORK_UNITS.record);
  const counts = new Map<number, number>();
  let captures = 0;
  let named = program.names.size > 0;
  let start = 0;
  let text = "";
  function flush(end: number) {
    chargeEngineSteps(end - start);
    text += template.slice(start, end);
    if (text !== "") {
      literal += text.length;
      chargeEngineSteps(WORK_UNITS.listElement);
      runs.push({ part: text, count: 1 });
      text = "";
    }
  }
  for (let at = first; at < template.length;) {
    chargeEngineSteps(WORK_UNITS.templateUnit);
    const dollar = template.indexOf("$", at);
    if (dollar < 0 || dollar === template.length - 1) break;
    const next = template[dollar + 1]!;
    at = dollar + 2;
    let part: Part | undefined;
    if (next === "$") {
      chargeEngineSteps(dollar - start);
      text += template.slice(start, dollar);
      let count = 1;
      while (count < 128 && template[at] === "$" && template[at + 1] === "$") {
        count++;
        at += 2;
      }
      chargeEngineSteps(count + (count - 1) * WORK_UNITS.templateUnit);
      text += "$".repeat(count);
      start = at;
      continue;
    }
    if (next === "&") {
      match++;
      part = 0;
    } else if (next === "`") {
      before++;
      part = BEFORE;
    } else if (next === "'") {
      after++;
      part = AFTER;
    } else if (next === "<" && named) {
      const close = template.indexOf(">", at);
      if (close < 0) {
        named = false;
        continue;
      }
      chargeEngineSteps(close - at);
      part = program.names.get(template.slice(at, close));
      at = close + 1;
    } else if (digit(next)) {
      let group = Number(next);
      if (digit(template[at])) {
        const pair = 10 * group + Number(template[at]);
        if (pair <= program.captures) {
          group = pair;
          at++;
        }
      }
      if (group === 0 || group > program.captures) continue;
      part = group;
    } else continue;

    if (dollar > start || text !== "") flush(dollar);
    start = at;
    chargeEngineSteps(WORK_UNITS.comparison);
    if (part === undefined) continue;
    const previous = runs[runs.length - 1];
    if (previous?.part === part) previous.count++;
    else {
      chargeEngineSteps(WORK_UNITS.listElement);
      runs.push({ part, count: 1 });
    }
  }
  flush(template.length);

  for (const { part, count } of runs) {
    chargeEngineSteps(WORK_UNITS.comparison);
    if (typeof part === "string") continue;
    for (const index of typeof part === "number" ? [part] : part) {
      chargeEngineSteps(WORK_UNITS.listElement);
      counts.set(index, (counts.get(index) ?? 0) + count);
      captures = Math.max(captures, index);
    }
  }

  chargeEngineSteps(WORK_UNITS.record);
  const values = new Map<number, string>();
  let select: ReturnType<typeof indexRuns> | undefined;
  let active: number[] | undefined;
  function expand(input: string, bounds: readonly number[]) {
    let changed = values.size === 0;
    let present = 0;
    chargeEngineSteps(WORK_UNITS.listElement);
    for (const [index] of counts) {
      const from =
        index === BEFORE
          ? 0
          : index === AFTER
            ? bounds[1]!
            : bounds[2 * index]!;
      const to =
        index === BEFORE
          ? bounds[0]!
          : index === AFTER
            ? input.length
            : bounds[2 * index + 1]!;
      chargeEngineSteps(WORK_UNITS.listElement + to - from);
      const value = from === to ? "" : input.slice(from, to);
      if (value !== "") present++;
      if ((values.get(index) === "") !== (value === "")) changed = true;
      chargeEngineSteps(WORK_UNITS.listElement);
      values.set(index, value);
    }
    if (changed) {
      if (present === counts.size) active = undefined;
      else if (present === 0 && literal === 0) active = [];
      else {
        select ??= indexRuns(runs);
        active = select(values);
      }
    }
    let out = "";
    const length = active?.length ?? runs.length;
    for (let i = 0; i < length; i++) {
      const { part, count } = runs[active?.[i] ?? i]!;
      const value =
        typeof part === "string"
          ? part
          : typeof part === "number"
            ? values.get(part)!
            : values.get(part.find((i) => bounds[2 * i]! >= 0)!)!;
      chargeEngineSteps(value.length * count);
      if (count === 1) out += value;
      else
        for (let i = 0; i < count; i++) {
          if (i % 128 === 0) chargeEngineSteps();
          out += value;
        }
    }
    return out;
  }
  function bound(length: number, bounds: readonly number[]) {
    const start = bounds[0]!;
    const end = bounds[1]!;
    let size =
      literal + match * (end - start) + before * start + after * (length - end);
    for (const [index, count] of counts) {
      chargeEngineSteps(WORK_UNITS.comparison);
      if (index <= 0) continue;
      size += count * (bounds[2 * index + 1]! - bounds[2 * index]!);
    }
    return size;
  }
  return { captures, bound, expand };
}
