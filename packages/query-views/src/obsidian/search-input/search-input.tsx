import type { Keys, SearchFault } from "#core/search-input/fault.ts";
import type { SearchReading, StatusLine } from "#core/search-input/field.ts";
import type { Fold } from "#core/search-input/fold.ts";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, placeholder as placeholderText } from "@codemirror/view";
import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { IconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { keyboardHeight } from "@zotlit/obsidian-kit/keyboard-height.ts";
import { observeResize } from "@zotlit/obsidian-kit/observe-resize.ts";
import { Platform } from "@zotlit/obsidian-kit/platform.ts";
import { cn, lazyClasses } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { hostedEditor } from "@zotlit/template-workbench/obsidian/workbench-ui/editor-extension.ts";
import { useUniqueId } from "@zotlit/ui";

import { CompletionPopup, popupRole } from "./completion-popup.tsx";
import {
  clearText,
  openCompletion,
  hideParts,
  replaceText,
  searchFieldExtension,
  setAnswerMarks,
  skipOnChange,
} from "./field-extension.ts";
import { measureFold } from "./fold-layout.ts";
import type { SearchCompletion } from "./use-completion.ts";
import { useCompletion } from "./use-completion.ts";

import { faultView } from "#core/search-input/fault.ts";
import { lineText, searchField } from "#core/search-input/field.ts";
import { hasUnfinishedValue } from "#core/search-input/popup.ts";
import { PHONE_TAP } from "#obsidian/phone-tap.ts";

const FOCUS_RING = 4;

function coveredTop(el: HTMLElement): number {
  const content = el.closest(".view-content");
  const header = content?.parentElement?.querySelector(":scope > .view-header");
  if (!content || !header) return 0;
  const covered =
    header.getBoundingClientRect().bottom - content.getBoundingClientRect().top;
  return Math.max(covered + FOCUS_RING, 0);
}

export interface SearchInputProps {
  value: string;
  onChange: (text: string, caret: number) => void;
  onSubmit?: (text: string) => void;
  reading: SearchReading | null;
  fault: SearchFault | null;
  label: string;
  placeholder?: string;
  /** The first line under the field, so that the lines that come and go with the text do not move it. */
  note?: string | undefined;
  /** The view shows a line under the field, which the popup leaves in sight while the field is empty. */
  lineBelow?: boolean;
  trailing?: ReactNode;
  completion?: SearchCompletion;
  /** Called with true while the value at the caret is unfinished, and with false after it. */
  onUnfinishedValue?: (unfinished: boolean) => void;
}

const box = lazyClasses(() =>
  cn(
    "zt:flex zt:min-h-(--input-height) zt:w-full zt:min-w-0 zt:cursor-text zt:border-(length:--input-border-width) zt:border-solid zt:border-(--background-modifier-border) zt:bg-(--background-modifier-form-field) zt:shadow-(--input-shadow)",
    "zt:rounded-[calc(min(var(--search-input-radius),var(--input-height)/2))] zt:ps-[calc(var(--search-icon-size)*2-2px)] zt:pe-2 zt:data-has-text:pe-7 zt:[.is-phone_&]:data-has-text:pe-(--touch-size-s)",
    "zt:text-sm zt:[.is-phone_&]:text-base",
    "zt:hover:border-(--background-modifier-border-hover) zt:hover:bg-(--background-modifier-form-field-hover) zt:focus-within:border-(--background-modifier-border-focus) zt:focus-within:shadow-focus",
    "zt:[&_.cm-editor]:w-full zt:[&_.cm-editor]:min-w-0 zt:[&_.cm-scroller]:max-h-[calc(5*var(--zt-search-line)+2*var(--zt-search-pad))] zt:[&_.cm-scroller]:overflow-y-auto zt:[&_.cm-scroller]:overscroll-contain zt:data-folded:[&_.cm-scroller]:max-h-[calc(2*var(--zt-search-line)+var(--zt-search-pad))] zt:data-folded:[&_.cm-scroller]:overflow-hidden",
  ),
);

const fieldTheme = EditorView.theme({
  "&": { backgroundColor: "transparent" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "inherit",
    lineHeight: "var(--zt-search-line)",
    overflowX: "hidden",
  },
  ".cm-content": {
    padding: "var(--zt-search-pad) 0",
    caretColor: "var(--text-normal)",
  },
  ".cm-line": { padding: "0" },
  ".cm-placeholder": {
    color: "var(--text-muted)",
    display: "inline-block",
    maxWidth: "100%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    verticalAlign: "top",
  },
});

const LINE_CLASSES = lazyClasses(
  (): { readonly [Kind in StatusLine["kind"]]: string } => ({
    fault: cn("zt:text-error-text"),
    unknown: cn("zt:text-error-text"),
    "unknown-more": cn("zt:text-error-text"),
    hint: "",
    syntax: "",
    citations: "",
    unread: "",
    reading: "",
  }),
);

interface PopupIds {
  readonly popup: string;
  readonly kind: "listbox" | "tree" | null;
  readonly active: string | null;
}

const popupAttributes = ({ popup, kind, active }: PopupIds) => ({
  role: "combobox",
  "aria-autocomplete": "list",
  "aria-haspopup": kind ?? "listbox",
  "aria-expanded": String(kind !== null),
  ...(kind !== null && { "aria-controls": popup }),
  ...(active !== null && { "aria-activedescendant": active }),
});

const contentAttributes = (ids: {
  label: string;
  lines: string;
  invalid: boolean;
  completes: PopupIds | null;
}) =>
  EditorView.contentAttributes.of({
    ...(ids.completes ? popupAttributes(ids.completes) : { role: "searchbox" }),
    "data-search-field": "",
    "aria-labelledby": ids.label,
    "aria-describedby": ids.lines,
    "aria-invalid": String(ids.invalid),
    "aria-multiline": "false",
    enterkeyhint: "search",
    autocapitalize: "off",
    autocorrect: "off",
    spellcheck: "false",
  });

const now = () => performance.now();

type KeyTime =
  | { readonly _tag: "Typed"; readonly at: number }
  | { readonly _tag: "Idle" };

export function SearchInput({
  value,
  onChange,
  onSubmit,
  reading,
  fault,
  label,
  placeholder,
  note,
  lineBelow = false,
  trailing,
  completion,
  onUnfinishedValue,
}: SearchInputProps) {
  const host = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const sign = useRef<HTMLSpanElement>(null);
  const view = useRef<EditorView | null>(null);
  const attributes = useRef(new Compartment());
  const labelId = useUniqueId();
  const linesId = useUniqueId();
  const popupId = useUniqueId();
  const latest = useRef({ value, placeholder, onChange, onSubmit });
  useLayoutEffect(() => {
    latest.current = { value, placeholder, onChange, onSubmit };
  });
  const [focused, setFocused] = useState(false);
  const [fold, setFold] = useState<Fold | null>(null);
  const [keyTime, setKeyTime] = useState<KeyTime>({ _tag: "Idle" });
  const [clock, setClock] = useState(0);
  const [layouts, setLayouts] = useState(0);
  const { open, press, toggle, chooseYears, follow, openBelow } = useCompletion(
    completion,
    view,
    { focused, lineBelow },
  );
  const completes = completion !== undefined;
  const unfinished = open !== null && hasUnfinishedValue(open.popup);
  useLayoutEffect(
    () => onUnfinishedValue?.(unfinished),
    [onUnfinishedValue, unfinished],
  );
  const popupKind = open && popupRole(open.popup.body);
  const activeId =
    open && open.active !== null ? `${popupId}-${open.active}` : null;

  const shownFault = useMemo(() => {
    const keys: Keys =
      keyTime._tag === "Idle"
        ? keyTime
        : { _tag: "Typed", msSinceKey: clock - keyTime.at };
    return faultView(fault, value, { focused, keys });
  }, [fault, value, focused, keyTime, clock]);
  const field = useMemo(
    () => searchField(value, reading, shownFault),
    [value, reading, shownFault],
  );
  const { status } = field;
  const [heldLines, setHeldLines] = useState<readonly StatusLine[]>(
    status._tag === "Shown" ? status.lines : [],
  );
  if (status._tag === "Shown" && status.lines !== heldLines)
    setHeldLines(status.lines);

  useLayoutEffect(() => {
    const ids = {
      label: labelId,
      lines: linesId,
      invalid: false,
      completes: null,
    };
    let sent = latest.current.value;
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: latest.current.value,
        extensions: [
          openCompletion(openBelow),
          searchFieldExtension((text) => {
            setKeyTime({ _tag: "Idle" });
            latest.current.onSubmit?.(text);
          }),
          fieldTheme,
          hostedEditor,
          latest.current.placeholder
            ? placeholderText(latest.current.placeholder)
            : [],
          attributes.current.of(contentAttributes(ids)),
          EditorView.updateListener.of((update) => {
            if (update.focusChanged) setFocused(update.view.hasFocus);
            if (update.docChanged || update.selectionSet || update.focusChanged)
              follow(update);
            if (update.geometryChanged && !update.view.hasFocus)
              setLayouts((count) => count + 1);
            const text = update.state.doc.toString();
            if (update.transactions.some((tr) => tr.annotation(skipOnChange))) {
              sent = text;
              return;
            }
            if (update.docChanged) {
              const at = now();
              setKeyTime({ _tag: "Typed", at });
              setClock(at);
            }
            if (update.view.composing || text === sent) return;
            follow(update);
            sent = text;
            latest.current.onChange(text, update.state.selection.main.head);
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [labelId, linesId, follow, openBelow]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== value)
      replaceText(editor, value);
  }, [value]);

  useLayoutEffect(() => {
    view.current?.dispatch({
      effects: [
        setAnswerMarks.of(field.answerMarks),
        attributes.current.reconfigure(
          contentAttributes({
            label: labelId,
            lines: linesId,
            invalid: field.invalid,
            completes: completes
              ? { popup: popupId, kind: popupKind, active: activeId }
              : null,
          }),
        ),
      ],
    });
  }, [field, labelId, linesId, popupId, completes, popupKind, activeId]);

  useEffect(() => {
    const win = host.current?.win;
    if (shownFault._tag !== "Waiting" || !win) return;
    const timer = win.setTimeout(() => setClock(now()), shownFault.showsIn);
    return () => win.clearTimeout(timer);
  }, [shownFault]);

  // Obsidian makes .app-container shorter by the height of the keyboard.
  useEffect(() => {
    const el = host.current;
    const above = el?.closest(".app-container");
    if (!focused || !el || !above || !Platform.isMobile) return;
    const size = observeResize(el, [above], () => {
      if (keyboardHeight(el.doc) === 0) return;
      el.setCssStyles({ scrollMarginTop: `${coveredTop(el)}px` });
      el.scrollIntoView({ block: "start" });
    });
    return () => size[Symbol.dispose]();
  }, [focused]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || !sign.current) return;
    if (!focused) editor.scrollDOM.scrollTop = 0;
    const next = focused ? null : measureFold(editor, sign.current);
    setFold((last) =>
      JSON.stringify(last) === JSON.stringify(next) ? last : next,
    );
    editor.dispatch({ effects: hideParts.of(next?.hidden ?? []) });
  }, [focused, value, layouts]);

  const folded = fold !== null;
  return (
    <div className="zt:flex zt:min-w-0 zt:flex-col">
      <div
        ref={row}
        className="zt:relative zt:flex zt:min-w-0 zt:items-start zt:gap-1"
      >
        <div className="zt:relative zt:min-w-0 zt:grow zt:[--zt-search-line:20px] zt:[--zt-search-pad:calc((var(--input-height)-2*var(--input-border-width)-var(--zt-search-line))/2)] zt:[.is-phone_&]:[--zt-search-line:24px]">
          <Icon
            name="search"
            size="var(--search-icon-size)"
            className="zt:pointer-events-none zt:absolute zt:start-2 zt:top-[calc((var(--input-height)-var(--search-icon-size))/2)] zt:text-(--search-icon-color)"
          />
          <div
            ref={host}
            className={box()}
            data-has-text={value === "" ? undefined : ""}
            data-folded={folded ? "" : undefined}
            onMouseDown={(event) => {
              if (event.target !== event.currentTarget) return;
              event.preventDefault();
              view.current?.focus();
            }}
          />
          <span
            ref={sign}
            aria-hidden="true"
            data-shown={folded ? "" : undefined}
            className="zt:pointer-events-none zt:invisible zt:absolute zt:end-[calc(var(--input-border-width)+4px+min(var(--search-input-radius),var(--input-height)/2)/2)] zt:top-[calc(var(--input-border-width)+var(--zt-search-pad)+var(--zt-search-line))] zt:flex zt:h-(--zt-search-line) zt:items-center zt:bg-linear-to-r zt:from-transparent zt:to-(--background-modifier-form-field) zt:to-20% zt:ps-5 zt:pe-1.5 zt:text-xs zt:whitespace-nowrap zt:text-(--text-muted) zt:tabular-nums zt:data-shown:visible zt:rtl:bg-linear-to-l"
          >
            {fold?.sign}
          </span>
          {value !== "" && (
            <IconButton
              icon="circle-x"
              size="xs"
              aria-label={m.search_input_clear()}
              className={cn(
                "zt:absolute zt:end-0.5 zt:top-0 zt:min-h-(--input-height) zt:w-7 zt:[.is-phone_&]:w-(--touch-size-s)",
                PHONE_TAP(),
              )}
              onClick={() => {
                const editor = view.current;
                if (!editor) return;
                clearText(editor);
                editor.focus();
              }}
            />
          )}
        </div>
        {trailing}
        {open && (
          <CompletionPopup
            id={popupId}
            fieldRow={row}
            open={open}
            press={press}
            toggle={toggle}
            chooseYears={chooseYears}
          />
        )}
      </div>
      <div
        id={linesId}
        data-stale={status._tag === "Pending" ? "" : undefined}
        className="zt:flex zt:flex-col zt:gap-0.5 zt:ps-[calc(var(--search-icon-size)*2-2px)] zt:pe-2 zt:text-xs zt:leading-snug zt:text-(--text-muted) zt:not-empty:mt-1.5"
      >
        {note !== undefined && <div data-search-note="">{note}</div>}
        {(status._tag === "Shown" ? status.lines : heldLines).map((line) => {
          const text = lineText(line);
          return (
            <div
              key={line.kind + text}
              className={cn(
                "zt:in-data-stale:opacity-50",
                LINE_CLASSES()[line.kind],
              )}
            >
              {text}
            </div>
          );
        })}
      </div>
      <span hidden id={labelId}>
        {label}
      </span>
    </div>
  );
}
