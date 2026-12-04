import type { CitationIndex } from "#obsidian/citation-index/service.ts";
import { Cause, Effect } from "effect";
import type { TFile } from "obsidian";

import type { EffectBridge } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { recover } from "@zotlit/plugin-kernel/effect-cause.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { isSearchGuidance } from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";
import type { SearchRow } from "@zotlit/plugin-services/obsidian/item-lookup/guidance.ts";

export async function readCitedItems(
  {
    citationIndex: index,
    bridge,
  }: {
    citationIndex: Pick<CitationIndex["Service"], "citedItems">;
    bridge: Pick<EffectBridge, "runPromise">;
  },
  file: TFile | null,
  signal: AbortSignal,
): Promise<readonly string[]> {
  if (!file) return [];
  const unavailable = (reason: "aborted" | "failed", error?: unknown) =>
    Effect.logDebug(
      "Document citations unavailable; searching without cited Items",
    ).pipe(
      Effect.annotateLogs({
        reason,
        ...(reason === "failed" ? { error } : {}),
      }),
      withLogCategory("views", "citation-suggest"),
    );
  const empty: readonly string[] = [];
  try {
    return await bridge.runPromise(
      index.citedItems(file).pipe(
        recover((cause) => {
          const error = Cause.squash(cause);
          return unavailable(
            "failed",
            Cause.isUnknownError(error) ? error.cause : error,
          );
        }, Effect.succeed(empty)),
        Effect.onInterrupt(() =>
          signal.aborted ? unavailable("aborted") : Effect.void,
        ),
      ),
      { signal },
    );
  } catch {
    return empty;
  }
}

export function markCited<T extends SearchRow>(
  rows: readonly T[],
  cited: readonly string[],
): T[] {
  if (cited.length === 0) return [...rows];
  const keys = new Set(cited);
  return rows.map((row) =>
    !isSearchGuidance(row) && keys.has(row.item.indexedKey) && !row.cited
      ? { ...row, cited: true }
      : row,
  );
}

export class CitedItemsAnswer {
  cited: readonly string[] = [];
  #moved = false;
  #controller?: AbortController;

  start(
    deps: Parameters<typeof readCitedItems>[0],
    file: TFile | null,
    arrived: (untouched: boolean) => void,
  ): Promise<void> {
    this.stop();
    const controller = new AbortController();
    this.#controller = controller;
    this.cited = [];
    this.#moved = false;
    return readCitedItems(deps, file, controller.signal).then((cited) => {
      if (controller.signal.aborted || cited.length === 0) return;
      this.cited = cited;
      arrived(!this.#moved);
    });
  }

  markShown<T extends SearchRow>(view: {
    values: T[] | null;
    renderSuggestions(): void;
  }): void {
    const { values } = view;
    if (!values) return;
    const marked = markCited(values, this.cited);
    if (marked.every((row, index) => row === values[index])) return;
    values.splice(0, values.length, ...marked);
    view.renderSuggestions();
  }

  selectionChanged(evt: MouseEvent | KeyboardEvent | null): void {
    if (evt) this.#moved = true;
  }

  stop(): void {
    this.#controller?.abort();
  }
}
