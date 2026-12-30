import type {
  Blocks,
  CitationMode as AstCitationMode,
  Inline,
  Inlines,
} from "#worker/citation-engine/ast.ts";
import { Effect } from "effect";

import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";

export interface BibliographyEntry {
  readonly id: string;
  readonly marker: Inlines | undefined;
  readonly content: Inlines;
}

export type CitationMode = "normal" | "author-in-text" | "suppress-author";

export interface CitedWork {
  readonly id: string;
  readonly mode: CitationMode;
}

export interface RenderedCitation {
  readonly content: Inlines;
  readonly citations: readonly CitedWork[];
}

const ENTRY_ID_PREFIX = "ref-";

const LEFT_MARGIN_CLASS = "csl-left-margin";

const CITATION_MODES = {
  NormalCitation: "normal",
  AuthorInText: "author-in-text",
  SuppressAuthor: "suppress-author",
} as const satisfies Record<AstCitationMode["t"], CitationMode>;

export function renderedCitations(blocks: Blocks): RenderedCitation[] {
  return blocks.flatMap((block) =>
    block.t === "Para" || block.t === "Plain"
      ? [{ content: block.c, citations: collectCitations(block.c, []) }]
      : [],
  );
}

function collectCitations(inlines: Inlines, into: CitedWork[]): CitedWork[] {
  for (const inline of inlines) {
    if (inline.t === "Cite") {
      for (const { citationId, citationMode } of inline.c[0]) {
        into.push({ id: citationId, mode: CITATION_MODES[citationMode.t] });
      }
    }
    collectCitations(nestedInlines(inline), into);
  }
  return into;
}

function nestedInlines(inline: Inline): Inlines {
  switch (inline.t) {
    case "Emph":
    case "Underline":
    case "Strong":
    case "Strikeout":
    case "Superscript":
    case "Subscript":
    case "SmallCaps":
      return inline.c;
    case "Quoted":
    case "Cite":
    case "Link":
    case "Image":
    case "Span":
      return inline.c[1];
    case "Note":
      return blockInlines(inline.c);
    default:
      return [];
  }
}

export function bibliographyEntries(blocks: Blocks): BibliographyEntry[] {
  return blocks.flatMap((block) => {
    if (block.t !== "Div") return [];
    const [[id], nested] = block.c;
    if (!id.startsWith(ENTRY_ID_PREFIX)) return bibliographyEntries(nested);
    return {
      id: id.slice(ENTRY_ID_PREFIX.length),
      ...splitEntry(blockInlines(nested)),
    };
  });
}

function splitEntry(
  inlines: Inlines,
): Pick<BibliographyEntry, "marker" | "content"> {
  const [first, ...rest] = inlines;
  if (first?.t !== "Span" || !first.c[0][1].includes(LEFT_MARGIN_CLASS)) {
    return { marker: undefined, content: inlines };
  }
  const marker = dropTrailingSpace(first.c[1]);
  return { marker: marker.length > 0 ? marker : undefined, content: rest };
}

function dropTrailingSpace(inlines: Inlines): Inlines {
  return inlines.at(-1)?.t === "Space" ? inlines.slice(0, -1) : inlines;
}

function blockInlines(blocks: Blocks): Inlines {
  return blocks.flatMap((block) => {
    if (block.t === "Para" || block.t === "Plain") return block.c;
    Effect.runSyncWith(logServices)(
      Effect.logDebug("Dropped a block the engine cannot unwrap").pipe(
        Effect.annotateLogs({
          block: block.t,
        }),
        withLogCategory("pandoc"),
      ),
    );
    return [];
  });
}
