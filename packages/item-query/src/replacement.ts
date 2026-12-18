import { chargeEngineSteps } from "re2js";

import type { Program } from "./regexp-runtime.ts";
import { WORK_UNITS } from "./work-budget.ts";

type Part = string | number | readonly number[];
interface Run<T = Part> {
  readonly part: T;
  count: number;
}
const BEFORE = -2;
const AFTER = -1;

function digit(char: string | undefined) {
  return char !== undefined && char >= "0" && char <= "9";
}

export function replacementTemplate(template: string, program: Program) {
  const first = template.indexOf("$", 0);
  if (first < 0) return undefined;
  chargeEngineSteps(WORK_UNITS.record);
  const runs: Run[] = [];
  let literal = 0;
  let match = 0;
  let before = 0;
  let after = 0;
  let captureReferences = 0;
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
      chargeEngineSteps(dollar + 1 - start);
      text += template.slice(start, dollar + 1);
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
      captureReferences++;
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
      captureReferences++;
      part = group;
    } else continue;

    if (dollar > start || text !== "") flush(dollar);
    start = at;
    if (part === undefined) continue;
    const previous = runs[runs.length - 1];
    if (previous?.part === part) previous.count++;
    else {
      chargeEngineSteps(WORK_UNITS.listElement);
      runs.push({ part, count: 1 });
    }
  }
  flush(template.length);

  let active: Run<number | string>[] = [];
  let previousGroups: boolean[] = [];
  function expand(input: string, bounds: readonly number[]) {
    const groups = [bounds[0]! > 0, bounds[1]! < input.length];
    for (let i = 0; i < bounds.length; i += 2) {
      chargeEngineSteps(WORK_UNITS.listElement);
      groups.push(bounds[i + 1]! > bounds[i]!);
    }
    if (groups.some((present, i) => previousGroups[i] !== present)) {
      previousGroups = groups;
      active = [];
      for (const run of runs) {
        const { part, count } = run;
        if (typeof part === "string") {
          chargeEngineSteps(WORK_UNITS.listElement);
          active.push({ part, count });
        } else {
          const index =
            typeof part === "number"
              ? part
              : part.find((i) => bounds[2 * i]! >= 0);
          if (index !== undefined && groups[index + 2]) {
            chargeEngineSteps(WORK_UNITS.listElement);
            active.push({ part: index, count });
          }
        }
      }
    }
    let out = "";
    for (const { part, count } of active) {
      if (typeof part === "string") {
        chargeEngineSteps(part.length);
        out += part;
        continue;
      }
      const from =
        part === BEFORE ? 0 : part === AFTER ? bounds[1]! : bounds[2 * part]!;
      const to =
        part === BEFORE
          ? bounds[0]!
          : part === AFTER
            ? input.length
            : bounds[2 * part + 1]!;
      chargeEngineSteps(to - from);
      const value = input.slice(from, to);
      for (let i = 0; i < count; i++) {
        chargeEngineSteps(value.length);
        out += value;
      }
    }
    return out;
  }
  function bound(length: number, bounds: readonly number[]) {
    const start = bounds[0]!;
    const end = bounds[1]!;
    let longestCapture = 0;
    for (let i = 2; i < bounds.length; i += 2)
      longestCapture = Math.max(longestCapture, bounds[i + 1]! - bounds[i]!);
    return (
      literal +
      match * (end - start) +
      before * start +
      after * (length - end) +
      captureReferences * longestCapture
    );
  }
  return { bound, expand };
}
