import type { Scope } from "effect";
import { Effect, Queue, Stream } from "effect";

export interface FocusWindow {
  readonly document: {
    hasFocus(): boolean;
    readonly visibilityState: DocumentVisibilityState;
  };
  addEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: AddEventListenerOptions,
  ): void;
  removeEventListener(
    type: string,
    listener: (event: Event) => void,
    options?: EventListenerOptions,
  ): void;
}

export interface WindowChange {
  readonly _tag: string;
  readonly window?: FocusWindow;
}

const INPUT_EVENTS = ["keydown", "pointerdown", "pointermove", "wheel"];
const INPUT_OPTIONS = { capture: true, passive: true };
const INPUT_SAMPLE_MS = 10_000;

interface HostWindows {
  readonly main: FocusWindow;
  readonly active: () => FocusWindow;
}

const hostWindows = (): HostWindows => ({
  main: window,
  active: () => activeWindow,
});

interface AppWindows extends HostWindows {
  readonly changes: Stream.Stream<WindowChange>;
  readonly open: Effect.Effect<Iterable<FocusWindow>>;
}

const watchWindows = (
  { changes, open, main, active }: AppWindows,
  listen: {
    readonly types: readonly string[];
    readonly options?: AddEventListenerOptions;
    readonly onEvent: (
      win: FocusWindow,
      event: Event,
      windows: ReadonlySet<FocusWindow>,
    ) => void;
    readonly onChange: (windows: ReadonlySet<FocusWindow>) => void;
  },
): Effect.Effect<ReadonlySet<FocusWindow>, never, Scope.Scope> =>
  Effect.gen(function* () {
    const windows = new Set<FocusWindow>([main]);
    const watched = new Map<FocusWindow, () => void>();
    const watch = (win: FocusWindow) => {
      if (watched.has(win)) return;
      const listener = (event: Event) => listen.onEvent(win, event, windows);
      const close = () => remove(win);
      win.addEventListener("blur", addActive);
      if (win !== main) win.addEventListener("pagehide", close);
      for (const type of listen.types)
        win.addEventListener(type, listener, listen.options);
      watched.set(win, () => {
        win.removeEventListener("blur", addActive);
        win.removeEventListener("pagehide", close);
        for (const type of listen.types)
          win.removeEventListener(type, listener, listen.options);
      });
    };
    const unwatch = (win: FocusWindow) => {
      watched.get(win)?.();
      watched.delete(win);
    };
    const add = (win: FocusWindow) => {
      windows.add(win);
      watch(win);
      listen.onChange(windows);
    };
    const remove = (win: FocusWindow) => {
      windows.delete(win);
      unwatch(win);
      listen.onChange(windows);
    };
    const addActive = () => {
      const win = active();
      if (!windows.has(win)) add(win);
    };
    for (const win of yield* open) windows.add(win);
    windows.add(active());
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        for (const win of windows) watch(win);
      }),
      () =>
        Effect.sync(() => {
          for (const win of watched.keys()) unwatch(win);
        }),
    );
    yield* Stream.runForEach(changes, (change) =>
      Effect.sync(() => {
        const changed = change.window;
        if (!changed) return;
        if (change._tag === "window-open") add(changed);
        else if (change._tag === "window-close") remove(changed);
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    return windows;
  });

export const windowFocus = (
  changes: Stream.Stream<WindowChange>,
  open: Effect.Effect<Iterable<FocusWindow>>,
  host = hostWindows(),
): Stream.Stream<boolean> =>
  Stream.callback<boolean>(
    (queue) =>
      Effect.gen(function* () {
        const check = (windows: ReadonlySet<FocusWindow>) =>
          Queue.offerUnsafe(
            queue,
            [...windows].some(
              ({ document }) =>
                // Android keeps the focus of the document while another app covers Obsidian.
                document.hasFocus() && document.visibilityState === "visible",
            ),
          );
        const windows = yield* watchWindows(
          { changes, open, ...host },
          {
            types: ["focus", "blur", "visibilitychange"],
            onEvent: (_win, _event, windows) => check(windows),
            onChange: check,
          },
        );
        check(windows);
      }),
    { bufferSize: 1, strategy: "sliding" },
  ).pipe(Stream.changes);

export const windowInput = (
  changes: Stream.Stream<WindowChange>,
  open: Effect.Effect<Iterable<FocusWindow>>,
  host = hostWindows(),
): Stream.Stream<void> =>
  Stream.callback<void>(
    (queue) => {
      const sampled = new WeakMap<FocusWindow, number>();
      return watchWindows(
        { changes, open, ...host },
        {
          types: INPUT_EVENTS,
          options: INPUT_OPTIONS,
          onEvent: (win, event) => {
            const last = sampled.get(win);
            if (last !== undefined && event.timeStamp - last < INPUT_SAMPLE_MS)
              return;
            sampled.set(win, event.timeStamp);
            Queue.offerUnsafe(queue, undefined);
          },
          onChange: () => {},
        },
      );
    },
    { bufferSize: 1, strategy: "sliding" },
  );
