import { need, parseLoc } from "./args.ts";
import type { Loc } from "./locator.ts";

export type ZoteroWalkRequest =
  | { verb: "zoteroLook"; within?: string }
  | { verb: "zoteroShot"; name: string }
  | {
      verb:
        | "zoteroClick"
        | "zoteroDoubleClick"
        | "zoteroRightClick"
        | "zoteroSees"
        | "zoteroGone";
      loc: Loc;
    }
  | { verb: "zoteroType"; text: string }
  | { verb: "zoteroPress"; chord: string };

const LOC_VERBS = {
  click: "zoteroClick",
  dblclick: "zoteroDoubleClick",
  rightclick: "zoteroRightClick",
  sees: "zoteroSees",
  gone: "zoteroGone",
} as const;

export function parseZoteroRequest(
  argv: readonly string[],
  _env: Readonly<Record<string, string | undefined>> = {},
): ZoteroWalkRequest {
  const [verb, first] = argv;
  if (verb !== undefined && verb in LOC_VERBS)
    return {
      verb: LOC_VERBS[verb as keyof typeof LOC_VERBS],
      loc: parseLoc(first),
    };
  switch (verb) {
    case "look":
      return first === undefined
        ? { verb: "zoteroLook" }
        : { verb: "zoteroLook", within: first };
    case "shot":
      return {
        verb: "zoteroShot",
        name:
          first ?? `zotero-shot-${Temporal.Now.instant().epochMilliseconds}`,
      };
    case "type":
      if (argv.includes("--secret"))
        throw new Error(
          "Zotero type does not accept --secret: Zotero shows the typed text in its window, so the screenshot and the video would show the value. Type a value that is not a secret.",
        );
      return {
        verb: "zoteroType",
        text: need(first, "the text to type"),
      };
    case "press":
      return {
        verb: "zoteroPress",
        chord: need(first, "a key, such as Enter or Ctrl+p"),
      };
    default:
      throw new Error(
        `Unknown Zotero walk command ${String(verb)}. Use look, shot, click, rightclick, dblclick, type, press, sees or gone.`,
      );
  }
}
