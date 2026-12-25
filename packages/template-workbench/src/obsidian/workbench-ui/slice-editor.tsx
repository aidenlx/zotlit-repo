import type {
  WorkbenchDocumentController,
  WorkbenchSliceId,
  WorkbenchSliceRange,
} from "#core/document/index.ts";
import type { ResolveStart, SuggestionSource } from "#core/language/index.ts";
import { setDiagnostics } from "@codemirror/lint";
import type { Extension } from "@codemirror/state";
import { Compartment, EditorSelection, EditorState } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { useAtomSet, useAtomValue } from "@effect/atom-react";
import type { ReactNode } from "react";
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { useUniqueId } from "@zotlit/ui";

import { completionFields } from "./completion-fields.ts";
import { useWorkbenchModel } from "./editor.tsx";
import type { WorkbenchInsertTarget } from "./host.tsx";
import { HiddenName, useWorkbenchHost } from "./host.tsx";
import { partialSuggestions } from "./partial-suggestions.ts";
import {
  sourceDiagnostics,
  sourceProblemGutter,
  useSourceDiagnoses,
  useRevealSourceDiagnosis,
} from "./source-diagnostics.tsx";
import { tagDescription } from "./tag-help.ts";
import { underlineOnlyLint } from "./underline-lint.ts";

import { documentRevision } from "#core/document/atoms.ts";
import {
  workbenchSlice,
  sliceOffsets,
  sliceShownText,
  sourceCodec,
} from "#core/document/index.ts";
import { templateHighlighting } from "#core/language/index.ts";
import {
  liquidTemplate,
  etaLanguage,
  etaBody,
  liquidBody,
  templatePairing,
  embeddedTemplates,
  jsonRule,
  embeddedJsonE,
} from "#core/language/index.ts";
import { codePane } from "#obsidian/workbench-ui/editor-extension.ts";

const sliceEditorSliceEditor = lazyClasses(() =>
  cn(
    "markdown-source-view mod-cm6 cm-s-obsidian zt:min-h-0",
    themeHook.templateEditor,
  ),
);

export type { SuggestionSource } from "#core/language/index.ts";

const Visible = createContext(true);

export function SliceEditorVisibility({
  visible,
  children,
}: {
  visible: boolean;
  children?: ReactNode;
}) {
  return <Visible.Provider value={visible}>{children}</Visible.Provider>;
}

export type SliceLanguage = "liquid" | "json-e" | "expression";

export interface SliceReveal extends WorkbenchSliceRange {
  anchor?: number;
  head?: number;
  slice?: WorkbenchSliceId;
  focus?: boolean;
  scrollIntoView?: boolean;
}

export interface SliceEditorProps {
  controller: WorkbenchDocumentController;
  slice: WorkbenchSliceId;
  label: string;
  invalid?: boolean;
  describedBy?: string;
  language?: SliceLanguage;
  singleLine?: boolean;
  extensions?: Extension;
  visible?: boolean;
  reveal?: SliceReveal | null;
  suggest?: SuggestionSource;
  onSelection?: (selection: WorkbenchInsertTarget["range"]) => void;
  onFocus?: () => void;
}

export function SliceEditor({
  controller,
  slice,
  label,
  invalid = false,
  describedBy,
  language = "liquid",
  singleLine = false,
  extensions,
  visible,
  reveal,
  suggest,
  onSelection,
  onFocus,
}: SliceEditorProps) {
  const onScreen = visible ?? useContext(Visible);
  const revision = useAtomValue(documentRevision(controller));
  const diagnoses = useSourceDiagnoses();
  const revealDiagnosis = useRevealSourceDiagnosis();
  const readOnly = controller.readOnly;
  const engine = controller.templateLanguage;
  const adapter = useWorkbenchHost();
  const nameId = useUniqueId();
  const createPartial = useAtomSet(useWorkbenchModel().createPartial(nameId));
  const start: ResolveStart = (create, created) =>
    createPartial({ create, created });
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<EditorView>(null);
  const placedIn = useRef<WorkbenchDocumentController | null>(null);
  const syntaxSlot = useRef(new Compartment());
  const problemGutter = useRef<ReturnType<typeof sourceProblemGutter>>(null);
  const syntax = useMemo(
    () =>
      language === "json-e"
        ? jsonRule
        : slice === "advanced" || language === "expression"
          ? []
          : engine === "eta"
            ? slice === "filename"
              ? etaLanguage
              : etaBody
            : slice === "filename"
              ? liquidTemplate
              : liquidBody,
    [engine, language, slice],
  );
  const report = useRef({
    onSelection,
    revealDiagnosis,
    onFocus,
    suggest,
    adapter,
    start,
    syntax,
    visible: onScreen,
  });
  useLayoutEffect(() => {
    report.current = {
      onSelection,
      revealDiagnosis,
      onFocus,
      suggest,
      adapter,
      start,
      syntax,
      visible: onScreen,
    };
  });

  useEffect(() => {
    problemGutter.current = sourceProblemGutter(
      (id) => report.current.revealDiagnosis?.(id),
      () => m.workbench_problem_show(),
    );
    const read: SuggestionSource = (position) => {
      const sliceRange = controller.sliceRange(slice);
      const local = editor.current
        ? sliceOffsets(
            controller,
            slice,
            editor.current.state.doc.toString(),
          ).toStored(position)
        : position;
      const masterPosition = sliceRange.from + local;
      const region = controller.templateRegions.find(
        (region) =>
          masterPosition >= region.from && masterPosition <= region.to,
      );
      if (!region && language !== "json-e") return null;
      const root = region?.root ?? "note";
      const expression = region?.expression ?? false;
      const supplied = report.current.suggest?.(masterPosition);
      return {
        ...partialSuggestions(controller.dependencies, {
          partials: report.current.adapter.partials,
          start: report.current.start,
        }),
        ...supplied,
        root,
        language: language === "json-e" ? "json-e" : region?.language,
        mode: expression ? "expression" : undefined,
        scope:
          language === "json-e"
            ? undefined
            : controller.sliceCodec(slice) === sourceCodec
              ? {
                  from: region!.from - sliceRange.from,
                  to: region!.to - sliceRange.from,
                }
              : { from: 0, to: sliceShownText(controller, slice).length },
        fields: completionFields(root),
        tagDescription: (name) => tagDescription(name),
        filterDescription: (name) => m.workbench_filter_description({ name }),
      };
    };
    const view = new EditorView({
      state: EditorState.create({
        doc: sliceShownText(controller, slice),
        extensions: [
          EditorState.readOnly.of(readOnly),
          workbenchSlice(controller, slice),
          syntaxSlot.current.of(report.current.syntax),
          ...(language === "expression"
            ? [
                embeddedTemplates((source) => [
                  { from: 0, to: source.length, expression: true },
                ]),
              ]
            : []),
          ...(slice === "advanced"
            ? [
                embeddedTemplates(
                  () =>
                    controller.templateRegions
                      .filter((region) => region.language !== "json-e")
                      .map((region) => ({
                        ...region,
                        body: !region.expression && region.root !== "filename",
                      })),
                  () => controller.sliceRange("note").from,
                ),
              ]
            : []),
          templateHighlighting,
          codePane,
          templatePairing((position) => {
            const config = read(position);
            return config?.language === "json-e" ? null : config;
          }),
          report.current.adapter.editorPopups(read, host.current!),
          ...(language === "json-e" || slice === "advanced"
            ? [
                embeddedJsonE((source) =>
                  language === "json-e"
                    ? [{ from: 0, to: source.length }]
                    : controller.templateRegions
                        .filter(
                          (region) =>
                            region.language === "json-e" &&
                            region.from >= controller.sliceRange(slice).from &&
                            region.to <= controller.sliceRange(slice).to,
                        )
                        .map((region) => ({
                          from: region.from - controller.sliceRange(slice).from,
                          to: region.to - controller.sliceRange(slice).from,
                        })),
                ),
              ]
            : []),
          ...(singleLine
            ? [
                EditorState.transactionFilter.of((transaction) =>
                  transaction.newDoc.lines > 1 ? [] : transaction,
                ),
              ]
            : []),
          EditorView.lineWrapping,
          underlineOnlyLint,
          problemGutter.current.extension,
          ...(slice === "advanced" ? [lineNumbers()] : []),
          EditorView.contentAttributes.of({ "aria-labelledby": nameId }),
          extensions ?? [],
          EditorView.updateListener.of((update) => {
            if (!update.selectionSet && !update.focusChanged) return;
            if (update.focusChanged && update.view.hasFocus) {
              placedIn.current = controller;
              report.current.onFocus?.();
            }
            if (!report.current.visible) return;
            const { from } = controller.sliceRange(slice);
            report.current.onSelection?.(
              sliceSelection(update.view, {
                sliceFrom: from,
                toStored: sliceOffsets(
                  controller,
                  slice,
                  update.view.state.doc.toString(),
                ).toStored,
                placed: placedIn.current === controller,
              }),
            );
          }),
        ],
      }),
      parent: host.current!,
    });
    editor.current = view;
    return () => {
      editor.current = null;
      problemGutter.current = null;
      view.destroy();
    };
  }, [controller, slice, nameId, language, singleLine, extensions, readOnly]);

  useEffect(() => {
    const view = editor.current;
    if (!view || !onScreen) return;
    report.current.onSelection?.(
      sliceSelection(view, {
        sliceFrom: controller.sliceRange(slice).from,
        toStored: sliceOffsets(controller, slice, view.state.doc.toString())
          .toStored,
        placed: placedIn.current === controller,
      }),
    );
  }, [controller, slice, language, onScreen]);

  useEffect(() => {
    const view = editor.current;
    if (!view) return;
    const diagnostics = sourceDiagnostics({
      controller,
      slice,
      source: view.state.doc.toString(),
      diagnoses,
      json: language === "json-e",
    });
    view.dispatch(setDiagnostics(view.state, diagnostics));
    view.dispatch({
      effects: problemGutter.current!.show(diagnostics.length > 0),
    });
    view.contentDOM.setAttribute(
      "aria-invalid",
      String(invalid || diagnostics.length > 0),
    );
    if (describedBy)
      view.contentDOM.setAttribute("aria-describedby", describedBy);
    else view.contentDOM.removeAttribute("aria-describedby");
  }, [
    controller,
    slice,
    revision,
    diagnoses,
    language,
    invalid,
    describedBy,
    extensions,
    readOnly,
    singleLine,
  ]);

  useEffect(() => {
    editor.current?.dispatch({
      effects: syntaxSlot.current.reconfigure(syntax),
    });
  }, [syntax]);

  useEffect(() => {
    const view = editor.current;
    if (
      !view ||
      !onScreen ||
      !reveal ||
      (reveal.slice && reveal.slice !== slice)
    )
      return;
    const { from } = controller.sliceRange(slice);
    const inSlice = (offset: number) => {
      const local = Math.min(
        Math.max(offset - from, 0),
        controller.sliceText(slice).length,
      );
      return sliceOffsets(controller, slice, view.state.doc.toString()).toShown(
        local,
      );
    };
    view.dispatch({
      selection: EditorSelection.range(
        inSlice(reveal.anchor ?? reveal.from),
        inSlice(reveal.head ?? reveal.to),
      ),
      scrollIntoView: reveal.scrollIntoView ?? true,
    });
    if (reveal.focus !== false) view.focus();
  }, [controller, slice, reveal, language, onScreen]);

  return (
    <div data-part="slice-editor" className={sliceEditorSliceEditor()}>
      <HiddenName id={nameId}>{label}</HiddenName>
      <div
        ref={host}
        data-workbench-scroll={slice}
        dir="ltr"
        data-part="slice-scroll"
        className="zt:min-h-0 zt:overflow-auto"
      />
    </div>
  );
}

function sliceSelection(
  view: EditorView,
  {
    sliceFrom,
    toStored,
    placed,
  }: {
    readonly sliceFrom: number;
    readonly toStored: (position: number) => number;
    readonly placed: boolean;
  },
): WorkbenchInsertTarget["range"] {
  const { main } = view.state.selection;
  const map = (position: number) => sliceFrom + toStored(position);
  return {
    from: map(main.from),
    to: map(main.to),
    ...(main.anchor > main.head
      ? { anchor: map(main.anchor), head: map(main.head) }
      : {}),
    ...(placed ? { placed: true } : {}),
  };
}
