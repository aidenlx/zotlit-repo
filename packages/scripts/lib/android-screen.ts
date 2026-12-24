import { setTimeout as delay } from "node:timers/promises";

import { regex } from "@zotlit/config/regex";

const DUMP_TRIES = 5;

export interface ScreenElement {
  name: string;
  /** False for the content of a WebView. */
  native: boolean;
  /** In pixels of the screen. */
  box: readonly [left: number, top: number, right: number, bottom: number];
}

const TAG = regex(
  "<node (?<attributes>[^>]*?)(?<empty>/?)>|(?<end></node>)",
  "g",
);
const ATTRIBUTE = regex('(?<key>[a-z-]+)="(?<value>[^"]*)"', "g");
const ENTITY = regex("&(?:#(?<code>\\d+)|(?<name>lt|gt|quot|apos|amp));", "g");
const ENTITIES: Record<string, string> = {
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  amp: "&",
};

const decode = (text: string) =>
  text.replaceAll(ENTITY, (whole, code?: string, name?: string) =>
    code === undefined
      ? (ENTITIES[name ?? ""] ?? whole)
      : String.fromCodePoint(Number(code)),
  );

/** The named elements of a uiautomator dump, those of the front window first. */
export function screenElements(dump: string): ScreenElement[] {
  const elements: ScreenElement[] = [];
  const inWebView: boolean[] = [];
  for (const tag of dump.matchAll(TAG)) {
    const { attributes: source, empty, end } = tag.groups!;
    if (end !== undefined) {
      inWebView.pop();
      continue;
    }
    const attributes = new Map(
      Array.from(source!.matchAll(ATTRIBUTE), ({ groups }) => [
        groups!.key!,
        decode(groups!.value!),
      ]),
    );
    const native =
      inWebView.at(-1) !== true &&
      attributes.get("class") !== "android.webkit.WebView";
    if (empty === "") inWebView.push(!native);
    const name = (
      attributes.get("text") ||
      attributes.get("content-desc") ||
      ""
    ).trim();
    const [left = 0, top = 0, right = 0, bottom = 0] = (
      attributes.get("bounds")?.match(/\d+/g) ?? []
    ).map(Number);
    const box = [left, top, right, bottom] as const;
    // A popup is a window of the dump, and also a child of the window that opened it.
    const listed = elements.some(
      (each) => each.name === name && each.box.join() === box.join(),
    );
    if (name !== "" && right > left && bottom > top && !listed)
      elements.push({ name, native, box });
  }
  return elements;
}

export async function readAndroidScreen(
  adb: (args: string[]) => Promise<string>,
): Promise<ScreenElement[]> {
  let answer = "";
  for (let tries = 0; tries < DUMP_TRIES; tries++) {
    // uiautomator gives no elements while the screen moves.
    if (tries > 0) await delay(500);
    // Without --windows, the dump has only the active window: a native menu is a window of its own.
    answer = await adb([
      "exec-out",
      "uiautomator",
      "dump",
      "--windows",
      "/dev/tty",
    ]);
    const elements = screenElements(answer);
    if (elements.length > 0) return elements;
  }
  throw new Error(`uiautomator gave no elements: ${answer.slice(0, 200)}`);
}

export function middleOf({ box }: ScreenElement): { x: number; y: number } {
  const [left, top, right, bottom] = box;
  return {
    x: Math.round((left + right) / 2),
    y: Math.round((top + bottom) / 2),
  };
}
