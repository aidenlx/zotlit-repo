import { chargeEngineSteps } from "re2js";

import type { Program } from "./regexp-runtime.ts";
import { WORK_UNITS } from "./work-budget.ts";

const TEXT = Symbol("text");
type Part = typeof TEXT | number | readonly number[];
const BEFORE = -1;
const AFTER = -2;

function digit(char: string | undefined) {
  return char !== undefined && char >= "0" && char <= "9";
}

export function replacementTemplate(template: string, program: Program) {
  chargeEngineSteps(WORK_UNITS.record);
  const positionsByPart = new Map<Part, number[]>();
  const texts: string[] = [];
  let literal = 0;
  let match = 0;
  let before = 0;
  let after = 0;
  let captureReferences = 0;
  let named = program.names.size > 0;
  function add(part: Part | string, at: number) {
    if (typeof part === "string") {
      literal += part.length;
      chargeEngineSteps(WORK_UNITS.listElement);
      texts.push(part);
    }
    const key = typeof part === "string" ? TEXT : part;
    let indexes = positionsByPart.get(key);
    if (!indexes) {
      chargeEngineSteps(WORK_UNITS.record);
      positionsByPart.set(key, (indexes = []));
    }
    chargeEngineSteps(WORK_UNITS.listElement);
    indexes.push(at);
  }
  function slice(text: string, start: number, end = text.length) {
    chargeEngineSteps(end - start);
    return text.slice(start, end);
  }
  for (let at = 0; at < template.length;) {
    chargeEngineSteps(WORK_UNITS.templateUnit);
    const dollar = template.indexOf("$", at);
    if (dollar < 0 || dollar === template.length - 1) {
      add(slice(template, at), at);
      break;
    }
    if (dollar > at) add(slice(template, at, dollar), at);
    at = dollar + 2;
    const next = template[dollar + 1]!;
    if (next === "$") add("$", dollar);
    else if (next === "&") {
      match++;
      add(0, dollar);
    } else if (next === "`") {
      before++;
      add(BEFORE, dollar);
    } else if (next === "'") {
      after++;
      add(AFTER, dollar);
    } else if (next === "<" && named) {
      const close = template.indexOf(">", at);
      if (close < 0) {
        named = false;
        add("$<", dollar);
      } else {
        captureReferences++;
        const groups = program.names.get(slice(template, at, close));
        if (groups) add(groups, dollar);
        at = close + 1;
      }
    } else if (digit(next)) {
      let group = Number(next);
      if (digit(template[at])) {
        const pair = 10 * group + Number(template[at]);
        if (pair <= program.captures) {
          group = pair;
          at++;
        }
      }
      if (group > 0 && group <= program.captures) {
        captureReferences++;
        add(group, dollar);
      } else add(slice(template, dollar, at), dollar);
    } else {
      at--;
      add("$", dollar);
    }
  }
  function expand(input: string, bounds: readonly number[]) {
    const cursors = [];
    for (const [part, indexes] of positionsByPart) {
      chargeEngineSteps(WORK_UNITS.listElement);
      let text = "";
      if (part !== TEXT) {
        if (part === BEFORE) text = slice(input, 0, bounds[0]);
        else if (part === AFTER) text = slice(input, bounds[1]!);
        else {
          const group =
            typeof part === "number"
              ? part
              : part.find((index) => (bounds[2 * index] ?? -1) >= 0);
          if (group === undefined) continue;
          const start = bounds[2 * group] ?? -1;
          if (start < 0) continue;
          text = slice(input, start, bounds[2 * group + 1]);
        }
        if (text === "") continue;
      }
      chargeEngineSteps(WORK_UNITS.listElement);
      cursors.push({ indexes, text, at: 0 });
    }
    let out = "";
    while (cursors.length > 0) {
      chargeEngineSteps(cursors.length * WORK_UNITS.templateUnit);
      let next = 0;
      for (let i = 1; i < cursors.length; i++) {
        const a = cursors[i]!;
        const b = cursors[next]!;
        if (a.indexes[a.at]! < b.indexes[b.at]!) next = i;
      }
      const cursor = cursors[next]!;
      const value = cursor.text === "" ? texts[cursor.at]! : cursor.text;
      chargeEngineSteps(value.length);
      out += value;
      if (++cursor.at === cursor.indexes.length) {
        chargeEngineSteps(cursors.length);
        cursors.splice(next, 1);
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
