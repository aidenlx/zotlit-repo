import type { Ask, AskInput, Hit, Paper } from "#core/search-view/model.ts";
import type { CitingReads } from "#obsidian/citing-papers/reads.ts";
import type { SearchCompletion } from "#obsidian/search-input/use-completion.ts";
import type * as Atom from "effect/reactivity/Atom";

import type { TargetOpenGesture } from "@zotlit/annotations/obsidian/attachment-open/actions.ts";
import type { PdfTextState } from "@zotlit/annotations/obsidian/pdf-text/service.ts";

import type { CitationReads } from "./citation-reads.ts";
import type { SearchRunner } from "./runner.ts";

/** What the rows of a Search View ask of the view that holds them. */
export interface SearchSurface {
  readonly runner: SearchRunner;
  readonly citing: CitingReads;
  readonly places: CitationReads["places"];
  readonly readers: TargetOpenGesture;
  readonly completion: SearchCompletion;
  readonly asked: Atom.Atom<Ask>;
  readonly pdfTexts: Atom.Atom<PdfTextState | null>;
  change(change: Partial<AskInput>): void;
  openHit(paper: Paper, hit: Hit, event: MouseEvent): void;
  openPaper(paper: Paper, event: MouseEvent): void;
  paperMenu(paper: Paper, trigger: HTMLElement, event: MouseEvent | null): void;
  hitMenu(
    paper: Paper,
    hit: Hit,
    at: { readonly row: HTMLElement; readonly event: MouseEvent | null },
  ): void;
  paperHref(paper: Paper): string | null;
  hitHref(paper: Paper, hit: Hit): string | null;
  readonly openSetting: (row: string) => void;
  focusSearch(): void;
}
