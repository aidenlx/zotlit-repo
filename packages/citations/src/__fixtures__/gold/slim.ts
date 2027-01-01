import type { CitationEngineApi } from "#obsidian/citation-engine/engine.ts";
import type { Inlines } from "#worker/citation-engine/ast.ts";
import { Effect } from "effect";

import type { GoldCase } from "./cases.ts";

import { withDefaultLocale } from "#core/pandoc/csl-style.ts";
import { prepareItems } from "#core/pandoc/prepare-items.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";

function writtenCitations({ citations }: GoldCase) {
  return scanNote(citations.map(({ note }) => note).join("\n\n")).citations.map(
    ({ pandoc }) => pandoc,
  );
}

function plainText(nodes: Inlines, notes: string[] = []): string {
  const text = nodes
    .map((node): string => {
      switch (node.t) {
        case "Str":
          return node.c;
        case "Space":
        case "SoftBreak":
        case "LineBreak":
          return " ";
        case "Code":
        case "Math":
          return node.c[1];
        case "RawInline":
          return "";
        case "Quoted": {
          const inner = plainText(node.c[1], notes);
          return node.c[0].t === "SingleQuote" ? `‘${inner}’` : `“${inner}”`;
        }
        case "Cite":
        case "Link":
        case "Image":
          return plainText(node.c[1], notes);
        case "Span": {
          const content = plainText(node.c[1], notes);
          return node.c[0][1].includes("csl-block") ? ` ${content} ` : content;
        }
        case "Note":
          for (const block of node.c) {
            if (block.t === "Para" || block.t === "Plain")
              notes.push(plainText(block.c));
          }
          return "";
        default:
          return plainText(node.c, notes);
      }
    })
    .join("");
  return notes.length > 0 ? notes.join(" ") : text;
}

export async function renderSlim(
  engine: CitationEngineApi<never>,
  example: GoldCase,
  xml: string,
) {
  const { items, locale, target } = example;
  const request = {
    items: prepareItems(items, xml),
    style: { kind: "xml" as const, xml: withDefaultLocale(xml, locale) },
  };
  const lines: string[] = [];
  if (target.kind !== "entry") {
    const rendered = await Effect.runPromise(
      engine.citations({ ...request, citations: writtenCitations(example) }),
    );
    if (target.kind === "citation")
      return [plainText(rendered[target.index]!.content)];
    for (const citation of rendered) lines.push(plainText(citation.content));
  }
  const entries = await Effect.runPromise(engine.bibliography(request));
  if (target.kind === "entry") {
    const entry = entries.find(({ id }) => id === target.id);
    if (!entry) throw new Error(`No bibliography entry for ${target.id}`);
    return [plainText(entry.content)];
  }
  return [...lines, ...entries.map(({ content }) => plainText(content))];
}
