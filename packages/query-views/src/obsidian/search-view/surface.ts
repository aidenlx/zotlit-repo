import type { PageText } from "#core/search-view/hits.ts";
import type { Ask, AskInput, Hit, Paper } from "#core/search-view/model.ts";
import type { SearchCompletion } from "#obsidian/search-input/use-completion.ts";
import type * as Atom from "effect/reactivity/Atom";

import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";
import { cn } from "@zotlit/obsidian-kit/utils.ts";

import type { CitingReads } from "./citing-reads.ts";
import type { SearchRunner } from "./runner.ts";

/** What the rows of a Search View ask of the view that holds them. */
export interface SearchSurface {
  readonly runner: SearchRunner;
  readonly citing: CitingReads;
  readonly completion: SearchCompletion;
  readonly asked: Atom.Atom<Ask>;
  readonly pdfTexts: Atom.Atom<PdfTextState | null>;
  change(change: Partial<AskInput>): void;
  openHit(paper: Paper, hit: Hit, event: MouseEvent): void;
  openPage(page: PageText, event: MouseEvent): void;
  openPaper(paper: Paper, event: MouseEvent): void;
  paperMenu(paper: Paper, trigger: HTMLElement, event: MouseEvent | null): void;
  paperHref(paper: Paper): string | null;
  hitHref(paper: Paper, hit: Hit): string | null;
  pageHref(page: PageText): string | null;
  openSetting(row: string): void;
  focusSearch(): void;
}

/** A bare link, button or heading that takes its whole look from utilities: style.css reverts Obsidian's own rules for it. */
export const PLAIN = cn("zt-search-plain");

/** outline-none sets the outline style to none, and outline-2 reads that style, so the ring of a keyboard focus sets its style again. */
export const FOCUS = cn(
  "zt:outline-none zt:focus-visible:outline-2 zt:focus-visible:outline-solid zt:focus-visible:-outline-offset-2 zt:focus-visible:outline-(--text-accent)",
);
