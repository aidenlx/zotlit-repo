import type { Loc } from "./locator.ts";

export type Step =
  | {
      verb: "click" | "doubleClick" | "rightClick" | "hover" | "sees" | "gone";
      loc: Loc;
    }
  | { verb: "fill"; loc: Loc; text: Typed }
  | { verb: "type"; text: Typed }
  | { verb: "press"; chord: string }
  | { verb: "command"; id: string }
  | { verb: "open"; path: string }
  | { verb: "reload" }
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

export type Typed = string | { secret: string };

export type MessageIndex = ReadonlyMap<string, readonly string[]>;

export function indexMessages(messages: Record<string, unknown>): MessageIndex {
  const index = new Map<string, string[]>();
  for (const [id, value] of Object.entries(messages))
    if (
      typeof value === "string" &&
      !value.includes("{") &&
      !id.startsWith("$")
    )
      index.set(value, [...(index.get(value) ?? []), id]);
  return index;
}

function text(value: string, messages: MessageIndex): string {
  const ids = messages.get(value);
  return ids?.length === 1 ? `run.m.${ids[0]}()` : JSON.stringify(value);
}

function typed(value: Typed, messages: MessageIndex): string {
  return typeof value === "string"
    ? text(value, messages)
    : `walk.secret(${JSON.stringify(value.secret)})`;
}

function loc(value: Loc, messages: MessageIndex): string {
  if (typeof value === "string") return JSON.stringify(value);
  const fields = Object.entries(value).map(
    ([key, field]) =>
      `${key}: ${
        typeof field === "string"
          ? text(field, messages)
          : JSON.stringify(field)
      }`,
  );
  return `{ ${fields.join(", ")} }`;
}

export function stepLine(step: Step, messages: MessageIndex): string {
  const args = ["run.vaultId"];
  const zotero = step.verb.startsWith("zotero");
  switch (step.verb) {
    case "fill":
      args.push(loc(step.loc, messages), typed(step.text, messages));
      break;
    case "type":
      args.push(typed(step.text, messages));
      break;
    case "zoteroType":
      args.push(JSON.stringify(step.text));
      break;
    case "press":
    case "zoteroPress":
      args.push(JSON.stringify(step.chord));
      break;
    case "command":
      args.push(JSON.stringify(step.id));
      break;
    case "open":
      args.push(JSON.stringify(step.path));
      break;
    case "reload":
      break;
    default:
      args.push(
        loc(step.loc, zotero ? new Map<string, readonly string[]>() : messages),
      );
  }
  return `await walk.${step.verb}(${args.join(", ")});`;
}
