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

interface AppWindows {
  readonly changes: Stream.Stream<WindowChange>;
  readonly open: Effect.Effect<Iterable<FocusWindow>>;
  readonly main: FocusWindow;
}

const watchWindows = (
  { changes, open, main }: AppWindows,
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
    const listeners = new Map<FocusWindow, (event: Event) => void>();
    const watch = (win: FocusWindow) => {
      const listener = (event: Event) => listen.onEvent(win, event, windows);
      listeners.set(win, listener);
      for (const type of listen.types)
        win.addEventListener(type, listener, listen.options);
    };
    const unwatch = (win: FocusWindow) => {
      const listener = listeners.get(win);
      if (!listener) return;
      listeners.delete(win);
      for (const type of listen.types)
        win.removeEventListener(type, listener, listen.options);
    };
    for (const win of yield* open) windows.add(win);
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        for (const win of windows) watch(win);
      }),
      () =>
        Effect.sync(() => {
          for (const win of listeners.keys()) unwatch(win);
        }),
    );
    yield* Stream.runForEach(changes, (change) =>
      Effect.sync(() => {
        const changed = change.window;
        if (!changed) return;
        if (change._tag === "window-open") {
          windows.add(changed);
          watch(changed);
        } else if (change._tag === "window-close") {
          windows.delete(changed);
          unwatch(changed);
        } else return;
        listen.onChange(windows);
      }),
    ).pipe(Effect.forkScoped({ startImmediately: true }));
    return windows;
  });

export const windowFocus = (
  changes: Stream.Stream<WindowChange>,
  open: Effect.Effect<Iterable<FocusWindow>>,
  main: FocusWindow = window,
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
          { changes, open, main },
          {
            types: ["focus", "blur", "visibilitychange"],
            onEvent: (_win, _event, watched) => check(watched),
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
  main: FocusWindow = window,
): Stream.Stream<void> =>
  Stream.callback<void>(
    (queue) => {
      const sampled = new WeakMap<FocusWindow, number>();
      return watchWindows(
        { changes, open, main },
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
