import type { SearchFault } from "#core/search-input/fault.ts";
import type { SearchReading, StatusLine } from "#core/search-input/field.ts";
import { Compartment, EditorState } from "@codemirror/state";
import { EditorView, placeholder as placeholderText } from "@codemirror/view";
import type { ReactNode } from "react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { IconButton } from "@zotlit/obsidian-kit/components/obsidian/icon-button.tsx";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { hostedEditor } from "@zotlit/template-workbench/obsidian/workbench-ui/editor-extension.ts";
import { useUniqueId } from "@zotlit/ui";

import {
  clearText,
  fromHost,
  hideParts,
  replaceText,
  searchFieldExtension,
  setAnswerMarks,
} from "./field-extension.ts";
import { measureFold } from "./fold-layout.ts";

import { faultView } from "#core/search-input/fault.ts";
import { searchField } from "#core/search-input/field.ts";

export interface SearchInputProps {
  value: string;
  /** Each edit of the person. */
  onChange: (text: string) => void;
  /** Enter outside a composition. */
  onSubmit?: (text: string) => void;
  /** The newest answer of the engine; the field uses it only for its own text. */
  reading: SearchReading | null;
  /** The error of the newest failed answer, with the text of its request. */
  fault: SearchFault | null;
  /** The accessible name of the field. */
  label: string;
  placeholder?: string;
  /** Controls at the end of the search row, such as the settings button of a view. */
  trailing?: ReactNode;
}

const box = cn(
  "zt:flex zt:min-h-(--input-height) zt:w-full zt:min-w-0 zt:cursor-text zt:border-(length:--input-border-width) zt:border-solid zt:border-(--background-modifier-border) zt:bg-(--background-modifier-form-field) zt:shadow-(--input-shadow)",
  "zt:rounded-[calc(min(var(--search-input-radius),var(--input-height)/2))] zt:ps-[calc(var(--search-icon-size)*2-2px)] zt:pe-2 zt:data-has-text:pe-7 zt:[.is-phone_&]:data-has-text:pe-(--touch-size-s)",
  "zt:[--zt-search-line:20px] zt:[--zt-search-pad:calc((var(--input-height)-2*var(--input-border-width)-var(--zt-search-line))/2)] zt:text-sm zt:[.is-phone_&]:text-base zt:[.is-phone_&]:[--zt-search-line:24px]",
  "zt:hover:border-(--background-modifier-border-hover) zt:hover:bg-(--background-modifier-form-field-hover) zt:focus-within:border-(--background-modifier-border-focus) zt:focus-within:shadow-focus",
  "zt:[&_.cm-editor]:w-full zt:[&_.cm-editor]:min-w-0 zt:[&_.cm-scroller]:max-h-[calc(5*var(--zt-search-line)+2*var(--zt-search-pad))] zt:[&_.cm-scroller]:overflow-y-auto zt:[&_.cm-scroller]:overscroll-contain zt:data-folded:[&_.cm-scroller]:max-h-[calc(2*var(--zt-search-line)+var(--zt-search-pad))] zt:data-folded:[&_.cm-scroller]:overflow-hidden",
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
  ".cm-placeholder": { color: "var(--text-faint)" },
});

const LINE_CLASSES: { readonly [Kind in StatusLine["kind"]]: string } = {
  fault: cn("zt:text-(--text-error)"),
  unknown: cn("zt:text-(--text-error)"),
  hint: "",
  reading: "",
};

const contentAttributes = (ids: {
  label: string;
  lines: string;
  invalid: boolean;
}) =>
  EditorView.contentAttributes.of({
    role: "searchbox",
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

interface Keys {
  /** The time of the last key, or -Infinity after Enter. */
  readonly last: number;
  readonly now: number;
}

export function SearchInput({
  value,
  onChange,
  onSubmit,
  reading,
  fault,
  label,
  placeholder,
  trailing,
}: SearchInputProps) {
  const host = useRef<HTMLDivElement>(null);
  const sign = useRef<HTMLSpanElement>(null);
  const view = useRef<EditorView | null>(null);
  const attributes = useRef(new Compartment());
  const labelId = useUniqueId();
  const linesId = useUniqueId();
  const latest = useRef({ value, placeholder, onChange, onSubmit });
  useLayoutEffect(() => {
    latest.current = { value, placeholder, onChange, onSubmit };
  });
  const [focused, setFocused] = useState(false);
  const [folded, setFolded] = useState(false);
  const [keys, setKeys] = useState<Keys>({ last: -Infinity, now: 0 });

  const shownFault = useMemo(
    () => faultView(fault, value, { focused, quietFor: keys.now - keys.last }),
    [fault, value, focused, keys],
  );
  const field = useMemo(
    () => searchField(value, reading, shownFault),
    [value, reading, shownFault],
  );
  const [heldLines, setHeldLines] = useState(field.lines ?? []);
  if (field.lines !== null && field.lines !== heldLines)
    setHeldLines(field.lines);

  useEffect(() => {
    const ids = { label: labelId, lines: linesId, invalid: false };
    let sent = latest.current.value;
    const editor = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: latest.current.value,
        extensions: [
          searchFieldExtension((text) => {
            setKeys({ last: -Infinity, now: now() });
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
            const text = update.state.doc.toString();
            if (update.transactions.some((tr) => tr.annotation(fromHost))) {
              sent = text;
              return;
            }
            if (update.docChanged) {
              const at = now();
              setKeys({ last: at, now: at });
            }
            if (update.view.composing || text === sent) return;
            sent = text;
            latest.current.onChange(text);
          }),
        ],
      }),
    });
    view.current = editor;
    return () => {
      editor.destroy();
      view.current = null;
    };
  }, [labelId, linesId]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (editor && editor.state.doc.toString() !== value)
      replaceText(editor, value);
  }, [value]);

  useLayoutEffect(() => {
    view.current?.dispatch({
      effects: [
        setAnswerMarks.of(field.marks),
        attributes.current.reconfigure(
          contentAttributes({
            label: labelId,
            lines: linesId,
            invalid: field.invalid,
          }),
        ),
      ],
    });
  }, [field, labelId, linesId]);

  useEffect(() => {
    const win = host.current?.win;
    if (shownFault._tag !== "Waiting" || !win) return;
    const timer = win.setTimeout(
      () => setKeys((typed) => ({ ...typed, now: now() })),
      shownFault.showsIn,
    );
    return () => win.clearTimeout(timer);
  }, [shownFault]);

  useLayoutEffect(() => {
    const editor = view.current;
    if (!editor || !sign.current) return;
    const fold = focused ? null : measureFold(editor, sign.current);
    setFolded(fold !== null);
    editor.dispatch({ effects: hideParts.of(fold?.hidden ?? []) });
  }, [focused, value]);

  const stale = field.lines === null;
  return (
    <div className="zt:flex zt:min-w-0 zt:flex-col">
      <div className="zt:flex zt:min-w-0 zt:items-start zt:gap-1">
        <div className="zt:relative zt:min-w-0 zt:grow">
          <Icon
            name="search"
            size="var(--search-icon-size)"
            className="zt:pointer-events-none zt:absolute zt:start-2 zt:top-[calc((var(--input-height)-var(--search-icon-size))/2)] zt:text-(--search-icon-color)"
          />
          <div
            ref={host}
            className={box}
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
            className="zt:pointer-events-none zt:invisible zt:absolute zt:end-[calc(var(--input-border-width)+4px)] zt:top-[calc(var(--input-border-width)+var(--zt-search-pad)+var(--zt-search-line))] zt:flex zt:h-(--zt-search-line) zt:items-center zt:bg-linear-to-r zt:from-transparent zt:to-(--background-modifier-form-field) zt:to-20% zt:ps-5 zt:pe-1.5 zt:text-xs zt:whitespace-nowrap zt:text-(--text-muted) zt:tabular-nums zt:data-shown:visible zt:rtl:bg-linear-to-l"
          />
          {value !== "" && (
            <IconButton
              icon="circle-x"
              size="xs"
              aria-label={m.search_input_clear()}
              className="zt:absolute zt:end-0.5 zt:top-0 zt:h-(--input-height) zt:w-7 zt:[.is-phone_&]:w-(--touch-size-s)"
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
      </div>
      <div
        id={linesId}
        data-stale={stale ? "" : undefined}
        className="zt:flex zt:flex-col zt:gap-0.5 zt:ps-[calc(var(--search-icon-size)*2-2px)] zt:pe-2 zt:text-xs zt:leading-snug zt:text-(--text-muted) zt:not-empty:mt-1.5 zt:data-stale:opacity-50"
      >
        {(field.lines ?? heldLines).map((line) => (
          <div key={line.kind + line.text} className={LINE_CLASSES[line.kind]}>
            {line.text}
          </div>
        ))}
      </div>
      <span hidden id={labelId}>
        {label}
      </span>
    </div>
  );
}
