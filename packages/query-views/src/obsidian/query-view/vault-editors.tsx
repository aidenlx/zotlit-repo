import { Effect } from "effect";
import type {
  App,
  DatePropertyWidget,
  SearchMatchPart,
  SearchResult,
} from "obsidian";
import {
  AbstractInputSuggest,
  Component,
  Menu,
  prepareFuzzySearch,
  renderMatches,
  Scope,
} from "obsidian";
import type {
  HTMLAttributes,
  KeyboardEvent,
  MouseEvent,
  ReactNode,
  Ref,
  RefObject,
} from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { valueText } from "@zotlit/item-query";
import type { ProjectionJson } from "@zotlit/item-query";
import { useObsidianApp } from "@zotlit/obsidian-kit/app-context.ts";
import { Icon } from "@zotlit/obsidian-kit/components/obsidian/icon.tsx";
import { holdScopeWhileFocused } from "@zotlit/obsidian-kit/focus-scope.ts";
import {
  hasActiveMenu,
  showMenuAtButton,
  showMenuFromGesture,
} from "@zotlit/obsidian-kit/menu.ts";
import { observeResize } from "@zotlit/obsidian-kit/observe-resize.ts";
import { cn, lazyClasses, tooltipAttrs } from "@zotlit/obsidian-kit/utils.ts";
import {
  logServices,
  withLogCategory,
} from "@zotlit/plugin-kernel/effect-log.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";
import { searchFold, searchRanges } from "@zotlit/shared/search-fold";
import { composing } from "@zotlit/ui/ime.ts";

import type { VaultPropertyType } from "./table-notes.ts";
import { LIST_TYPES } from "./table-notes.ts";

import {
  dateInputValue,
  dateValue,
  tagText,
} from "#core/query-view/vault-value.ts";
import { dateWidget } from "#obsidian/query-view/obsidian-private/metadata-type-manager.ts";
import {
  canClearSuggestHighlight,
  clearSuggestHighlight,
} from "#obsidian/query-view/obsidian-private/suggest-highlight.ts";

export interface VaultDraft {
  readonly text: string;
  readonly items: readonly string[];
  readonly chip?: { readonly at: number; readonly text: string };
}

export type VaultEditEnd = "stay" | "next" | "previous" | "leave";

export function listItems(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  const items = Array.isArray(value) ? value : [value];
  return items.flatMap((item) =>
    item === null || item === undefined
      ? []
      : [valueText(item as ProjectionJson)],
  );
}

export const isDate = (type: VaultPropertyType): type is "date" | "datetime" =>
  type === "date" || type === "datetime";

export function draftOf(type: VaultPropertyType, value: unknown): VaultDraft {
  if (LIST_TYPES.has(type)) return { text: "", items: listItems(value) };
  const text = valueText(value as ProjectionJson);
  if (isDate(type)) return { text: dateInputValue(type, text), items: [] };
  return { text, items: [] };
}

export function valueOf(type: VaultPropertyType, draft: VaultDraft): unknown {
  if (LIST_TYPES.has(type)) {
    const items = withPending(draft).items;
    return items.length === 0 ? null : items;
  }
  if (isDate(type)) return dateValue(type, draft.text);
  const text = type === "number" ? draft.text.trim() : draft.text.trimEnd();
  if (text === "") return null;
  if (type === "number") {
    const number = Number(text);
    return Number.isFinite(number) ? number : undefined;
  }
  return text;
}

export type VaultWriteDecision =
  | { readonly changed: false }
  | { readonly changed: true; readonly value: unknown };

export function vaultWriteDecision(options: {
  readonly type: VaultPropertyType;
  readonly start: VaultDraft;
  readonly commit: boolean;
  readonly draft: VaultDraft;
}): VaultWriteDecision {
  const { type, start, commit, draft } = options;
  if (!commit) return { changed: false };
  const value = valueOf(type, draft);
  if (
    value === undefined ||
    JSON.stringify(value) === JSON.stringify(valueOf(type, start))
  )
    return { changed: false };
  return { changed: true, value };
}

export function withPending(draft: VaultDraft): VaultDraft {
  const { text: typed, items } = withChip(draft);
  const text = typed.trim();
  if (text === "" || items.includes(text)) return { text: "", items };
  return { text: "", items: [...items, text] };
}

const collator = new Intl.Collator(undefined, {
  usage: "sort",
  sensitivity: "base",
  numeric: true,
});

const byName = (a: string, b: string) => collator.compare(a, b);

function withChip(draft: VaultDraft): VaultDraft {
  const { chip, ...rest } = draft;
  if (!chip) return draft;
  const text = chip.text.trim();
  const repeats = draft.items.some(
    (item, at) => at !== chip.at && item === text,
  );
  return {
    ...rest,
    items: draft.items.flatMap((item, at) => {
      if (at !== chip.at || chip.text === item) return [item];
      if (text === "") return [];
      return repeats ? [item] : [text];
    }),
  };
}

function placeAfterChip(draft: VaultDraft, at: number): number {
  if (!draft.chip || at <= draft.chip.at) return at;
  return at - (draft.items.length - withChip(draft).items.length);
}

export function removeDraftItem(draft: VaultDraft, at: number): VaultDraft {
  const { chip, ...rest } = draft;
  const items = draft.items.filter((_, i) => i !== at);
  if (!chip || chip.at === at) return { ...rest, items };
  return {
    ...rest,
    items,
    chip: { ...chip, at: chip.at > at ? chip.at - 1 : chip.at },
  };
}

function withoutChip({ chip: _chip, ...rest }: VaultDraft): VaultDraft {
  return rest;
}

export function finishChipEdit(draft: VaultDraft, keep: boolean): VaultDraft {
  return keep ? withChip(draft) : withoutChip(draft);
}

export interface ChipMenu {
  readonly item: string;
  readonly edit?: () => void;
  readonly remove?: () => void;
}

function copyItem(item: string) {
  navigator.clipboard.writeText(item).catch((error: unknown) => {
    Effect.runSyncWith(logServices)(
      Effect.logWarning("The Query View could not copy a list item").pipe(
        Effect.annotateLogs({ error }),
        withLogCategory("views", "query-view", "vault"),
      ),
    );
  });
}

function addChipItems(menu: Menu, { item, edit, remove }: ChipMenu) {
  if (edit)
    menu.addItem((entry) =>
      entry
        .setTitle(m.query_view_vault_chip_edit())
        .setIcon("pencil")
        .onClick(edit),
    );
  menu.addItem((entry) =>
    entry
      .setTitle(m.query_view_vault_chip_copy())
      .setIcon("copy")
      .onClick(() => copyItem(item)),
  );
  if (remove)
    menu.addItem((entry) =>
      entry
        .setTitle(m.query_view_vault_chip_remove())
        .setIcon("trash-2")
        .setWarning(true)
        .onClick(remove),
    );
}

export function openChipMenu(
  chip: HTMLElement,
  pointer: globalThis.MouseEvent | null,
  item: ChipMenu,
): Menu | null {
  if (hasActiveMenu(chip)) return null;
  const menu = new Menu();
  addChipItems(menu, item);
  showMenuFromGesture(menu, chip, pointer);
  return menu;
}

export interface ListMenuEntry {
  readonly label: string;
  readonly menu: ChipMenu;
}

export function openListMenu(
  cell: HTMLElement,
  entries: readonly ListMenuEntry[],
): Menu | null {
  if (entries.length === 0 || hasActiveMenu(cell)) return null;
  const [only] = entries;
  if (entries.length === 1 && only) {
    const chip = cell.querySelector<HTMLElement>("[data-query-vault-chip]");
    return openChipMenu(chip ?? cell, null, only.menu);
  }
  const menu = new Menu();
  for (const { label, menu: item } of entries)
    menu.addItem((entry) => {
      if (!item.edit && !item.remove) {
        entry
          .setTitle(m.query_view_vault_chip_copy_item({ item: label }))
          .setIcon("copy")
          .onClick(() => copyItem(item.item));
        return;
      }
      entry.setTitle(label);
      addChipItems(entry.setSubmenu(), item);
    });
  showMenuAtButton(menu, cell);
  return menu;
}

export function asksForMenu(event: KeyboardEvent): boolean {
  return event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
}

function valueMatch(query: string): (value: string) => SearchResult | null {
  const needle = searchFold(query);
  return (value) => {
    const matches = searchRanges(value, needle).map(
      ([start, end]): SearchMatchPart => [start, end],
    );
    const first = matches[0]?.[0];
    const end = matches.at(-1)?.[1];
    if (first === undefined || end === undefined) return null;
    const score =
      -(matches.length - 1) -
      (end - first + 1 - needle.length) / 100 -
      first / 1000 -
      value.length / 10_000;
    return { score, matches };
  };
}

function tagMatch(query: string): (tag: string) => SearchResult | null {
  return prepareFuzzySearch(query);
}

export const matchFor = (query: string, tags: boolean) =>
  tags ? tagMatch(query) : valueMatch(query);

export function suggestionsFor(
  values: readonly string[],
  query: string,
  {
    taken = [],
    tags = false,
  }: {
    readonly taken?: readonly string[];
    readonly tags?: boolean;
  } = {},
): string[] {
  const listed = [...new Set(values)]
    .filter((value) => !taken.includes(value))
    .sort(byName);
  const text = query.trim();
  if (text === "") return listed;
  const match = matchFor(text, tags);
  return listed
    .flatMap((value) => {
      const found = match(value);
      return found ? [{ value, score: found.score }] : [];
    })
    .sort((a, b) => b.score - a.score)
    .map(({ value }) => value);
}

export function valueSuggestions(options: {
  readonly values: readonly string[];
  readonly query: string;
  readonly taken?: readonly string[];
  readonly tags?: boolean;
  readonly canClearHighlight: boolean;
}): string[] {
  const {
    values,
    query,
    taken = [],
    tags = false,
    canClearHighlight,
  } = options;
  if (query.trim() === "" && !canClearHighlight) return [];
  return suggestionsFor(values, query, { taken, tags });
}

interface ValueSuggestSource {
  readonly tags: boolean;
  values(): readonly string[];
  taken(): readonly string[];
  pick(value: string): void;
}

class ValueSuggest extends AbstractInputSuggest<string> {
  readonly #source: ValueSuggestSource;
  readonly #field: HTMLInputElement | HTMLTextAreaElement;
  #query = "";

  constructor(
    app: App,
    field: HTMLInputElement | HTMLTextAreaElement,
    source: ValueSuggestSource,
  ) {
    super(app, field as HTMLInputElement);
    this.#field = field;
    this.#source = source;
    this.suggestEl.classList.add("mod-property-value");
    this.scope.register(["Shift"], "Enter", (event) => {
      if (composing(event)) return;
      this.selectSuggestion(this.getValue());
      return false;
    });
  }

  override open(): void {
    super.open();
    if (this.getValue() === "") clearSuggestHighlight(this);
  }

  override getValue(): string {
    return this.#field.value;
  }

  override setValue(value: string): void {
    this.#field.value = value;
  }

  protected override getSuggestions(query: string): string[] {
    this.#query = query.trim();
    return valueSuggestions({
      values: this.#source.values(),
      query,
      taken: this.#source.taken(),
      tags: this.#source.tags,
      canClearHighlight: canClearSuggestHighlight(this),
    });
  }

  override renderSuggestion(value: string, el: HTMLElement): void {
    el.classList.add("mod-nowrap");
    renderMatches(
      el,
      value,
      this.#query === ""
        ? null
        : (matchFor(this.#query, this.#source.tags)(value)?.matches ?? null),
    );
  }

  override selectSuggestion(value: string): void {
    this.close();
    this.#source.pick(value);
  }
}

function showAgain(field: HTMLElement | null) {
  if (field && field.ownerDocument.activeElement === field)
    field.dispatchEvent(new FocusEvent("focus"));
}

function useValueSuggest(
  field: RefObject<HTMLInputElement | HTMLTextAreaElement | null>,
  source: ValueSuggestSource | null,
) {
  const app = useObsidianApp();
  const latest = useRef(source);
  useLayoutEffect(() => {
    latest.current = source;
  });
  const suggests = source !== null;
  const tags = source?.tags ?? false;
  useEffect(() => {
    const el = field.current;
    if (!el || !suggests) return;
    const suggest = new ValueSuggest(app, el, {
      tags,
      values: () => latest.current?.values() ?? [],
      taken: () => latest.current?.taken() ?? [],
      pick: (value) => latest.current?.pick(value),
    });
    showAgain(el);
    return () => suggest.close();
  }, [app, field, suggests, tags]);
}

export const LINE = lazyClasses(() =>
  cn(
    // oxlint-disable-next-line zotlit-css/native-control-layout -- a cell editor insets its text as a Bases table cell does, so that the text stays where the cell showed it.
    "zt:px-2 zt:py-[calc((var(--bases-table-row-height)-1lh)/2)]",
  ),
);

export const CHIPS = lazyClasses(() =>
  cn(LINE(), "zt:leading-(--bases-table-row-height)"),
);

export const FIELD = lazyClasses(() =>
  cn(
    // oxlint-disable-next-line zotlit-css/native-control-layout -- a cell editor draws no box of its own: it is transparent and takes the text color of a Bases table cell.
    "zt:relative zt:block zt:w-full zt:min-w-0 zt:bg-transparent zt:text-(--text-normal) zt:outline-none",
    LINE(),
  ),
);

export const ONE_LINE = lazyClasses(() =>
  cn(
    // oxlint-disable-next-line zotlit-css/native-control-layout -- a one-line cell editor is as tall as a row of the Bases table.
    "zt:h-(--bases-table-row-height)",
  ),
);

export interface VaultEditorProps {
  readonly type: VaultPropertyType;
  readonly labelId: string;
  readonly draft: VaultDraft;
  readonly onDraft: (draft: VaultDraft) => void;
  readonly onEnd: (
    commit: boolean,
    draft: VaultDraft,
    how: VaultEditEnd,
  ) => void;
  readonly suggestions: () => readonly string[];
}

function tabEnd(
  event: KeyboardEvent,
  end: (how: VaultEditEnd) => void,
): boolean {
  if (event.key !== "Tab") return false;
  event.preventDefault();
  end(event.shiftKey ? "previous" : "next");
  return true;
}

export function VaultEditor(props: VaultEditorProps) {
  const app = useObsidianApp();
  const { type } = props;
  if (LIST_TYPES.has(type)) return <ListEditor {...props} />;
  const widget = isDate(type) ? dateWidget(app, type) : null;
  if (widget) return <DateEditor {...props} widget={widget} />;
  return <FieldEditor {...props} />;
}

function FieldEditor({
  type,
  labelId,
  draft,
  onDraft,
  onEnd,
  suggestions,
}: VaultEditorProps) {
  const field = useRef<HTMLInputElement & HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    if (el.type === "text" || el.type === "textarea")
      el.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const text = type === "text";
  useValueSuggest(
    field,
    text
      ? {
          tags: false,
          values: suggestions,
          taken: () => [],
          pick: (value) => onEnd(true, { ...draft, text: value }, "stay"),
        }
      : null,
  );
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    event.stopPropagation();
    if (event.defaultPrevented || composing(event)) return;
    if (tabEnd(event, (how) => onEnd(true, draft, how))) return;
    if (event.key === "Enter" && !(text && event.shiftKey)) {
      event.preventDefault();
      onEnd(true, draft, "stay");
    } else if (event.key === "Escape") {
      event.preventDefault();
      onEnd(false, draft, "stay");
    }
  };
  const shared = {
    "data-query-vault-input": "",
    "aria-labelledby": labelId,
    value: draft.text,
    onInput: (event: { currentTarget: { value: string } }) =>
      onDraft({ ...draft, text: event.currentTarget.value }),
    onKeyDown,
  };
  if (text)
    return (
      <textarea
        {...shared}
        ref={field}
        rows={1}
        className={cn(
          FIELD(),
          // oxlint-disable-next-line zotlit-css/native-control-layout -- the text editor grows with its text up to 300 px and then scrolls, so that a long value does not cover the table.
          "zt:field-sizing-content zt:max-h-75 zt:resize-none zt:overflow-y-auto zt:whitespace-pre-wrap",
        )}
      />
    );
  if (isDate(type))
    return (
      <input
        {...shared}
        ref={field}
        type={type === "date" ? "date" : "datetime-local"}
        max={type === "date" ? "9999-12-31" : "9999-12-31T23:59:59"}
        className={cn(
          FIELD(),
          ONE_LINE(),
          // oxlint-disable-next-line zotlit-css/native-control-layout -- the start padding is the room for the date icon that Obsidian puts at the start of a date input.
          "zt:ps-7 zt:tabular-nums",
        )}
      />
    );
  return (
    <input
      {...shared}
      ref={field}
      type="text"
      inputMode={type === "number" ? "decimal" : undefined}
      className={cn(
        FIELD(),
        ONE_LINE(),
        type === "number" && "zt:text-end zt:tabular-nums",
      )}
    />
  );
}

function DateEditor({
  widget,
  labelId,
  draft,
  onEnd,
}: VaultEditorProps & { readonly widget: DatePropertyWidget }) {
  const app = useObsidianApp();
  const host = useRef<HTMLDivElement>(null);
  const how = useRef<VaultEditEnd>("leave");
  const latest = useRef({ draft, onEnd });
  useLayoutEffect(() => {
    latest.current = { draft, onEnd };
  });
  const finish = (next: VaultEditEnd) => {
    how.current = next;
    const active = host.current?.doc.activeElement;
    if (active instanceof HTMLElement) active.blur();
  };
  useLayoutEffect(() => {
    const el = host.current;
    if (!el) return;
    let mounted = true;
    const end = (text: string) => {
      const { draft, onEnd } = latest.current;
      if (mounted) onEnd(true, { ...draft, text }, how.current);
    };
    const initial = latest.current.draft.text;
    const input = widget.render(el, initial, {
      app,
      blur: () => finish("stay"),
      onChange: end,
      onFinishUnchanged: () => end(initial),
    });
    input.onFocus();
    return () => {
      mounted = false;
      input.finishPopoverEdit();
    };
  }, [app, widget]);
  return (
    <div
      ref={host}
      data-query-vault-input=""
      role="group"
      aria-labelledby={labelId}
      className={cn(
        LINE(),
        ONE_LINE(),
        "zt:overflow-hidden zt:whitespace-nowrap zt:tabular-nums",
      )}
      onKeyDownCapture={(event) => {
        if (!composing(event) && tabEnd(event, finish)) event.stopPropagation();
      }}
      onKeyDown={(event) => event.stopPropagation()}
      // The calendar of Obsidian is outside the cell and can take the focus during the edit.
      onBlur={(event) => event.stopPropagation()}
    />
  );
}

function ListEditor({
  type,
  labelId,
  draft,
  onDraft,
  onEnd,
  suggestions,
}: VaultEditorProps) {
  const field = useRef<HTMLInputElement>(null);
  const pills = useRef<(HTMLElement | null)[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const chipBox = useRef<HTMLSpanElement>(null);
  const chipField = useRef<HTMLInputElement>(null);
  const latest = useRef(draft);
  useLayoutEffect(() => {
    latest.current = draft;
  });
  const app = useObsidianApp();
  const editingAt = draft.chip?.at;
  useEditorScope(root);
  const add = (text: string) => onDraft(withPending({ ...draft, text }));
  const refreshSuggest = useRef(false);
  const lastClickWasRemove = useRef(false);
  useValueSuggest(
    field,
    type === "aliases"
      ? null
      : {
          tags: type === "tags",
          values: suggestions,
          taken: () => withChip(draft).items,
          pick: (value) => {
            refreshSuggest.current = true;
            add(value);
          },
        },
  );
  useLayoutEffect(() => {
    if (latest.current.chip === undefined)
      field.current?.focus({ preventScroll: true });
  }, []);
  useLayoutEffect(() => {
    const box = chipBox.current;
    const el = root.current;
    const input = chipField.current;
    if (editingAt === undefined || !box || !el || !input) return;
    const style = getComputedStyle(el);
    const edge = el.getBoundingClientRect();
    const start = box.getBoundingClientRect();
    const room =
      style.direction === "rtl"
        ? start.right - edge.left - Number.parseFloat(style.paddingInlineEnd)
        : edge.right - Number.parseFloat(style.paddingInlineEnd) - start.left;
    box.style.setProperty("--zt-chip-room", `${Math.max(room, 0)}px`);
    input.focus({ preventScroll: true });
    input.setSelectionRange(input.value.length, input.value.length);
  }, [editingAt]);
  useLayoutEffect(() => {
    if (!refreshSuggest.current) return;
    refreshSuggest.current = false;
    showAgain(field.current);
  });
  const focusNow = (at: number) =>
    (at < 0 ? field.current : pills.current[at])?.focus();
  const moveTo = (place: number) => {
    if (place < 0) return;
    const next = withChip(latest.current);
    focusNow(place < next.items.length ? place : -1);
    onDraft(next);
  };
  const remove = (at: number, toField = false) => {
    const rest = removeDraftItem(latest.current, at);
    const before = toField ? -1 : placeAfterChip(rest, at) - 1;
    focusNow(before);
    if (before < 0) refreshSuggest.current = true;
    onDraft(withChip(rest));
  };
  const editChip = (at: number) => {
    const current = withChip(latest.current);
    const item = current.items[at];
    if (item !== undefined) onDraft({ ...current, chip: { at, text: item } });
  };
  const endChip = (keep: boolean) => {
    const at = latest.current.chip?.at;
    if (at === undefined) return;
    const next = finishChipEdit(latest.current, keep);
    focusNow(next.items.length === latest.current.items.length ? at : at - 1);
    onDraft(next);
  };
  const leaveChip = (target: Element | null) => {
    if (!latest.current.chip || target === chipField.current) return;
    const at = pills.current.findIndex((pill) => pill === target);
    focusNow(placeAfterChip(latest.current, at));
    onDraft(withChip(latest.current));
  };
  const onChipKey = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.defaultPrevented || composing(event)) return;
    if (tabEnd(event, end)) return;
    if (event.key === "Enter") {
      event.preventDefault();
      endChip(true);
    } else if (event.key === "Escape") {
      event.preventDefault();
      endChip(false);
    }
  };
  const chipMenu = (
    chip: HTMLElement,
    pointer: MouseEvent | null,
    at: number,
  ) => {
    const place = placeAfterChip(draft, at);
    leaveChip(chip);
    const shown = pills.current[place] ?? chip;
    const menu = openChipMenu(shown, pointer?.nativeEvent ?? null, {
      item: draft.items[at] ?? "",
      edit: () => editChip(place),
      remove: () => remove(place),
    });
    if (menu) holdMenuKeys(menu, app.keymap);
  };
  const end = (how: VaultEditEnd) => onEnd(true, draft, how);
  const onFieldKey = (event: KeyboardEvent<HTMLInputElement>) => {
    event.stopPropagation();
    if (event.defaultPrevented || composing(event)) return;
    if (tabEnd(event, end)) return;
    const el = event.currentTarget;
    const atStart = el.selectionStart === 0 && el.selectionEnd === 0;
    switch (event.key) {
      case "Enter":
        event.preventDefault();
        if (draft.text.trim() !== "") add(draft.text);
        else end("stay");
        break;
      case "Escape":
        event.preventDefault();
        end("stay");
        break;
      case "Backspace":
      case "ArrowLeft":
        if (draft.text !== "" && !(event.key === "ArrowLeft" && atStart))
          return;
        event.preventDefault();
        moveTo(withChip(draft).items.length - 1);
        break;
    }
  };
  const onPillKey = (event: KeyboardEvent<HTMLElement>, at: number) => {
    event.stopPropagation();
    if (asksForMenu(event)) {
      event.preventDefault();
      chipMenu(event.currentTarget, null, at);
      return;
    }
    if (tabEnd(event, end)) return;
    const place = placeAfterChip(draft, at);
    const moves: Record<string, () => void> = {
      Backspace: () => remove(at),
      Delete: () => remove(at),
      ArrowLeft: () => moveTo(place - 1),
      ArrowRight: () => moveTo(place + 1),
      ArrowUp: () => moveTo(0),
      ArrowDown: () => moveTo(draft.items.length),
      Escape: () => moveTo(draft.items.length),
    };
    const move = moves[event.key];
    if (!move) return;
    event.preventDefault();
    move();
  };
  return (
    <div
      ref={root}
      className={cn(CHIPS(), "zt:whitespace-normal")}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        field.current?.focus();
      }}
      onClick={(event) => {
        lastClickWasRemove.current = false;
        leaveChip(event.currentTarget.doc.activeElement);
      }}
    >
      {draft.items.map((item, at) => (
        <VaultChip
          key={at}
          item={item}
          tags={type === "tags"}
          chipRef={(el) => {
            pills.current[at] = el;
          }}
          tabIndex={-1}
          data-query-vault-chip={item}
          className={
            at === editingAt
              ? "zt:relative zt:[&>:not(:last-child)]:invisible"
              : undefined
          }
          onKeyDown={(event) => onPillKey(event, at)}
          onContextMenu={(event) => {
            if (at === editingAt) return;
            event.preventDefault();
            event.stopPropagation();
            chipMenu(event.currentTarget, event, at);
          }}
        >
          <span
            role="button"
            data-query-vault-chip-remove=""
            className="zt:flex zt:shrink-0 zt:cursor-(--cursor) zt:text-(--text-faint) zt:hover:text-(--text-normal) zt:tablet:relative zt:tablet:-me-(--size-2-2) zt:tablet:min-w-(--touch-size-xs) zt:tablet:justify-center zt:tablet:after:absolute zt:tablet:after:inset-x-0 zt:tablet:after:inset-y-[min(0px,calc((100%-var(--bases-table-row-height))/2))] zt:tablet:after:content-['']"
            {...tooltipAttrs(m.query_view_vault_remove_item({ item }))}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => {
              event.stopPropagation();
              // A double click counts by place and time, so its second click can land on a button that the first click moved there.
              if (event.detail > 1 && !lastClickWasRemove.current) return;
              lastClickWasRemove.current = true;
              remove(at, true);
            }}
          >
            <Icon name="x" size="1em" />
          </span>
          {at === editingAt && draft.chip && (
            <span
              ref={chipBox}
              className="zt:absolute zt:inset-y-0 zt:start-0 zt:z-1 zt:flex zt:max-w-(--zt-chip-room) zt:min-w-full zt:rounded-(--radius-s) zt:bg-(--background-primary)"
              onMouseDown={(event) => {
                if (event.target !== chipField.current) event.preventDefault();
              }}
            >
              <span
                className={cn(
                  PILL(),
                  "zt:me-0 zt:max-w-none zt:flex-1 zt:ring-1 zt:ring-(--background-modifier-border-focus)",
                  type === "tags" && TAG(),
                )}
              >
                <input
                  ref={chipField}
                  data-query-vault-chip-input=""
                  type="text"
                  aria-labelledby={labelId}
                  value={draft.chip.text}
                  // oxlint-disable-next-line zotlit-css/native-control-layout -- the chip input sits inside the pill of the chip that it edits, and the pill draws the box.
                  className="zt:[field-sizing:content] zt:w-full zt:min-w-0 zt:bg-transparent zt:p-0 zt:outline-none"
                  onInput={(event) =>
                    onDraft({
                      ...draft,
                      chip: { at, text: event.currentTarget.value },
                    })
                  }
                  onKeyDown={onChipKey}
                />
              </span>
            </span>
          )}
        </VaultChip>
      ))}
      <input
        data-query-vault-input=""
        type="text"
        ref={field}
        aria-labelledby={labelId}
        value={draft.text}
        className={cn(
          FIELD(),
          // oxlint-disable-next-line zotlit-css/native-control-layout -- the input follows the chips on one line, inside the box that already has the cell padding.
          "zt:inline-block zt:[field-sizing:content] zt:w-auto zt:max-w-full zt:min-w-16 zt:p-0",
        )}
        onInput={(event) =>
          onDraft({ ...draft, text: event.currentTarget.value })
        }
        onKeyDown={onFieldKey}
      />
    </div>
  );
}

function useEditorScope(root: RefObject<HTMLElement | null>): void {
  const app = useObsidianApp();
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return;
    const keys = holdScopeWhileFocused(el, new Scope(app.scope), {
      keymap: app.keymap,
    });
    return () => keys[Symbol.dispose]();
  }, [app, root]);
}

function holdMenuKeys(
  menu: Menu,
  keymap: Pick<App["keymap"], "pushScope" | "popScope">,
): void {
  menu.scope.register(null, null, () => false);
  const keys = new Scope(menu.scope);
  keys.register([], "Escape", () => {
    menu.hide();
    return false;
  });
  const hold = new Component();
  hold.onload = () => keymap.pushScope(keys);
  hold.onunload = () => keymap.popScope(keys);
  menu.addChild(hold);
}

export const PILL = lazyClasses(() =>
  cn(
    "zt:me-(--size-2-2) zt:inline-flex zt:max-w-full zt:min-w-0 zt:items-center zt:gap-(--size-2-1) zt:rounded-(--radius-s) zt:bg-(--background-modifier-hover) zt:px-(--size-2-2) zt:py-px zt:leading-(--line-height-tight) zt:outline-none zt:focus-visible:ring-1 zt:focus-visible:ring-(--background-modifier-border-focus)",
  ),
);

export const TAG = lazyClasses(() =>
  cn(
    "zt:border-(length:--tag-border-width) zt:border-(--tag-border-color) zt:bg-(--tag-background) zt:px-(--tag-padding-x) zt:py-(--tag-padding-y) zt:leading-none zt:font-(--tag-weight) zt:text-(color:--tag-color) zt:hover:bg-(--tag-background-hover) zt:rounded-(--tag-radius)",
  ),
);

function useTruncated(el: RefObject<HTMLElement | null>, text: string) {
  const [truncated, setTruncated] = useState(false);
  useEffect(() => {
    const label = el.current;
    if (!label) return;
    const observer = observeResize(label, [label], () =>
      setTruncated(label.scrollWidth > label.clientWidth),
    );
    return () => observer[Symbol.dispose]();
  }, [el, text]);
  return truncated;
}

export function VaultChip({
  item,
  tags,
  chipRef,
  children,
  className,
  ...attrs
}: {
  readonly item: string;
  readonly tags: boolean;
  readonly chipRef?: Ref<HTMLSpanElement>;
  readonly children?: ReactNode;
  readonly className?: string;
} & Omit<HTMLAttributes<HTMLSpanElement>, "className" | "children"> & {
    readonly "data-query-vault-chip"?: string;
  }) {
  const label = useRef<HTMLSpanElement>(null);
  const text = tags ? tagText(item) : item;
  const truncated = useTruncated(label, text);
  return (
    <span
      {...attrs}
      ref={chipRef}
      className={cn(PILL(), tags && TAG(), className)}
      {...(truncated ? tooltipAttrs(text) : {})}
    >
      <span ref={label} className="zt:min-w-0 zt:truncate">
        {text}
      </span>
      {children}
    </span>
  );
}
