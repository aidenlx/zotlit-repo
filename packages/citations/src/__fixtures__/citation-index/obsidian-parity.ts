import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

import { regex } from "@zotlit/config/regex";

import type { NoteScanRecord } from "#worker/citation-index/scan-note.ts";

export interface ObsidianParityCase {
  readonly id: string;
  readonly text: string;
  readonly links: NoteScanRecord["links"];
}

interface Goldens {
  readonly cases: Readonly<
    Record<
      string,
      {
        readonly id: string;
        readonly markdown: string;
        readonly obsidian: {
          readonly compute: {
            readonly links: readonly string[];
            readonly embeds: readonly string[];
          };
        };
      }
    >
  >;
}

export function obsidianParityCases(): readonly ObsidianParityCase[] {
  const file = createRequire(import.meta.url).resolve(
    "@zotlit/remark-obsidian-parity/remark-obsidian/test/parity/goldens/obsidian.json",
  );
  const { cases } = JSON.parse(readFileSync(file, "utf8")) as Goldens;
  return Object.values(cases).map(({ id, markdown, obsidian }) => ({
    id,
    text: markdown,
    links: [
      ...obsidian.compute.links.map((fact) => linkOf(markdown, fact, false)),
      ...obsidian.compute.embeds.map((fact) => linkOf(markdown, fact, true)),
    ].toSorted((a, b) => a.position.start.offset - b.position.start.offset),
  }));
}

const SPAN = regex("@(\\d+):(\\d+)-(\\d+):(\\d+)$", "u");

/** A fact is `<source>=><target>|<display text>@<line>:<column>-<line>:<column>`. */
function linkOf(
  text: string,
  fact: string,
  embedded: boolean,
): NoteScanRecord["links"][number] {
  const span = SPAN.exec(fact);
  if (!span) throw new Error(`No position in the fact ${fact}`);
  const [, startLine, startCol, endLine, endCol] = span;
  const start = at(text, Number(startLine), Number(startCol));
  const end = at(text, Number(endLine), Number(endCol));
  const source = text.slice(start.offset, end.offset);
  const named = fact.slice(0, span.index);
  if (!named.startsWith(`${source}=>`))
    throw new Error(`The fact ${fact} does not name the text at its position`);
  const wikilink = source.endsWith("]]");
  const target = named.slice(source.length + 2);
  return {
    kind: wikilink ? "wikilink" : "link",
    embedded,
    target: target.slice(
      0,
      wikilink ? target.indexOf("|") : target.lastIndexOf("|"),
    ),
    position: { start, end },
  };
}

function at(text: string, line: number, col: number) {
  const before = text.split("\n").slice(0, line);
  return {
    line,
    col,
    offset: before.reduce((sum, { length }) => sum + length + 1, col),
  };
}
