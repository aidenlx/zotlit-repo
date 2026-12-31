import type {
  Range,
  VirtualItem,
  VirtualizerOptions,
} from "@tanstack/react-virtual";
import {
  defaultRangeExtractor,
  elementScroll,
  observeElementOffset,
  Virtualizer,
} from "@tanstack/react-virtual";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";

import { observeResize } from "@zotlit/obsidian-kit/observe-resize.ts";
import { yieldToMain } from "@zotlit/plugin-kernel/yield-to-main.ts";

const VIRTUAL_MIN_ENTRIES = 100;

const OVERSCAN = 8;

export interface MountedEntry {
  readonly index: number;
  readonly before: number;
}

export interface VirtualRows {
  readonly entries: readonly MountedEntry[];
  readonly after: number;
  readonly measure: (el: Element | null) => void;
  readonly list: (el: HTMLElement | null) => void;
  readonly scrollTo: (index: number) => boolean;
  readonly onFocus: (event: { target: EventTarget }) => void;
  readonly learned: ReadonlyMap<string, number>;
  readonly size: number | null;
  readonly complete: boolean;
}

export function flow(
  items: readonly { index: number; start: number; end: number }[],
  start: number,
  end: number,
): { entries: MountedEntry[]; after: number } {
  const entries: MountedEntry[] = [];
  let at = start;
  for (const item of items) {
    entries.push({ index: item.index, before: Math.max(0, item.start - at) });
    at = item.end;
  }
  return { entries, after: Math.max(0, end - at) };
}

export interface HeldRow {
  readonly index: number;
  readonly inside: number;
}

export function heldRow(
  items: readonly { index: number; start: number; end: number }[],
  offset: number,
): HeldRow | null {
  if (offset <= 0) return null;
  const under = items.find((item) => item.end > offset);
  return under ? { index: under.index, inside: offset - under.start } : null;
}

export function withPinned(range: Range, pinned: readonly number[]): number[] {
  const indexes = new Set(defaultRangeExtractor(range));
  for (const index of pinned)
    if (index >= 0 && index < range.count) indexes.add(index);
  return [...indexes].toSorted((a, b) => a - b);
}

export function screenRows(
  count: number,
  estimate: (index: number) => number,
  height: number,
): number {
  let filled = 0;
  for (let index = 0; index < count; index++) {
    filled += estimate(index);
    if (filled >= height) return index + 1;
  }
  return Math.max(1, count);
}

export function drawnRows({
  count,
  drawn,
  step,
  all,
}: {
  count: number;
  drawn: number;
  step: number;
  all: boolean;
}): number {
  return all ? count : Math.min(count, Math.max(drawn, step));
}

const LEARN_SAMPLES = 5;

export function learn(
  measured: readonly { kind: string; size: number }[],
): Map<string, number> {
  const sizes = Map.groupBy(measured, ({ kind }) => kind);
  const heights = new Map<string, number>();
  for (const [kind, entries] of sizes) {
    if (entries.length < LEARN_SAMPLES) continue;
    const sorted = entries.map(({ size }) => size).toSorted((a, b) => a - b);
    heights.set(kind, sorted[Math.floor(sorted.length / 2)]!);
  }
  return heights;
}

export function heldVirtualizer<V>(
  held: V | null,
  enabled: boolean,
  make: () => V,
): V | null {
  return held ?? (enabled ? make() : null);
}

type RowVirtualizer = Virtualizer<HTMLElement, Element>;

const MEASURING = new WeakSet<RowVirtualizer>();

function useLazyVirtualizer(
  windowMoves: number,
  options: Omit<
    VirtualizerOptions<HTMLElement, Element>,
    "observeElementOffset" | "scrollToFn"
  >,
): RowVirtualizer | null {
  const rerender = useReducer((count: number) => count + 1, 0)[1];
  const resolved: VirtualizerOptions<HTMLElement, Element> = {
    observeElementOffset,
    scrollToFn: elementScroll,
    ...options,
    onChange: (instance, sync) => {
      if (sync && !MEASURING.has(instance)) flushSync(rerender);
      else rerender();
      options.onChange?.(instance, sync);
    },
  };
  const [held, setHeld] = useState<RowVirtualizer | null>(null);
  const virtualizer = heldVirtualizer(held, options.enabled !== false, () => {
    const made: RowVirtualizer = new Virtualizer(resolved);
    const { measureElement } = made;
    made.measureElement = (node) => {
      MEASURING.add(made);
      try {
        measureElement(node);
      } finally {
        MEASURING.delete(made);
      }
    };
    made.shouldAdjustScrollPositionOnItemSizeChange = () => false;
    return made;
  });
  if (virtualizer !== held) setHeld(virtualizer);
  virtualizer?.setOptions(resolved);
  // TanStack Virtual listens in the window of the scroll element and attaches
  // again only when the element changes. A window move reruns `_didMount`,
  // whose cleanup lets go of the element, so `_willUpdate` attaches it in the
  // new window.
  useLayoutEffect(() => virtualizer?._didMount(), [virtualizer, windowMoves]);
  useLayoutEffect(() => virtualizer?._willUpdate());
  return virtualizer;
}

function marginOf(scroller: HTMLElement, list: Element): number {
  return Math.round(
    list.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top +
      scroller.scrollTop,
  );
}

const rowsInPage = (scroller: HTMLElement) =>
  [...scroller.querySelectorAll<HTMLElement>("[data-index]")].map((row) => {
    const start = marginOf(scroller, row);
    const size = row.getBoundingClientRect().height;
    return { index: Number(row.dataset.index), start, end: start + size, size };
  });

export function useVirtualRows({
  count,
  own,
  estimate,
  kindOf,
  keyOf,
  pinned,
  sticky,
  shape = "",
  all,
}: {
  count: number;
  own: HTMLElement | null;
  estimate: (index: number) => number;
  kindOf: (index: number) => string | null;
  keyOf: (index: number) => string;
  pinned: readonly number[];
  sticky: number;
  shape?: string;
  all: boolean;
}): VirtualRows {
  const [list, setList] = useState<HTMLElement | null>(null);
  const [focused, setFocused] = useState<string | null>(null);
  const [margin, setMargin] = useState(0);
  const [learned, setLearned] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );
  const samples = useRef(new Map<string, Map<VirtualItem["key"], number>>());
  const [initialHeight] = useState(
    () => (own?.win ?? activeWindow).innerHeight,
  );
  const enabled = !all && count > VIRTUAL_MIN_ENTRIES;
  const scroller = own;
  const [moves, setMoves] = useState(0);
  useLayoutEffect(
    () => own?.onWindowMigrated(() => setMoves((count) => count + 1)),
    [own],
  );

  const focusedIndex = useMemo(() => {
    if (focused === null) return -1;
    for (let index = 0; index < count; index++)
      if (keyOf(index) === focused) return index;
    return -1;
  }, [focused, count, keyOf]);
  const kept = useMemo(
    () => (focusedIndex === -1 ? pinned : [...pinned, focusedIndex]),
    [pinned, focusedIndex],
  );
  const deferred = useRef(false);
  const settling = useRef(false);
  const revealing = useRef(false);
  const rangeExtractor = useCallback(
    (range: Range) => withPinned(range, kept),
    [kept],
  );

  const estimateSize = useCallback(
    (index: number) => {
      const kind = kindOf(index);
      return (kind === null ? undefined : learned.get(kind)) ?? estimate(index);
    },
    [kindOf, learned, estimate],
  );
  const virtualizer = useLazyVirtualizer(moves, {
    count,
    enabled,
    getScrollElement: () => scroller,
    estimateSize,
    getItemKey: useCallback(
      (index: number) => keyOf(index),
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- a new estimate needs a new key function
      [keyOf, estimateSize],
    ),
    overscan: OVERSCAN,
    rangeExtractor,
    onChange: (v) => {
      if (!v.isScrolling) {
        revealing.current = false;
        if (deferred.current) {
          deferred.current = false;
          queueMicrotask(() => {
            settling.current = true;
            for (const el of v.elementsCache.values()) v.measureElement(el);
            settling.current = false;
          });
        }
      }
    },
    scrollMargin: margin,
    scrollPaddingStart: sticky,
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return;
      const observing = observeResize(el, [el], () =>
        cb({ width: el.clientWidth, height: el.clientHeight }),
      );
      return () => observing[Symbol.dispose]();
    },
    measureElement: (el, entry, instance) => {
      const index = instance.indexFromElement(el);
      const kept =
        instance.itemSizeCache.get(instance.options.getItemKey(index)) ??
        instance.options.estimateSize(index);
      if (instance.isScrolling && !revealing.current) {
        deferred.current = true;
        return kept;
      }
      const size =
        entry?.borderBoxSize[0]?.blockSize ??
        (revealing.current || settling.current
          ? el.getBoundingClientRect().height
          : kept);
      return size > 0 ? size : kept;
    },
    initialRect: { width: 0, height: initialHeight },
    initialOffset: () => scroller?.scrollTop ?? 0,
  });
  useLayoutEffect(() => {
    if (!enabled || !scroller || !list) return;
    const read = () => setMargin(marginOf(scroller, list));
    const observing = observeResize(scroller, [scroller], read);
    scroller.addEventListener("scroll", read, { passive: true });
    return () => {
      observing[Symbol.dispose]();
      scroller.removeEventListener("scroll", read);
    };
  }, [enabled, scroller, list, sticky]);

  const [crossing, setCrossing] = useState<{
    enabled: boolean;
    row: HeldRow | null;
  }>({ enabled, row: null });
  if (crossing.enabled !== enabled) {
    const rows = scroller ? rowsInPage(scroller) : [];
    setCrossing({ enabled, row: heldRow(rows, scroller?.scrollTop ?? 0) });
    const sizes = rows.flatMap(({ index, size }) => {
      const kind = index < count ? kindOf(index) : null;
      return kind === null ? [] : [{ kind, size }];
    });
    setLearned(new Map([...learn(sizes), ...learned]));
  }
  const movedFor = useRef(crossing);
  useLayoutEffect(() => {
    if (movedFor.current === crossing) return;
    movedFor.current = crossing;
    const { row } = crossing;
    if (!row || !scroller || !list) return;
    const item = virtualizer?.measurementsCache[row.index];
    const drawnRow = scroller.querySelector(`[data-index="${row.index}"]`);
    if (enabled && item)
      scroller.scrollTo({
        top:
          marginOf(scroller, list) -
          virtualizer.options.scrollMargin +
          item.start +
          row.inside,
      });
    else if (drawnRow)
      scroller.scrollTo({ top: marginOf(scroller, drawnRow) + row.inside });
  }, [crossing, enabled, scroller, list, virtualizer]);

  const held = useRef<HeldRow | null>(null);
  useLayoutEffect(() => {
    const row = held.current;
    held.current = null;
    const item = row && virtualizer?.measurementsCache[row.index];
    if (scroller && item) scroller.scrollTo({ top: item.start + row.inside });
  }, [learned, scroller, virtualizer]);

  // oxlint-disable-next-line react-hooks/exhaustive-deps -- runs after each draw on purpose
  useLayoutEffect(() => {
    if (!enabled || !virtualizer) return;
    for (const { index, key } of virtualizer.getVirtualItems()) {
      const kind = kindOf(index);
      const size = virtualizer.itemSizeCache.get(key);
      if (
        kind === null ||
        size === undefined ||
        size === 0 ||
        learned.has(kind)
      )
        continue;
      const sizes =
        samples.current.get(kind) ?? new Map<VirtualItem["key"], number>();
      sizes.set(key, size);
      samples.current.set(kind, sizes);
    }
    const next = learn(
      [...samples.current].flatMap(([kind, sizes]) =>
        [...sizes.values()].map((size) => ({ kind, size })),
      ),
    );
    if (next.size === 0) return;
    for (const kind of next.keys()) samples.current.delete(kind);
    if (scroller)
      held.current = heldRow(virtualizer.getVirtualItems(), scroller.scrollTop);
    setLearned(new Map([...learned, ...next]));
  });

  const heightsFollow = `${moves}\n${shape}`;
  const measuredShape = useRef(heightsFollow);
  useLayoutEffect(() => {
    if (measuredShape.current === heightsFollow) return;
    measuredShape.current = heightsFollow;
    samples.current.clear();
    setLearned(new Map());
    if (!virtualizer) return;
    virtualizer.measure();
    for (const el of virtualizer.elementsCache.values())
      virtualizer.measureElement(el);
  }, [heightsFollow, virtualizer]);

  const onFocus = useCallback(
    (event: { target: EventTarget }) => {
      const target = event.target;
      const entry =
        target instanceof Element
          ? target.closest<HTMLElement>("[data-index]")
          : null;
      const index = entry ? Number(entry.dataset.index) : -1;
      setFocused(index >= 0 && index < count ? keyOf(index) : null);
    },
    [count, keyOf],
  );

  const [drawn, setDrawn] = useState(0);
  const step = screenRows(count, estimateSize, initialHeight);
  const wasVirtual = virtualizer !== null;
  const shown = drawnRows({ count, drawn, step, all: all || wasVirtual });
  const complete = shown >= count;
  useEffect(() => {
    if (complete) return;
    let live = true;
    void yieldToMain().then(() => {
      if (live) setDrawn(shown + step);
    });
    return () => {
      live = false;
    };
  }, [complete, shown, step]);

  const scrollTo = useCallback(
    (index: number) => {
      if (!enabled || !virtualizer) return false;
      revealing.current = true;
      virtualizer.scrollToIndex(index, { align: "auto" });
      (own?.win ?? activeWindow).requestAnimationFrame(() => {
        if (!virtualizer.isScrolling) revealing.current = false;
      });
      return true;
    },
    [enabled, virtualizer, own],
  );

  if (!enabled || !virtualizer) {
    const entries = Array.from({ length: shown }, (_, index) => ({
      index,
      before: 0,
    }));
    let after = 0;
    for (let index = shown; index < count; index++)
      after += estimateSize(index);
    return {
      entries,
      after,
      measure: noMeasure,
      list: setList,
      scrollTo,
      onFocus,
      learned,
      size: null,
      complete,
    };
  }
  const { entries, after } = flow(
    virtualizer.getVirtualItems(),
    margin,
    margin + virtualizer.getTotalSize(),
  );
  return {
    entries,
    after,
    measure: virtualizer.measureElement,
    list: setList,
    scrollTo,
    onFocus,
    learned,
    size: virtualizer.getTotalSize(),
    complete,
  };
}

const noMeasure = () => {};
