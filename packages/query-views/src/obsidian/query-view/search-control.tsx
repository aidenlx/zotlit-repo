import { EditorView } from "@codemirror/view";
import type { ReactNode, RefObject } from "react";
import { useLayoutEffect, useMemo, useRef, useState } from "react";

import {
  useAnnotStore,
  useSetFilterQuery,
} from "@zotlit/annotations/obsidian/annot-view/store.ts";
import { SearchInput as FindInput } from "@zotlit/obsidian-kit/components/obsidian/search-input.tsx";
import { cn } from "@zotlit/obsidian-kit/utils.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { composing, useUniqueId } from "@zotlit/ui";

import { datasetSpec } from "./datasets.ts";
import {
  isSearched,
  searchReadingOf,
  searchTextOf,
  useQueryViewState,
} from "./model.ts";
import type { QueryView } from "./view.tsx";

import { searchFault } from "#core/search-input/fault.ts";
import { ToolbarButton } from "#obsidian/query-view/toolbar-button.tsx";
import { SearchInput } from "#obsidian/search-input/search-input.tsx";

export interface FieldBar {
  readonly open: boolean;
  /** A person opened the field or typed in it. A field that opens with the view does not take the focus. */
  readonly asked: boolean;
  readonly buttonRef: RefObject<HTMLButtonElement | null>;
  readonly show: () => void;
  readonly close: () => void;
  readonly escape: () => void;
}

function useFieldBar(
  inUse: boolean,
  { onClose, onEscape }: { onClose: () => void; onEscape?: () => void },
): FieldBar {
  const [shown, setShown] = useState<boolean | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const close = () => {
    // The focus leaves the field first: `onLeave` accepts the text, and after `onClose` it would replace the ending of a text that waits for its answer.
    buttonRef.current?.focus();
    onClose();
    setShown(false);
  };
  return {
    open: shown ?? inUse,
    asked: shown === true,
    buttonRef,
    show: () => setShown(true),
    close,
    escape: () => {
      onEscape?.();
      close();
    },
  };
}

export const useSearchBar = (view: QueryView): FieldBar =>
  useFieldBar(useQueryViewState(view, isSearched), {
    onClose: () => view.closeSearch(),
    onEscape: () => view.dropSearch(),
  });

export function useFindBar(): FieldBar {
  const setQuery = useSetFilterQuery();
  return useFieldBar(false, { onClose: () => setQuery("") });
}

export function SearchButton({
  view,
  bar: { buttonRef, open, show, close },
}: {
  view: QueryView;
  bar: FieldBar;
}) {
  const searched = useQueryViewState(view, isSearched);
  return (
    <ToolbarButton
      ref={buttonRef}
      icon="search"
      label={m.query_view_search()}
      aria-expanded={open}
      active={open || searched}
      data-query-toolbar="search"
      onClick={open ? close : show}
    />
  );
}

/** A field that has the focus keeps its caret, because the first key in a field that opened with the view also asks for the focus. */
function focusAtEnd(row: HTMLElement): void {
  const field = row.querySelector<HTMLElement>('input, [role="searchbox"]');
  if (!field || field === row.ownerDocument.activeElement) return;
  const editor = EditorView.findFromDOM(field);
  editor?.dispatch({ selection: { anchor: editor.state.doc.length } });
  field.focus({ preventScroll: true });
}

function FieldRow({
  bar,
  className,
  onLeave,
  children,
  ...hook
}: {
  bar: FieldBar;
  className?: string;
  onLeave?: () => void;
  children: ReactNode;
} & Readonly<Partial<Record<`data-${string}`, string>>>) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (bar.asked && row.current) focusAtEnd(row.current);
  }, [bar.asked]);
  return (
    <div
      ref={row}
      className={cn(
        "zt:shrink-0 zt:border-b-(length:--border-width) zt:border-(--table-border-color) zt:py-(--size-2-2) zt:ps-(--zt-query-toolbar-inset-start,var(--size-2-2)) zt:pe-(--zt-query-toolbar-inset-end,var(--size-2-2)) zt:in-[.print]:hidden",
        className,
      )}
      {...hook}
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.defaultPrevented ||
          composing(event)
        )
          return;
        event.stopPropagation();
        bar.escape();
      }}
      onBlur={({ currentTarget, relatedTarget }) => {
        const { activeElement } = currentTarget.ownerDocument;
        // The focus stays on the field when the window alone loses it.
        if (
          !currentTarget.contains(relatedTarget) &&
          !currentTarget.contains(activeElement)
        )
          onLeave?.();
      }}
    >
      {children}
    </div>
  );
}

export function SearchRow({ view, bar }: { view: QueryView; bar: FieldBar }) {
  const text = useQueryViewState(view, searchTextOf);
  const reading = useQueryViewState(view, searchReadingOf);
  const fault = useMemo(
    () => (text.trim() === "" ? null : searchFault(text)),
    [text],
  );
  if (!bar.open) return null;
  return (
    <FieldRow
      bar={bar}
      onLeave={() => {
        // Read now, not at the last render: Escape drops the text and then moves the focus.
        if (view.state.getState().typed !== null) view.acceptSearch();
      }}
      data-query-search=""
    >
      <SearchInput
        value={text}
        onChange={(next) => {
          bar.show();
          view.typeSearch(next);
        }}
        onSubmit={() => view.acceptSearch()}
        reading={reading}
        fault={fault}
        label={m.query_view_search_field()}
        placeholder={m.query_view_search_field()}
      />
    </FieldRow>
  );
}

export function FindRow({ view, bar }: { view: QueryView; bar: FieldBar }) {
  const dataset = useQueryViewState(view, (s) => s.view?.from);
  const query = useAnnotStore((s) => s.filterQuery);
  const setQuery = useSetFilterQuery();
  const nameId = useUniqueId();
  if (!bar.open) return null;
  return (
    <FieldRow
      bar={bar}
      className="zt:flex zt:items-center zt:[--background-modifier-form-field-hover:transparent] zt:[--background-modifier-form-field:transparent] zt:[--input-border-width-focus:0px] zt:[--input-border-width:0px] zt:[--input-shadow:none]"
    >
      <FindInput
        className="zt:grow"
        type="text"
        data-query-find=""
        aria-labelledby={nameId}
        value={query}
        onChange={setQuery}
        placeholder={datasetSpec(dataset).search()}
        clearLabel={m.query_view_clear_search()}
      />
      <span hidden id={nameId}>
        {m.query_view_find()}
      </span>
    </FieldRow>
  );
}
