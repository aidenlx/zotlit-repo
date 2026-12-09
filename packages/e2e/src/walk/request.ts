import type { Loc } from "./locator.ts";
import type { Request } from "./session.ts";

const LOC_VERBS = {
  click: "click",
  dblclick: "doubleClick",
  rightclick: "rightClick",
  hover: "hover",
  sees: "sees",
  gone: "gone",
} as const;

function parseLoc(value: string | undefined): Loc {
  if (value === undefined)
    throw new Error("Give a locator: a JSON object or a CSS selector");
  return value.trimStart().startsWith("{") ? (JSON.parse(value) as Loc) : value;
}

function need(value: string | undefined, what: string): string {
  if (value === undefined) throw new Error(`Give ${what}`);
  return value;
}

export function parseRequest(argv: readonly string[]): Request {
  const [verb, first, second] = argv;
  if (verb !== undefined && verb in LOC_VERBS)
    return {
      verb: LOC_VERBS[verb as keyof typeof LOC_VERBS],
      loc: parseLoc(first),
    };
  switch (verb) {
    case "fill":
      return {
        verb,
        loc: parseLoc(first),
        text: need(second, "the text to fill in"),
      };
    case "type":
      return { verb, text: need(first, "the text to type") };
    case "press":
      return { verb, chord: need(first, "a key, such as Enter or Ctrl+p") };
    case "command":
      return { verb, id: need(first, "a command id") };
    case "open":
      return { verb, path: need(first, "a vault path") };
    case "look":
      return first === undefined ? { verb } : { verb, within: first };
    case "shot":
      return {
        verb,
        name: first ?? `shot-${Temporal.Now.instant().epochMilliseconds}`,
      };
    case "eval":
      return { verb, expression: need(first, "a JavaScript expression") };
    case "reload":
    case "drop":
    case "ping":
    case "steps":
    case "stop":
      return { verb };
    default:
      throw new Error(`Unknown walk command ${String(verb)}`);
  }
}
