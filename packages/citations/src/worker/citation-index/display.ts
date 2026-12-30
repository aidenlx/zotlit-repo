import { regex } from "@zotlit/config/regex";
export const MARKDOWN_ESCAPE_OR_REFERENCE = regex(
  "\\\\([!-/:-@\\[-`{-~])|&(?:#(?:[0-9]{1,7}|x[0-9a-f]{1,6})|[a-z0-9]{1,31});",
  "gi",
);
export function autolinkText(text: string) {
  return text.replaceAll(
    /<(?:[a-z][a-z0-9+.-]*:[^<>\s]+|[^<>\s@]+@[^<>\s@]+)>/gi,
    (link) => ` ${link.slice(1, -1)} `,
  );
}

export function normalize(text: string) {
  return text
    .replaceAll(/\s/g, "")
    .replaceAll(/[“”]/g, '"')
    .replaceAll(/[‘’]/g, "'")
    .replaceAll("–", "--")
    .replaceAll("—", "---")
    .replaceAll("…", "...");
}

export class VisibleMarkers {
  readonly #body: number[] = [];
  readonly #notes: number[] = [];
  positions(note: boolean) {
    return note ? this.#notes : this.#body;
  }
  append(text: string, note: boolean, offset = 0) {
    const positions = this.positions(note);
    for (let at = text.indexOf("@"); at >= 0; at = text.indexOf("@", at + 1))
      positions.push(offset + at);
  }
}
