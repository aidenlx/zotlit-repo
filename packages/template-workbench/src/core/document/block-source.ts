import { scalarSource, yamlValue } from "./scalar-source.ts";

/**
 * A note name written as a block scalar. The pane shows the value YAML reads
 * without the line break the header's chomping adds, and a typed text is
 * stored as a block that reads back as that text: the header gains an
 * indentation indicator whenever the text needs one.
 */
interface BlockHeader {
  readonly style: "|" | ">";
  readonly indent: number | undefined;
  readonly chomp: "" | "-" | "+";
  readonly rest: string;
}

function header(stored: string): BlockHeader | null {
  const line = stored.split("\n", 1)[0] ?? "";
  const style = line[0];
  if (style !== "|" && style !== ">") return null;
  let indent: number | undefined;
  let chomp: BlockHeader["chomp"] = "";
  let at = 1;
  for (; at < line.length && at < 3; at++) {
    const char = line[at]!;
    if (char === "-" || char === "+") chomp = char;
    else if (char >= "1" && char <= "9") indent = Number(char);
    else break;
  }
  return { style, indent, chomp, rest: line.slice(at) };
}

function parentIndent(prefix: string): number {
  const lead = prefix.replace(/^(?:\s*-(?=\s))*/, (markers) =>
    " ".repeat(markers.length),
  );
  return lead.length - lead.trimStart().length;
}

export function blockDisplay(stored: string, prefix: string): string {
  const value = yamlValue(stored, prefix);
  if (typeof value !== "string") return stored;
  const chomp = header(stored)?.chomp ?? "-";
  return chomp !== "-" && value.endsWith("\n") ? value.slice(0, -1) : value;
}

export function blockSource(
  shown: string,
  stored: string,
  prefix: string,
): string {
  const found = header(stored);
  if (!found) return scalarSource(shown, "plain");
  const lines = shown.split("\n");
  const firstContent = stored
    .split("\n")
    .slice(1)
    .find((line) => line.trim() !== "");
  const parent = parentIndent(prefix);
  const authored = firstContent
    ? firstContent.length - firstContent.trimStart().length - parent
    : 0;
  const indent = found.indent ?? (authored > 0 && authored < 10 ? authored : 2);
  const spell = (head: string) =>
    head +
    lines
      .map((line) =>
        line === "" && lines.length > 1
          ? "\n"
          : `\n${" ".repeat(parent + indent)}${line}`,
      )
      .join("");
  const heads = [
    stored.split("\n", 1)[0]!,
    `${found.style}${indent}${found.chomp}${found.rest}`,
    `|${indent}${found.chomp}${found.rest}`,
  ];
  const candidates = [...heads.map(spell), ...(shown === "" ? heads : [])];
  return (
    candidates.find((source) => blockDisplay(source, prefix) === shown) ??
    scalarSource(shown, "plain")
  );
}

function offsets(shown: string, stored: string): number[] | null {
  const shownLines = shown.split("\n");
  const storedLines = stored.split("\n");
  if (storedLines.length !== shownLines.length + 1 && shown !== "") return null;
  const result: number[] = [];
  let at = storedLines[0]!.length + 1;
  for (const [index, line] of shownLines.entries()) {
    const spelled = storedLines[index + 1] ?? "";
    if (!spelled.endsWith(line)) return null;
    const start = at + spelled.length - line.length;
    for (let column = 0; column < line.length; column++)
      result.push(start + column);
    result.push(start + line.length);
    at += spelled.length + 1;
  }
  return result;
}

export function blockToSource(
  display: string,
  source: string,
  position: number,
): number {
  const map = offsets(display, source);
  if (!map) return Math.min(position, source.length);
  return Math.min(
    map[Math.min(Math.max(position, 0), display.length)]!,
    source.length,
  );
}

export function blockToDisplay(
  source: string,
  display: string,
  position: number,
): number {
  const map = offsets(display, source);
  if (!map) return Math.min(position, display.length);
  let index = 0;
  while (index < display.length && map[index + 1]! <= position) index++;
  return index;
}
