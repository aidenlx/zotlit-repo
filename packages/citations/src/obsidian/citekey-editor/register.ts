import type { Extension } from "@codemirror/state";
import { Compartment } from "@codemirror/state";
import { Effect, Layer, Option, Stream } from "effect";
import type { TFile } from "obsidian";

import { trackEditors } from "@zotlit/obsidian-kit/editor-decoration.ts";
import {
  Workspace,
  workspaceTrigger,
} from "@zotlit/obsidian-kit/obsidian-workspace.ts";
import { PluginHost } from "@zotlit/obsidian-kit/plugin-host.ts";
import { scopedBridge, valueOr } from "@zotlit/plugin-kernel/effect-bridge.ts";
import { withLogCategory } from "@zotlit/plugin-kernel/effect-log.ts";
import { forkEach } from "@zotlit/plugin-kernel/effect-stream.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { PluginSettings } from "@zotlit/plugin-services/obsidian/settings/service.ts";

import { annotationLinkHoverExtension } from "./annotation-link.ts";
import {
  citekeyDecorationsChanged,
  citekeyEditorExtension,
} from "./extension.ts";
import type { RenderPreview } from "./preview.ts";
import type { CitekeyTreatment } from "./service.ts";
import { CitekeyEditor, citekeyTreatment } from "./service.ts";

import { citationSettings } from "#core/citation-index/settings.ts";
import { AnnotationPopover } from "#obsidian/annotation-popover/service.ts";
import { CitationLookup } from "#obsidian/citation-index/lookup-service.ts";
import { ParsedNote } from "#obsidian/citation-index/parsed-note.ts";
import { CitationIndex } from "#obsidian/citation-index/service.ts";
import { CitationParse } from "#obsidian/citation-parse/service.ts";
import { CitationPopover } from "#obsidian/citation-popover/service.ts";
import { CitationText } from "#obsidian/citation-text/service.ts";
import {
  CITEKEY_HOVER_SOURCE,
  hoverPreferences,
} from "#obsidian/citekey-navigation/index.ts";

export const layerCitekeyEditorExtension = Layer.effectDiscard(
  Effect.gen(function* () {
    const host = yield* PluginHost;
    const workspace = yield* Workspace;
    const editor = yield* CitekeyEditor;
    const settings = yield* PluginSettings;
    const citationText = yield* CitationText;
    const lookup = yield* CitationLookup;
    const citationPopover = yield* CitationPopover;
    const annotationPopover = yield* AnnotationPopover;
    const bridge = yield* scopedBridge;
    const context = yield* Effect.context<never>();
    const run = Effect.runSyncWith(context);

    let treatment: CitekeyTreatment = {
      navigationEnabled: false,
      showFormatted: false,
      active: false,
      annotationCitations: false,
      hover: hoverPreferences(citationSettings.defaults),
    };
    const citekeys = new Compartment();
    const extensions: Extension[] = [citekeys.of([])];
    const parser = yield* CitationParse;
    const index = yield* CitationIndex;
    const renderPreview =
      (file: TFile, note: ParsedNote): RenderPreview =>
      (publish) =>
        bridge.runAndForget(
          citationText.preview(file, note).pipe(
            Effect.map((answer) => {
              if (answer) publish(answer);
            }),
          ),
        );
    const extension = citekeyEditorExtension({
      parse: (text, generation, file) =>
        bridge
          .runPromiseExit(
            Effect.gen(function* () {
              if (file && generation === 1) {
                const saved = yield* index
                  .getCitationDocument(file)
                  .pipe(Effect.option);
                if (saved._tag === "Some" && saved.value.source === text)
                  return { citations: saved.value.citations };
              }
              const reply = yield* parser.parse({
                path: file?.path ?? "",
                text,
                generation,
              });
              return {
                citations: reply.record.citations,
                preview: file
                  ? renderPreview(file, new ParsedNote(text, reply.record))
                  : undefined,
              };
            }).pipe(Effect.orElseSucceed(() => ({ citations: [] }))),
          )
          .then((exit) => valueOr(exit, { citations: [] })),
      workspace: workspaceTrigger(workspace, run),
      open: (citekey, pane) =>
        bridge.runAndForget(editor.openCitekey(citekey, pane)),
      showPopover: Option.map(
        citationPopover,
        ({ show }) =>
          (request) =>
            bridge.runAndForget(show(request)),
      ),
      hoverPreferences: () => treatment.hover,
      hoverNotePath: (citekey, answer) =>
        run(editor.hoverNotePath(citekey, answer)),
      observeLookup: (changed) => run(lookup.observe(changed)),
      navigationEnabled: () => treatment.navigationEnabled,
      showFormatted: () => treatment.showFormatted,
      citationText: (path) => run(citationText.peek(path)),
    });
    const annotationLinkHover = annotationLinkHoverExtension({
      showAnnotation: Option.map(
        annotationPopover,
        ({ show }) =>
          (request) =>
            bridge.runAndForget(show(request)),
      ),
      showCitations: () => treatment.annotationCitations,
      citationText: (path) => run(citationText.peek(path)),
      openItem: (indexedKey, pane) =>
        bridge.runAndForget(editor.openIndexedKey(indexedKey, pane)),
    });

    const editors = trackEditors();
    const decorateAgain = (path?: string, invalidate = false) =>
      Effect.gen(function* () {
        const reached = editors.dispatch(
          citekeyDecorationsChanged.of(invalidate ? "invalidate" : undefined),
          { path },
        );
        yield* Effect.logTrace("Redrawing citation widgets").pipe(
          Effect.annotateLogs({ editors: reached, path }),
        );
      });

    const apply = (next: CitekeyTreatment) =>
      Effect.gen(function* () {
        const previous = treatment;
        treatment = next;
        const activeChanged = next.active !== previous.active;
        const treatmentChanged =
          next.navigationEnabled !== previous.navigationEnabled ||
          next.showFormatted !== previous.showFormatted;
        if (activeChanged) {
          const loaded = next.active ? extension : [];
          extensions[0] = citekeys.of(loaded);
          // The updateOptions of Obsidian skips the editor of an open table cell.
          editors.dispatch(citekeys.reconfigure(loaded));
          yield* Effect.logInfo(
            next.active ? "Citekey editor enabled" : "Citekey editor disabled",
          );
        }
        if (next.annotationCitations !== previous.annotationCitations) {
          yield* decorateAgain();
          yield* Effect.logDebug("Annotation citation treatment changed").pipe(
            Effect.annotateLogs({
              annotationCitations: next.annotationCitations,
            }),
          );
        } else if (!activeChanged && treatmentChanged) {
          yield* decorateAgain();
          yield* Effect.logDebug("Citekey editor treatment changed").pipe(
            Effect.annotateLogs({
              navigationEnabled: next.navigationEnabled,
              showFormatted: next.showFormatted,
            }),
          );
        }
      });

    host.registerHoverLinkSource(CITEKEY_HOVER_SOURCE, {
      display: m.hover_source_citekey(),
      defaultMod: true,
    });
    host.registerEditorExtension(editors.extension);
    host.registerEditorExtension(annotationLinkHover);
    host.registerEditorExtension(extensions);
    yield* Effect.addFinalizer(() =>
      Effect.suspend(() => {
        extensions.length = 0;
        return workspace.updateOptions;
      }),
    );
    yield* forkEach(
      Stream.map(settings.changes, (next) => citekeyTreatment(next)),
      apply,
    );
    yield* forkEach(citationText.events, (event) =>
      event.type === "changed"
        ? decorateAgain(event.path)
        : event.type === "invalidated"
          ? decorateAgain(undefined, true)
          : undefined,
    );
  }).pipe(withLogCategory("citekey-editor")),
);
