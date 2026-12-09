import type { Loc } from "./locator.ts";

export type Step =
  | {
      verb: "click" | "doubleClick" | "rightClick" | "hover" | "sees" | "gone";
      loc: Loc;
    }
  | { verb: "fill"; loc: Loc; text: string }
  | { verb: "type"; text: string }
  | { verb: "press"; chord: string }
  | { verb: "command"; id: string }
  | { verb: "open"; path: string }
  | { verb: "reload" };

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
  switch (step.verb) {
    case "fill":
      args.push(loc(step.loc, messages), text(step.text, messages));
      break;
    case "type":
      args.push(text(step.text, messages));
      break;
    case "press":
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
      args.push(loc(step.loc, messages));
  }
  return `await walk.${step.verb}(${args.join(", ")});`;
}
