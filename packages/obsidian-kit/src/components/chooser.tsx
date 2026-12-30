import { cva } from "class-variance-authority";
import type { IconName } from "obsidian";
import { Scope, prepareFuzzySearch } from "obsidian";
import type {
  ButtonHTMLAttributes,
  HTMLAttributes,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  Ref,
  RefObject,
} from "react";
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import { useUniqueId } from "@zotlit/ui";
import { composing } from "@zotlit/ui/ime.ts";

import type {
  ChooserActivation,
  ChooserGroup,
  ChooserMove,
  ChooserRow,
} from "./chooser-logic.ts";
import {
  activatedRow,
  chooserActionKey,
  chooserItemKey,
  chooserLayout,
  chooserRowKey,
  clampedHighlight,
  movedHighlight,
  rehomedHighlight,
} from "./chooser-logic.ts";
import { Field } from "./field.tsx";
import type { PinnedPopoverHandle } from "./pinned-popover.tsx";
import { PinnedPopover } from "./pinned-popover.tsx";
import { SheetButton, SheetHeader, useInSheet } from "./sheet.tsx";
import { surface } from "./surface.tsx";
import { toolbarButtonLook } from "./toolbar-look.ts";

import { useObsidianApp } from "#app-context.ts";
import { iconButton } from "#components/obsidian/icon-button.tsx";
import { Icon } from "#components/obsidian/icon.tsx";
import { SearchInput } from "#components/obsidian/search-input.tsx";
import { registerKeymap } from "#disposables.ts";
import { Platform } from "#platform.ts";
import { cn, lazyClasses, tooltipAttrs } from "#utils.ts";
import "./chooser.css";

interface ChooserState {
  selected: readonly string[];
  onValueChange: (next: string[]) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
  popupId: string;
  triggerRef: RefObject<HTMLButtonElement | null>;
  handleRef: RefObject<PinnedPopoverHandle | null>;
  popupRef: RefObject<HTMLDivElement | null>;
  close: () => void;
  listId: string;
  listRef: RefObject<HTMLDivElement | null>;
  start: ChooserStart;
  setStart: (start: ChooserStart) => void;
  sessionPageRef: RefObject<((page: string) => void) | null>;
  leavePageRef: RefObject<(() => boolean) | null>;
  pagesOnly: boolean;
}

interface ChooserStart {
  page: string | null;
  query: string;
}

const NO_START: ChooserStart = { page: null, query: "" };

interface ChooserLevel {
  readonly page: string | null;
  readonly query: string;
}

const ChooserLevelContext = createContext<string | null>(null);

const ChooserContext = createContext<ChooserState | null>(null);

function useChooser(): ChooserState {
  const state = useContext(ChooserContext);
  if (!state) throw new Error("Chooser part rendered outside a Chooser");
  return state;
}

interface ChooserSessionState {
  query: string;
  setQuery: (next: string) => void;
  publishRows: (rows: readonly ChooserRow[]) => void;
  highlightRow: (index: number) => void;
  optionId: (index: number) => string;
  active: number;
  activeOptionId: string | null;
  scope: Scope;
  activeValue: () => string | null;
  page: string | null;
  depth: number;
  openPage: (page: string) => void;
  back: () => void;
  replacePage: (page: string) => void;
}

const ChooserSessionContext = createContext<ChooserSessionState | null>(null);

function useChooserSession(): ChooserSessionState {
  const state = useContext(ChooserSessionContext);
  if (!state) throw new Error("Chooser part rendered outside a Chooser.Popup");
  return state;
}

export function useChooserQuery(): string {
  return useChooserSession().query;
}

export function useChooserScope(): Pick<
  ChooserSessionState,
  "scope" | "activeValue"
> {
  const { scope, activeValue } = useChooserSession();
  return { scope, activeValue };
}

export function useChooserPage(): Pick<
  ChooserSessionState,
  "openPage" | "back" | "replacePage"
> & {
  shown: boolean;
} {
  const { openPage, back, replacePage } = useChooserSession();
  return { shown: useLevelShown(), openPage, back, replacePage };
}

function useLevelShown(): boolean {
  const { page } = useChooserSession();
  return useContext(ChooserLevelContext) === page;
}

export function useChooserOpenPage(): (page: string) => void {
  const { handleRef, setStart, sessionPageRef } = useChooser();
  return useCallback(
    (page: string) => {
      const open = sessionPageRef.current;
      if (open) return open(page);
      setStart({ page, query: "" });
      handleRef.current?.show();
    },
    [handleRef, setStart, sessionPageRef],
  );
}

export function useChooserOpenSearch(): (query: string) => void {
  const { handleRef, setStart, open } = useChooser();
  return useCallback(
    (query: string) => {
      if (open) return;
      setStart({ page: null, query });
      handleRef.current?.show();
    },
    [handleRef, setStart, open],
  );
}

interface ChooserListState {
  indexOf: ReadonlyMap<string, number>;
  rows: readonly ChooserRow[];
  active: number;
  optionId: (index: number) => string;
}

const ChooserListContext = createContext<ChooserListState | null>(null);

function useChooserList(): ChooserListState {
  const state = useContext(ChooserListContext);
  if (!state) throw new Error("Chooser.Item rendered outside a Chooser.List");
  return state;
}

function runActivation(
  activation: ChooserActivation,
  close: () => void,
  emit: (next: string[]) => void,
): void {
  if (activation.kind === "action") activation.run(close);
  else if (activation.kind === "select") emit(activation.values);
}

/** None on a phone, where focus in a field opens the keyboard over the sheet. */
function openingField(
  box: HTMLElement | null,
  selector: string,
): HTMLElement | null {
  if (Platform.isPhone) return null;
  return box?.querySelector<HTMLElement>(selector) ?? null;
}

function pageSizeOf(list: HTMLElement | null): number {
  const box = list?.querySelector<HTMLElement>("[data-chooser-scroll]") ?? list;
  const row = box?.querySelector<HTMLElement>('[role="option"]');
  if (!box || !row || row.offsetHeight === 0) return 0;
  return Math.floor(box.clientHeight / row.offsetHeight);
}

export interface ChooserProps {
  value: readonly string[];
  onValueChange: (next: string[]) => void;
  pagesOnly?: boolean;
  children: ReactNode;
}

export function Chooser({
  value,
  onValueChange,
  pagesOnly = false,
  children,
}: ChooserProps) {
  const [open, setOpenState] = useState(false);
  const [start, setStart] = useState(NO_START);
  const setOpen = useCallback((next: boolean) => {
    setOpenState(next);
    if (!next) setStart(NO_START);
  }, []);
  const popupId = useUniqueId();
  const listRef = useRef<HTMLDivElement | null>(null);
  const popupRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const handleRef = useRef<PinnedPopoverHandle | null>(null);
  const close = useCallback(() => handleRef.current?.hide(), []);
  const sessionPageRef = useRef<((page: string) => void) | null>(null);
  const leavePageRef = useRef<(() => boolean) | null>(null);

  const state = useMemo<ChooserState>(
    () => ({
      selected: value,
      onValueChange,
      open,
      setOpen,
      popupId,
      triggerRef,
      handleRef,
      popupRef,
      close,
      listId: `${popupId}-list`,
      listRef,
      start,
      setStart,
      sessionPageRef,
      leavePageRef,
      pagesOnly,
    }),
    [value, onValueChange, open, setOpen, popupId, close, start, pagesOnly],
  );

  return <ChooserContext value={state}>{children}</ChooserContext>;
}

function ChooserSession({ children }: { children: ReactNode }) {
  const app = useObsidianApp();
  const {
    selected,
    onValueChange,
    popupId,
    popupRef,
    close,
    listRef,
    start,
    sessionPageRef,
    leavePageRef,
    pagesOnly,
  } = useChooser();
  const [levels, setLevels] = useState<readonly ChooserLevel[]>(() => [
    { page: null, query: start.query },
    ...(start.page === null ? [] : [{ page: start.page, query: "" }]),
  ]);
  const { page, query } = levels.at(-1)!;
  const depth = levels.length - 1;
  useLayoutEffect(() => {
    if (pagesOnly && depth === 0) close();
  }, [pagesOnly, depth, close]);

  const openPage = useCallback(
    (page: string) =>
      setLevels((now) =>
        now.at(-1)!.page === page ? now : [...now, { page, query: "" }],
      ),
    [],
  );
  const back = useCallback(
    () => setLevels((now) => (now.length > 1 ? now.slice(0, -1) : now)),
    [],
  );
  const replacePage = useCallback(
    (page: string) =>
      setLevels((now) => [...now.slice(0, -1), { page, query: "" }]),
    [],
  );

  const [{ rows, highlight }, setList] = useState<{
    rows: readonly ChooserRow[];
    highlight: number;
  }>(() => ({ rows: [], highlight: query.length > 0 ? 0 : -1 }));
  const setHighlight = useCallback(
    (next: number) => setList((list) => ({ ...list, highlight: next })),
    [],
  );

  const setQuery = useCallback(
    (next: string) => {
      setLevels((now) => [
        ...now.slice(0, -1),
        { page: now.at(-1)!.page, query: next },
      ]);
      setHighlight(next.length > 0 ? 0 : -1);
    },
    [setHighlight],
  );

  const latest = useRef({ rows, highlight, selected, onValueChange, page });
  useLayoutEffect(() => {
    latest.current = { rows, highlight, selected, onValueChange, page };
  });

  const publishRows = useCallback((next: readonly ChooserRow[]) => {
    setList(({ rows: previous, highlight: at }) => {
      const held = previous[clampedHighlight(at, previous.length)];
      return {
        rows: next,
        highlight:
          previous.length === 0 && at >= 0
            ? 0
            : rehomedHighlight(held ? chooserRowKey(held) : null, next),
      };
    });
  }, []);

  const optionId = useCallback(
    (index: number) => `${popupId}-option-${index}`,
    [popupId],
  );
  const active = clampedHighlight(highlight, rows.length);

  const [scope] = useState(() => new Scope(app.scope));
  const activeValue = useCallback(() => {
    const { rows: shown, highlight: at } = latest.current;
    return shown[clampedHighlight(at, shown.length)]?.value ?? null;
  }, []);

  useLayoutEffect(() => {
    const move = (step: ChooserMove) => (event: KeyboardEvent) => {
      if (composing(event) || !listRef.current) return;
      const { rows: shown, highlight: at } = latest.current;
      setHighlight(
        movedHighlight(at, step, {
          count: shown.length,
          pageSize: pageSizeOf(listRef.current),
        }),
      );
      return false;
    };
    const activate = (event: KeyboardEvent) => {
      if (composing(event)) return;
      if (!listRef.current) return commitField();
      const {
        rows: shown,
        highlight: at,
        selected: ticked,
        onValueChange: emit,
      } = latest.current;
      const row = shown[clampedHighlight(at, shown.length)];
      runActivation(activatedRow(row, ticked), close, emit);
      return false;
    };
    const commitField = () => {
      const field = popupRef.current?.doc.activeElement;
      if (
        !(field instanceof HTMLInputElement) ||
        !["text", "search"].includes(field.type) ||
        !popupRef.current?.contains(field) ||
        field.dataset.slot === "tags-input-input"
      )
        return;
      field.closest<HTMLElement>("[data-chooser-page]")?.focus();
      field.form?.requestSubmit();
      return false;
    };
    const escape = (event: KeyboardEvent) => {
      if (composing(event)) return;
      if (latest.current.page === null) close();
      else back();
      return false;
    };
    const stack = new DisposableStack();
    stack.use(registerKeymap(scope, [], "ArrowUp", move("previous")));
    stack.use(registerKeymap(scope, [], "ArrowDown", move("next")));
    stack.use(registerKeymap(scope, [], "PageUp", move("page-up")));
    stack.use(registerKeymap(scope, [], "PageDown", move("page-down")));
    stack.use(registerKeymap(scope, [], "Home", move("first")));
    stack.use(registerKeymap(scope, [], "End", move("last")));
    stack.use(registerKeymap(scope, ["Ctrl"], "p", move("previous")));
    stack.use(registerKeymap(scope, ["Ctrl"], "n", move("next")));
    stack.use(registerKeymap(scope, [], "Enter", activate));
    stack.use(registerKeymap(scope, [], "Escape", escape));
    stack.use(
      registerKeymap(scope, [], "ArrowRight", (event) => {
        if (composing(event) || !listRef.current) return;
        const { rows: shown, highlight: at } = latest.current;
        const next =
          at < 0 ? undefined : shown[clampedHighlight(at, shown.length)]?.next;
        if (!next) return;
        next(close);
        return false;
      }),
    );
    return () => stack.dispose();
  }, [scope, close, listRef, popupRef, back, setHighlight]);

  useLayoutEffect(() => {
    app.keymap.pushScope(scope);
    return () => app.keymap.popScope(scope);
  }, [app, scope]);

  useLayoutEffect(() => {
    sessionPageRef.current = openPage;
    return () => {
      sessionPageRef.current = null;
    };
  }, [sessionPageRef, openPage]);

  useLayoutEffect(() => {
    leavePageRef.current = () => {
      if (latest.current.page === null) return false;
      back();
      return true;
    };
    return () => {
      leavePageRef.current = null;
    };
  }, [leavePageRef, back]);

  const onPage = useRef(page !== null);
  useLayoutEffect(() => {
    const was = onPage.current;
    onPage.current = page !== null;
    if (!was || page !== null) return;
    (openingField(popupRef.current, "input") ?? listRef.current)?.focus();
  }, [page, popupRef, listRef]);

  const session = useMemo<ChooserSessionState>(
    () => ({
      query,
      setQuery,
      publishRows,
      highlightRow: setHighlight,
      optionId,
      active,
      activeOptionId: active < 0 ? null : optionId(active),
      scope,
      activeValue,
      page,
      depth,
      openPage,
      back,
      replacePage,
    }),
    [
      query,
      setQuery,
      publishRows,
      setHighlight,
      optionId,
      active,
      scope,
      activeValue,
      page,
      depth,
      openPage,
      back,
      replacePage,
    ],
  );

  return (
    <ChooserSessionContext value={session}>
      <ChooserLevelContext value={null}>{children}</ChooserLevelContext>
    </ChooserSessionContext>
  );
}

const FILTER_LOOK = lazyClasses(() =>
  cn(
    iconButton(),
    "zt:inline-flex zt:min-w-0 zt:items-center zt:gap-1 zt:rounded-(--clickable-icon-radius) zt:px-1.5 zt:py-1 zt:text-muted-foreground zt:hover:bg-muted zt:hover:text-foreground zt:focus-visible:ring-2 zt:focus-visible:ring-border-focus zt:focus-visible:outline-none zt:data-open:bg-muted zt:data-open:text-foreground zt:aria-disabled:bg-transparent zt:aria-disabled:text-muted-foreground",
  ),
);

const trigger = lazyClasses(() =>
  cva("", {
    variants: {
      variant: {
        toolbar: `${themeHook.queryToolbarButton} ${toolbarButtonLook()}`,
        "toolbar-current": `${themeHook.queryToolbarButton} ${cn(toolbarButtonLook(), "zt:text-foreground")}`,
        filter: FILTER_LOOK(),
      },
    },
  }),
);

export interface ChooserTriggerProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "type"
> {
  ref?: Ref<HTMLButtonElement>;
  blocked?: boolean;
  variant?: "toolbar" | "toolbar-current" | "filter";
}

function Trigger({
  className,
  ref,
  blocked,
  variant,
  onClick,
  ...rest
}: ChooserTriggerProps) {
  const { triggerRef, handleRef, open, listId } = useChooser();
  const attach = useCallback(
    (node: HTMLButtonElement | null) => {
      triggerRef.current = node;
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [triggerRef, ref],
  );
  return (
    <button
      ref={attach}
      type="button"
      aria-expanded={open}
      aria-controls={rest.role === "combobox" && open ? listId : undefined}
      aria-disabled={blocked || undefined}
      data-open={open ? "" : undefined}
      {...rest}
      onClick={(e) => {
        if (blocked) return;
        onClick?.(e);
        if (!e.defaultPrevented) handleRef.current?.toggle();
      }}
      className={cn(
        themeHook.chooserTrigger,
        "zt:group",
        "zt:aria-disabled:cursor-default zt:aria-disabled:opacity-50",
        trigger()({ variant }),
        className,
      )}
    />
  );
}

export interface ChooserPopupProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "id" | "popover"
> {
  handle?: Ref<PinnedPopoverHandle>;
  anchor?: RefObject<HTMLElement | null>;
}

function Popup({
  className,
  handle,
  anchor,
  children,
  ...rest
}: ChooserPopupProps) {
  const {
    popupId,
    popupRef,
    triggerRef,
    handleRef,
    setOpen,
    open,
    listRef,
    leavePageRef,
  } = useChooser();
  useImperativeHandle(
    handle,
    () => ({
      show: () => handleRef.current?.show(),
      hide: () => handleRef.current?.hide(),
      toggle: () => handleRef.current?.toggle(),
      contains: (node) => handleRef.current?.contains(node) ?? false,
    }),
    [handleRef],
  );

  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!open || !popup) return;
    if (popup.contains(popup.doc.activeElement)) return;
    (openingField(popup, "input") ?? listRef.current)?.focus();
  }, [open, popupRef, listRef]);

  return (
    <PinnedPopover
      ref={popupRef}
      anchor={anchor ?? triggerRef}
      handle={handleRef}
      onOpenChange={setOpen}
      onEscape={() => Platform.isPhone && leavePageRef.current?.() === true}
      id={popupId}
      {...rest}
      onKeyDown={(event) => {
        rest.onKeyDown?.(event);
        if (isUndoKey(event)) event.stopPropagation();
      }}
      className={cn(
        themeHook.chooser,
        "zt:flex zt:[max-height:min(--spacing(75),calc(100vh_-_--spacing(2)))] zt:max-w-80 zt:min-w-50 zt:flex-col",
        surface({ variant: "menu" }),
        className,
      )}
    >
      {open && <ChooserSession>{children}</ChooserSession>}
    </PinnedPopover>
  );
}

function isUndoKey(event: ReactKeyboardEvent): boolean {
  if (!(event.metaKey || event.ctrlKey) || event.altKey) return false;
  const key = event.key.toLowerCase();
  return key === "z" || key === "y";
}

export interface ChooserInputProps {
  placeholder: string;
  clearLabel: string;
}

function Input({ placeholder, clearLabel }: ChooserInputProps) {
  const { open, listId } = useChooser();
  const { query, setQuery, activeOptionId } = useChooserSession();
  if (!useLevelShown()) return null;
  return (
    <SearchInput
      type="text"
      role="combobox"
      aria-expanded={open}
      aria-controls={listId}
      aria-activedescendant={activeOptionId ?? undefined}
      className="zt:shrink-0"
      value={query}
      onChange={setQuery}
      placeholder={placeholder}
      clearLabel={clearLabel}
    />
  );
}

export interface ChooserListProps<Row extends ChooserRow> extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children" | "aria-label" | "aria-labelledby"
> {
  label: string;
  groups: readonly ChooserGroup<Row>[];
  emptyLabel?: string;
  children: (row: Row) => ReactNode;
}

function List<Row extends ChooserRow>({
  label,
  groups,
  emptyLabel,
  children,
  className,
  ...rest
}: ChooserListProps<Row>) {
  const { listId, listRef } = useChooser();
  const { query, active, activeOptionId, optionId, publishRows } =
    useChooserSession();
  const shown = useLevelShown();
  const inSheet = useInSheet();
  const { sections, rows, empty } = useMemo(
    () =>
      chooserLayout(groups, query ? prepareFuzzySearch(query) : null, query),
    [groups, query],
  );

  useLayoutEffect(() => {
    if (shown) publishRows(rows);
  }, [rows, publishRows, shown]);

  const scrolled = sections.filter((section) => !section.pinned);
  const pinned = sections.filter((section) => section.pinned);
  const drawSections = (drawn: typeof sections, footer = false) =>
    drawn.map((section, index) => (
      <Fragment key={section.groupIndex}>
        {(index > 0 || (empty && !footer)) && <Separator />}
        {section.label === undefined ? (
          section.rows.map(children)
        ) : (
          <div
            role="group"
            aria-labelledby={`${listId}-group-${section.groupIndex}`}
          >
            <div
              id={`${listId}-group-${section.groupIndex}`}
              className="zt:ps-1.5 zt:pt-1 zt:pb-0.5 zt:text-xs zt:text-muted-foreground"
            >
              {section.label}
            </div>
            {section.rows.map(children)}
          </div>
        )}
      </Fragment>
    ));

  const list = useMemo<ChooserListState>(
    () => ({
      indexOf: new Map(rows.map((row, index) => [chooserRowKey(row), index])),
      rows,
      active,
      optionId,
    }),
    [rows, active, optionId],
  );

  if (!shown) return null;
  return (
    <>
      {emptyLabel !== undefined && (
        <div
          role="status"
          className={cn(
            "zt:shrink-0 zt:px-2 zt:text-xs zt:text-muted-foreground",
            empty && "zt:py-1",
          )}
        >
          {empty ? emptyLabel : ""}
        </div>
      )}
      <span id={`${listId}-label`} hidden>
        {label}
      </span>
      <div
        ref={listRef}
        id={listId}
        role="listbox"
        aria-labelledby={`${listId}-label`}
        tabIndex={-1}
        aria-multiselectable
        aria-activedescendant={activeOptionId ?? undefined}
        {...rest}
        className={cn(
          pinned.length === 0
            ? "zt:min-h-0 zt:flex-1 zt:overflow-y-auto zt:p-(--menu-padding)"
            : "zt:flex zt:min-h-0 zt:flex-1 zt:flex-col",
          className,
        )}
      >
        <ChooserListContext value={list}>
          {pinned.length === 0 ? (
            drawSections(scrolled)
          ) : (
            <>
              <div
                role="presentation"
                data-chooser-scroll=""
                className={cn(
                  "zt:flex-1 zt:overflow-y-auto zt:p-(--menu-padding)",
                  inSheet ? "zt:min-h-33" : "zt:min-h-0",
                )}
              >
                {drawSections(scrolled)}
              </div>
              <div
                role="presentation"
                data-chooser-pinned=""
                className="zt:shrink-0 zt:border-t-(length:--border-width) zt:border-border zt:p-(--size-4-1)"
              >
                {drawSections(pinned, true)}
              </div>
            </>
          )}
        </ChooserListContext>
      </div>
    </>
  );
}

function Separator() {
  return (
    <div
      role="presentation"
      aria-hidden
      className="zt:my-1 zt:h-[var(--menu-divider-width,1px)] zt:bg-(--menu-divider-color,var(--background-modifier-border))"
    />
  );
}

function useRowSlot(rowKey: string) {
  const { selected, onValueChange, close } = useChooser();
  const { highlightRow } = useChooserSession();
  const { indexOf, rows, active, optionId } = useChooserList();
  const ref = useRef<HTMLDivElement>(null);

  const index = indexOf.get(rowKey) ?? -1;
  const row = rows[index];
  const highlighted = index >= 0 && index === active;

  useLayoutEffect(() => {
    if (highlighted) ref.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);

  return {
    ref,
    id: index < 0 ? undefined : optionId(index),
    highlighted,
    disabled: row?.disabled ?? false,
    activate: () => {
      if (index >= 0) highlightRow(index);
      runActivation(activatedRow(row, selected), close, onValueChange);
    },
  };
}

const rowBox = (disabled: boolean, className?: string) =>
  cn(
    "zt:flex zt:cursor-clickable zt:items-center zt:gap-(--size-4-2) zt:rounded-sm zt:p-(--size-2-2) zt:ps-(--size-2-3) zt:text-sm zt:in-[.zt-sheet]:min-h-(--touch-size-m) zt:in-[.zt-sheet]:text-base",
    disabled ? "zt:text-muted-foreground" : "zt:hover:bg-muted",
    "zt:data-highlighted:bg-muted",
    className,
  );

interface RowShellProps extends HTMLAttributes<HTMLDivElement> {
  rowKey: string;
  selected: boolean;
  icon?: IconName;
  leading?: ReactNode;
  end?: ReactNode;
}

function RowShell({
  rowKey,
  selected,
  icon,
  leading,
  end,
  className,
  children,
  ...rest
}: RowShellProps) {
  const { ref, id, highlighted, disabled, activate } = useRowSlot(rowKey);

  return (
    <div
      ref={ref}
      id={id}
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      data-highlighted={highlighted ? "" : undefined}
      onClick={activate}
      {...rest}
      className={rowBox(disabled, className)}
    >
      {leading ?? (
        <Icon
          name={icon ?? "check"}
          size="s"
          className={cn("zt:shrink-0", !icon && "zt:invisible")}
        />
      )}
      <span
        className={cn(
          "zt:truncate",
          end != null && end !== false && end !== "" && "zt:min-w-0 zt:flex-1",
        )}
      >
        {children}
      </span>
      {end}
    </div>
  );
}

export interface ChooserItemProps
  extends HTMLAttributes<HTMLDivElement>, Pick<RowShellProps, "leading"> {
  value: string;
  icon?: IconName;
  end?: ReactNode;
  emphasizeSelected?: boolean;
}

function Item({
  value,
  icon,
  emphasizeSelected,
  className,
  ...rest
}: ChooserItemProps) {
  const { selected } = useChooser();
  const ticked = selected.includes(value);

  return (
    <RowShell
      rowKey={chooserItemKey(value)}
      selected={ticked}
      icon={icon ?? (ticked ? "check" : undefined)}
      data-selected={ticked ? "" : undefined}
      {...rest}
      className={cn(
        "zt:data-hidden:text-(--text-faint) zt:data-hidden:[--icon-color:var(--text-faint)] zt:data-dragging:opacity-50",
        emphasizeSelected && "zt:data-selected:font-medium",
        className,
      )}
    />
  );
}

export interface ChooserActionProps
  extends
    Omit<HTMLAttributes<HTMLDivElement>, "id">,
    Pick<RowShellProps, "leading" | "end"> {
  id: string;
  icon?: IconName;
}

function Action({ id, icon, ...rest }: ChooserActionProps) {
  return (
    <RowShell
      rowKey={chooserActionKey(id)}
      selected={false}
      icon={icon}
      {...rest}
    />
  );
}

export interface ChooserPageProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  "children"
> {
  children: (page: string) => ReactNode;
}

function Page({ children, ...rest }: ChooserPageProps) {
  const { page } = useChooserSession();
  if (page === null) return null;
  return (
    <PageBody key={page} {...rest}>
      <ChooserLevelContext value={page}>{children(page)}</ChooserLevelContext>
    </PageBody>
  );
}

function PageBody({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const page = ref.current;
    const field = openingField(
      page,
      "input:not([type=checkbox]):not([type=range]), textarea, select",
    );
    (field ?? page)?.focus();
    if (
      field instanceof HTMLInputElement ||
      field instanceof HTMLTextAreaElement
    )
      field.select();
  }, []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      data-chooser-page=""
      {...rest}
      className={cn(
        "zt:flex zt:min-h-0 zt:flex-col zt:overflow-y-auto zt:outline-none",
        className,
      )}
    />
  );
}

/**
 * The text of a field on a Chooser page: `saved` until the user types, then the typed draft. `commit` gives the draft to `save`, and does nothing without one. The draft ends when `save` returns `true`, and stays in the field when it returns `false`. The field calls `commit` from its own blur and Enter handlers, and the hook calls it as the page unmounts, which fires no blur. `save` uses the text that it receives, which can be newer than the rendered `text`.
 */
export function useChooserPageText(
  saved: string,
  save: (typed: string) => boolean,
): [text: string, setText: (next: string) => void, commit: () => void] {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = useRef<string | null>(null);
  const latest = useRef(save);
  useLayoutEffect(() => {
    latest.current = save;
  });
  const setText = useCallback((next: string | null) => {
    typed.current = next;
    setDraft(next);
  }, []);
  const commit = useCallback(() => {
    if (typed.current !== null && latest.current(typed.current)) setText(null);
  }, [setText]);
  useEffect(() => commit, [commit]);
  return [draft ?? saved, setText, commit];
}

function PageGone() {
  const { back } = useChooserSession();
  useLayoutEffect(() => back(), [back]);
  return null;
}

export const chooserIconButton = lazyClasses(() =>
  cn(
    "zt-chooser-icon zt:flex zt:shrink-0 zt:cursor-(--cursor) zt:items-center zt:justify-center zt:rounded-(--clickable-icon-radius) zt:[corner-shape:var(--corner-shape)] zt:px-(--size-2-3) zt:py-(--size-2-2) zt:text-(--icon-color) zt:hover:bg-(--background-modifier-hover) zt:hover:text-(--icon-color-hover) zt:focus-visible:shadow-focus zt:focus-visible:outline-none zt:[&_svg]:opacity-(--icon-opacity) zt:hover:[&_svg]:opacity-(--icon-opacity-hover)",
  ),
);

const PAGE_TITLE = lazyClasses(() =>
  cn(
    "zt:flex zt:min-w-0 zt:flex-1 zt:items-center zt:gap-(--size-4-1) zt:rounded-(--radius-s) zt:p-(--size-2-2) zt:text-(length:--font-ui-small) zt:font-medium zt:text-foreground",
  ),
);

export interface ChooserPageHeaderProps {
  title: string;
  backLabel: string;
  closeLabel: string;
  actions?: ReactNode;
}

function PageHeader({
  title,
  backLabel,
  closeLabel,
  actions,
}: ChooserPageHeaderProps) {
  const { close, pagesOnly } = useChooser();
  const { back, depth } = useChooserSession();
  const shown = useLevelShown();
  const inSheet = useInSheet();
  const goesBack = depth > (pagesOnly ? 1 : 0);
  if (!shown) return null;
  if (inSheet)
    return (
      <SheetHeader
        title={title}
        back={goesBack ? { label: backLabel, run: back } : undefined}
        actions={
          <>
            {actions}
            <SheetButton icon="x" label={closeLabel} onClick={close} />
          </>
        }
      />
    );
  return (
    <div
      data-chooser-page-header=""
      className="zt:flex zt:shrink-0 zt:items-center zt:gap-(--size-4-1) zt:p-(--size-4-1)"
    >
      {!goesBack ? (
        <span className={PAGE_TITLE()} data-chooser-page-title="">
          <span className="zt:truncate">{title}</span>
        </span>
      ) : (
        <button
          type="button"
          className={cn(
            PAGE_TITLE(),
            "zt-chooser-page-back zt:cursor-(--cursor) zt:hover:bg-(--background-modifier-hover)",
          )}
          data-chooser-page-back=""
          {...tooltipAttrs(backLabel)}
          onClick={back}
        >
          <Icon
            name="chevron-left"
            size="s"
            className="zt:shrink-0 zt:text-muted-foreground"
          />
          <span className="zt:truncate">{title}</span>
        </button>
      )}
      {actions}
      <button
        type="button"
        className={chooserIconButton()}
        data-chooser-page-close=""
        {...tooltipAttrs(closeLabel)}
        onClick={close}
      >
        <Icon name="x" size="s" />
      </button>
    </div>
  );
}

function PageForm({ className, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      {...rest}
      className={cn(
        "zt:flex zt:flex-col zt:gap-(--size-4-2) zt:px-(--size-4-2) zt:pt-(--size-4-1) zt:pb-(--size-4-2) zt:text-(length:--font-ui-small)",
        className,
      )}
    />
  );
}

export interface ChooserPageFieldProps {
  label: string;
  description?: ReactNode;
  invalid?: boolean;
  after?: ReactNode;
  inline?: boolean;
  labelId?: string;
  children: ReactNode;
}

function PageField({
  label,
  description,
  invalid,
  inline,
  labelId,
  after,
  children,
}: ChooserPageFieldProps) {
  return (
    <Field
      layout={inline ? "inline" : "stacked"}
      label={label}
      hint={invalid ? undefined : description}
      error={invalid ? description : undefined}
      labelId={labelId}
      after={after}
    >
      {children}
    </Field>
  );
}

export interface ChooserPageMenuItem {
  title: string;
  icon: IconName;
  checked?: boolean;
  warning?: boolean;
  disabled?: boolean;
  hook?: string;
  onSelect: () => void;
}

export interface ChooserPageMenuProps {
  label: string;
  items: readonly ChooserPageMenuItem[];
}

function PageMenu({ label, items }: ChooserPageMenuProps) {
  const id = useUniqueId();
  const button = useRef<HTMLButtonElement>(null);
  const menu = useRef<PinnedPopoverHandle>(null);
  return (
    <>
      <button
        ref={button}
        type="button"
        id={`${id}-button`}
        onClick={() => menu.current?.toggle()}
        className={chooserIconButton()}
        data-chooser-page-menu=""
        {...tooltipAttrs(label)}
      >
        <Icon name="more-horizontal" size="s" />
      </button>
      <PinnedPopover
        anchor={button}
        handle={menu}
        id={id}
        role="menu"
        aria-labelledby={`${id}-button`}
        className={cn(
          "zt:flex zt:min-w-45 zt:flex-col zt:p-(--size-4-1)",
          surface({ variant: "menu" }),
        )}
      >
        {items.map((item, index) => (
          <Fragment key={item.title}>
            {item.warning && index > 0 && !items[index - 1]!.warning && (
              <Separator />
            )}
            <button
              type="button"
              role="menuitem"
              disabled={item.disabled}
              data-chooser-page-menu-item={item.hook}
              className={cn(
                "zt-chooser-page-menu-item",
                rowBox(item.disabled ?? false, "zt:w-full zt:text-start"),
                item.warning && !item.disabled && "zt:text-(--text-error)",
              )}
              onClick={() => {
                menu.current?.hide();
                item.onSelect();
              }}
            >
              <Icon name={item.icon} size="s" className="zt:shrink-0" />
              <span className="zt:min-w-0 zt:flex-1 zt:truncate">
                {item.title}
              </span>
              {item.checked && (
                <Icon name="check" size="s" className="zt:shrink-0" />
              )}
            </button>
          </Fragment>
        ))}
      </PinnedPopover>
    </>
  );
}

Chooser.Trigger = Trigger;
Chooser.Popup = Popup;
Chooser.Input = Input;
Chooser.List = List;
Chooser.Item = Item;
Chooser.Action = Action;
Chooser.Page = Page;
Chooser.PageHeader = PageHeader;
Chooser.PageForm = PageForm;
Chooser.PageField = PageField;
Chooser.PageGone = PageGone;
Chooser.PageMenu = PageMenu;
