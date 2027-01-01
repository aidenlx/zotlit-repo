import type {
  MountOptions,
  PdfEngine,
  PdfReader,
  ReaderPosition,
  ReaderState,
} from "#/core/index.ts";
import type { StoredPosition } from "#/core/persist/position.ts";
import type { TestHost } from "#test/host.ts";
import type { ShownPlace } from "#test/reader.ts";

import { testHost } from "#test/host.ts";
import {
  fixtureSource,
  frame,
  installStyles,
  mountFixture,
  placeOf,
  scrollHandled,
  stateWhere,
  testEngine,
  topEdge,
  within,
} from "#test/reader.ts";

type Kept = Pick<
  ReaderState,
  "pageIndex" | "spread" | "sidebar" | "zoom" | "themed" | "showPageLabels"
>;

export interface PersistReport {
  readonly before: Kept & { readonly scale: number; readonly top: number };
  readonly reopened: Kept & {
    readonly rootThemed: boolean;
    readonly top: number;
  };
  readonly otherFile: Pick<ReaderState, "spread" | "sidebar" | "pageIndex">;
  readonly embed: Pick<ReaderState, "spread" | "pageIndex"> & {
    readonly sidebarOpen: boolean;
    readonly positionsAfter: number;
    readonly storedSidebar: unknown;
    readonly sidebarAfter: unknown;
  };
  readonly stored: unknown;
  readonly twoViews: { readonly pageIndex: number };
  readonly scrolled: { readonly top: number; readonly stored: number };
  readonly returns: {
    readonly left: ShownPlace;
    readonly returned: ShownPlace;
    readonly aimed: ShownPlace;
    readonly opened: ShownPlace;
    readonly keptElsewhere: ShownPlace;
    readonly unkept: ShownPlace;
  };
}

function kept(state: ReaderState): Kept {
  return {
    pageIndex: state.pageIndex,
    spread: state.spread,
    sidebar: state.sidebar,
    zoom: state.zoom,
    themed: state.themed,
    showPageLabels: state.showPageLabels,
  };
}

async function firstVisit(
  engine: PdfEngine,
  host: TestHost,
): Promise<PersistReport["before"]> {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
    host,
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  reader.set({
    spread: "odd",
    themed: true,
    showPageLabels: false,
    sidebar: { open: true, panel: "outline", width: 220, place: "beside" },
  });
  reader.set({ zoom: 1.5 });
  await within(
    "zoom",
    stateWhere(reader, ({ scale }) => scale === 1.5),
  );
  await reader.navigate({ pageIndex: 4 });
  await within("settled", reader.settled());
  reader.container.scrollTop += 120;
  await within(
    "the scroll",
    stateWhere(reader, ({ pageIndex }) => pageIndex >= 4),
  );
  const state = reader.state.get();
  return {
    ...kept(state),
    scale: state.scale,
    top: topEdge(reader, state.pageIndex),
  };
}

function positions(host: TestHost): readonly StoredPosition[] {
  return (host.storage.get("positions") as StoredPosition[] | undefined) ?? [];
}

function storedAt(host: TestHost, pageIndex: number): Promise<void> {
  return storedWhere(host, (first) => first?.pageIndex === pageIndex);
}

function storedWhere(
  host: TestHost,
  test: (first: StoredPosition | undefined) => boolean,
): Promise<void> {
  const { promise, resolve } = Promise.withResolvers<void>();
  const { storage } = host;
  const at = () => test(positions(host).at(0));
  const set = storage.set.bind(storage);
  (storage as { set: typeof set }).set = (key, value) => {
    set(key, value);
    if (at()) resolve();
  };
  if (at()) resolve();
  return promise;
}

async function twoViews(engine: PdfEngine): Promise<PersistReport["twoViews"]> {
  const host = testHost("navigation.pdf");
  using first = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
    host,
  });
  using second = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
    host,
  });
  await within("first ready", first.reader.whenReady());
  await within("second ready", second.reader.whenReady());
  await first.reader.navigate({ pageIndex: 2 });
  await within("first settled", first.reader.settled());
  const stored = storedAt(host, 4);
  await second.reader.navigate({ pageIndex: 4 });
  await within("the position of the second view", stored);
  first[Symbol.dispose]();
  return { pageIndex: positions(host)[0]!.pageIndex };
}

async function scrolled(engine: PdfEngine): Promise<PersistReport["scrolled"]> {
  const host = testHost("navigation.pdf");
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
    host,
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await reader.navigate({ pageIndex: 2 });
  await within("settled", reader.settled());
  await within("the position of the page", storedAt(host, 2));
  const before = positions(host)[0]!.top;
  const saved = storedWhere(host, (first) => first?.top !== before);
  reader.container.scrollTop += 120;
  await within("the position of the scroll", saved);
  return {
    top: topEdge(reader, reader.state.get().pageIndex),
    stored: positions(host)[0]!.top,
  };
}

type Visit = Pick<MountOptions<null>, "subpath" | "place"> & {
  readonly act?: (reader: PdfReader) => Promise<void>;
};

async function visit(
  engine: PdfEngine,
  host: TestHost,
  { act, ...options }: Visit = {},
): Promise<ShownPlace> {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
    host,
    ...options,
  });
  const { reader } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  await act?.(reader);
  return placeOf(reader);
}

async function returns(engine: PdfEngine): Promise<PersistReport["returns"]> {
  const host = testHost("navigation.pdf");
  let place: ReaderPosition["place"] = null;
  const left = await visit(engine, host, {
    act: async (reader) => {
      reader.set({ zoom: 1.6 });
      await within(
        "zoom",
        stateWhere(reader, ({ scale }) => scale === 1.6),
      );
      await reader.navigate({ pageIndex: 1 });
      await within("settled", reader.settled());
      const handled = scrollHandled(reader.container);
      reader.container.scrollTop += 120;
      await within("the scroll", handled);
      place = reader.position()?.place ?? null;
    },
  });
  const kept = positions(host);
  const again = (options: Visit, stored = kept) => {
    host.storage.set("positions", stored);
    return visit(engine, host, options);
  };
  return {
    left,
    returned: await again({ subpath: "#page=2", place }),
    aimed: await again({ subpath: "#page=2" }),
    opened: await again({}),
    keptElsewhere: await again({ subpath: "#page=2", place }, [
      { ...kept[0]!, pageIndex: 4 },
    ]),
    unkept: await visit(engine, testHost("navigation.pdf"), {
      subpath: "#page=2",
      place,
    }),
  };
}

export async function run(): Promise<PersistReport> {
  installStyles();
  using engine = testEngine();
  const host = testHost("navigation.pdf");
  const first = await firstVisit(engine, host);

  using again = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
    host,
  });
  await within("ready", again.reader.whenReady());
  await within("settled", again.reader.settled());
  const reopenedState = again.reader.state.get();
  const reopened = {
    ...kept(reopenedState),
    rootThemed: again.reader.root.classList.contains("mod-themed"),
    top: topEdge(again.reader, reopenedState.pageIndex),
  };
  const stored = (host.storage.get("positions") as unknown[])[0];
  again[Symbol.dispose]();

  using other = mountFixture(engine, {
    source: fixtureSource("pdf-reader/chrome.pdf"),
    host,
  });
  await within("ready", other.reader.whenReady());
  const otherState = other.reader.state.get();

  const positionsBefore = (host.storage.get("positions") as unknown[]).length;
  using embed = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
    host,
    kind: "embed",
  });
  await within("ready", embed.reader.whenReady());
  await within("settled", embed.reader.settled());
  const handled = scrollHandled(embed.reader.container);
  embed.reader.container.scrollTop += 400;
  await within("the embed scroll", handled);
  const embedState = embed.reader.state.get();
  const storedSidebar = host.storage.get("sidebar");
  embed.reader.set({
    sidebar: { open: true, panel: "thumbnails", width: 260, place: "over" },
  });
  await frame();
  const positions = host.storage.get("positions") as {
    readonly fingerprint: string;
  }[];

  return {
    before: first,
    reopened,
    otherFile: {
      spread: otherState.spread,
      sidebar: otherState.sidebar,
      pageIndex: otherState.pageIndex,
    },
    embed: {
      spread: embedState.spread,
      pageIndex: embedState.pageIndex,
      sidebarOpen: embedState.sidebar.open,
      positionsAfter: positions.length - positionsBefore,
      storedSidebar,
      sidebarAfter: host.storage.get("sidebar"),
    },
    stored,
    twoViews: await twoViews(engine),
    scrolled: await scrolled(engine),
    returns: await returns(engine),
  };
}
