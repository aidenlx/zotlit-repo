import type { KeptState } from "#/core/state/atoms.ts";
import type { ReaderIntent, ReaderState, ReaderZoom } from "#/core/types.ts";

function patch<T extends object>(value: T, changes: Partial<T>): T {
  for (const key of Object.keys(changes) as (keyof T)[]) {
    if (!Object.is(value[key], changes[key])) return { ...value, ...changes };
  }
  return value;
}

export function loading(state: KeptState): KeptState {
  return patch(state, {
    status: "loading",
    failure: null,
    passwordRetry: false,
  });
}

export function askPassword(state: KeptState, retry: boolean): KeptState {
  return patch(state, {
    status: "password",
    failure: null,
    passwordRetry: retry,
  });
}

export function fail(
  state: KeptState,
  failure: NonNullable<ReaderState["failure"]>,
): KeptState {
  const same =
    state.failure?.reason === failure.reason &&
    state.failure.message === failure.message;
  return patch(state, {
    status: "failed",
    failure: same ? state.failure : failure,
    passwordRetry: false,
  });
}

export function ready(state: KeptState): KeptState {
  return patch(state, { status: "ready", failure: null });
}

export function opened(
  state: KeptState,
  document: {
    readonly pageCount: number;
    readonly labels: readonly string[] | null;
  },
): KeptState {
  const pageIndex = Math.min(state.pageIndex, document.pageCount - 1);
  return patch(state, {
    pageCount: document.pageCount,
    pageIndex,
    hasPageLabels: document.labels !== null,
    pageLabel: document.labels?.[pageIndex] ?? null,
  });
}

export function turned(
  state: KeptState,
  pageIndex: number,
  labels: readonly string[] | null,
): KeptState {
  return patch(state, { pageIndex, pageLabel: labels?.[pageIndex] ?? null });
}

export function scaled(
  state: KeptState,
  scale: number,
  zoom: ReaderZoom,
): KeptState {
  return patch(state, { scale, zoom });
}

/** The shell answers `open` of the sidebar and of the search. */
export function intended(state: KeptState, intent: ReaderIntent): KeptState {
  const { open: _list, ...sidebar } = intent.sidebar ?? {};
  const { open: _search, ...find } = intent.find ?? {};
  return patch(state, {
    zoom: intent.zoom ?? state.zoom,
    spread: intent.spread ?? state.spread,
    themed: intent.themed ?? state.themed,
    showPageLabels: intent.showPageLabels ?? state.showPageLabels,
    sidebar: patch<KeptState["sidebar"]>(state.sidebar, sidebar),
    find: patch<KeptState["find"]>(state.find, find),
  });
}
