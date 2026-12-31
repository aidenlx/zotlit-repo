import type { DocumentCitations } from "#obsidian/citation-text/present.ts";
import type { PlacementElement } from "./corpus.ts";
import { EditorState } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { Effect, Option } from "effect";
import { editorInfoField, editorLivePreviewField } from "obsidian";

import { elementOf } from "./replay.ts";

import { lookupObservation } from "#__fixtures__/citation-index/citation-lookup.ts";
import { HtmlWidget, completeSyntaxTree } from "#__fixtures__/html-widget.ts";
import { defaults } from "#__fixtures__/settings.ts";
import {
  citekeyEditorExtension,
  pendingScans,
} from "#obsidian/citekey-editor/extension.ts";
import { hoverPreferences } from "#obsidian/citekey-navigation/index.ts";
import { scanNote } from "#worker/citation-index/scan-note.ts";

function recordedWidget(source: string, html: string) {
  const recorded = elementOf(html, []);
  const widget = new HtmlWidget(
    source,
    recorded.classList.contains("cm-embed-block"),
  );
  const letters = (el: HTMLElement) => el.textContent.replaceAll(/\s/g, "");
  if (letters(widget.initDOM()) !== letters(recorded))
    throw new Error(`Obsidian built another element from ${source}`);
  return widget;
}

export const editorWidget = Effect.fnUntraced(function* (
  note: string,
  {
    html,
    range,
  }: Pick<PlacementElement, "html"> &
    Required<Pick<PlacementElement, "range">>,
  citations: DocumentCitations,
) {
  const widget = recordedWidget(note.slice(...range), html);
  const view = yield* Effect.acquireRelease(
    Effect.sync(
      () =>
        new EditorView({
          parent: document.body,
          // The editor draws only the lines near this place.
          scrollTo: EditorView.scrollIntoView(range[0]),
          state: EditorState.create({
            doc: note,
            extensions: [
              editorInfoField,
              editorLivePreviewField,
              EditorView.decorations.of(
                Decoration.set(
                  Decoration.replace({ widget, block: widget.block }).range(
                    ...range,
                  ),
                ),
              ),
              citekeyEditorExtension({
                parse: async (text) => scanNote(text).citations,
                open: () => undefined,
                showPopover: Option.none(),
                hoverPreferences: () => hoverPreferences(defaults),
                hoverNotePath: () => null,
                workspace: { trigger: () => {} },
                observeLookup: (changed) =>
                  lookupObservation(() => citations.lookup, changed),
                navigationEnabled: () => false,
                showFormatted: () => true,
                citationText: () => ({
                  value: citations,
                  status: "fresh",
                  settled: Promise.resolve(citations),
                }),
              }),
            ],
          }),
        }),
    ),
    (view) => Effect.sync(() => view.destroy()),
  );
  completeSyntaxTree(view);
  yield* Effect.promise(() => pendingScans.get(view)!);
  return view.contentDOM.querySelector<HTMLElement>(".cm-html-embed")!;
});
