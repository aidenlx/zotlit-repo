import type { Typed } from "./emit.ts";
import type { Loc } from "./locator.ts";
import type { Request } from "./session.ts";
import { SECRET_PREFIX } from "./walk-mode.ts";
import { parseZoteroRequest } from "./zotero-request.ts";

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

function typed(
  argv: readonly string[],
  at: number,
  env: Readonly<Record<string, string | undefined>>,
): { text: Typed; value?: string } {
  if (argv[at] !== "--secret")
    return { text: need(argv[at], "the text to type") };
  const name = need(
    argv[at + 1],
    "the name of the environment variable that holds the secret",
  );
  if (!name.startsWith(SECRET_PREFIX))
    throw new Error(
      `Name the secret ${SECRET_PREFIX}…, such as ${SECRET_PREFIX}ZOTERO_KEY: pnpm e2e passes only those variables to a journey`,
    );
  const value = env[name];
  if (value === undefined)
    throw new Error(`Set ${name} in the environment of mise run walk`);
  return { text: { secret: name }, value };
}

export function parseRequest(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>> = {},
): Request {
  const [verb, first] = argv;
  if (verb === "zotero") return parseZoteroRequest(argv.slice(1), env);
  if (verb !== undefined && verb in LOC_VERBS)
    return {
      verb: LOC_VERBS[verb as keyof typeof LOC_VERBS],
      loc: parseLoc(first),
    };
  switch (verb) {
    case "fill":
      return { verb, loc: parseLoc(first), ...typed(argv, 2, env) };
    case "type":
      return { verb, ...typed(argv, 1, env) };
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
