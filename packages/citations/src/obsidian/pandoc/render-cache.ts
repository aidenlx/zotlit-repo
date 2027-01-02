import type { CitationGroup } from "#core/pandoc/citations.ts";
import type {
  BibliographyEntry,
  RenderedCitation,
} from "#core/pandoc/rendered.ts";
import type { Effect } from "effect";
import { Context, Stream } from "effect";

import type { CslItemData } from "@zotlit/db";
import type { AbortError } from "@zotlit/plugin-kernel/abort-error.ts";
import type { HeldReadFailed } from "@zotlit/plugin-services/core/query-client/service.ts";

import type { EffectivePresentation } from "./document-presentation.ts";

export type RenderReadError = HeldReadFailed | AbortError;

export interface BibliographyRenderState {
  readonly vaultPresentation: EffectivePresentation;
  readonly missingStyle: string | null;
}
export interface RenderPresentation {
  styleId?: string | null;
  locale?: string | null;
}

export interface NoteRenderRequest {
  readonly notePath?: string | undefined;
  readonly includeBibliography?: boolean;
  readonly items: readonly CslItemData[];
  readonly citations?: readonly CitationGroup[];
}
export interface NoteRender {
  readonly entryOrder?: readonly string[];
  readonly citations: readonly RenderedCitation[];
  readonly entries: readonly BibliographyEntry[];
  readonly hasEntryMarkers: boolean;
}

export class BibliographyRender extends Context.Service<
  BibliographyRender,
  {
    readonly state: Effect.Effect<BibliographyRenderState>;
    readonly changes: Stream.Stream<BibliographyRenderState>;
    readonly invalidated: Stream.Stream<void>;
    styleAvailable(presentation: RenderPresentation): Effect.Effect<boolean>;
    read(
      request: NoteRenderRequest,
      options?: ReadOptions,
    ): Effect.Effect<NoteRender | null, RenderReadError>;
  }
>()("zotlit/pandoc/BibliographyRender") {}

declare module "@zotlit/obsidian-kit/view-atoms.ts" {
  interface ViewServiceRegistry {
    BibliographyRender: BibliographyRender;
  }
}

export interface ReadOptions {
  preview?: boolean;
  presentation?: RenderPresentation;
}

export function missingStyleChanges(
  changes: Stream.Stream<BibliographyRenderState>,
): Stream.Stream<string> {
  return changes.pipe(
    Stream.map((state) => state.missingStyle),
    Stream.changes,
    Stream.filter((style): style is string => style !== null),
  );
}
