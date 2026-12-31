import type {
  ContentNode,
  Contribution,
  DrawnContent,
  DrawnMount,
  SidebarTab,
} from "#/core/extensions/contribution.ts";
import type { PdfEngine, PdfReader } from "#/core/index.ts";
import type { Mounted } from "#test/reader.ts";

import {
  cell,
  contributeEach,
  countsOf,
  oneOfEach,
  valuesBy,
  wideFrame,
} from "#test/contributions.ts";
import {
  addStyle,
  fixtureSource,
  installStyles,
  mountFixture,
  pause,
  testEngine,
  until,
  within,
} from "#test/reader.ts";

export interface ContributionsReport {
  readonly content: {
    readonly keptByReplace: boolean;
    readonly replaced: readonly string[];
    readonly leftByReplace: number;
    readonly moved: readonly string[];
    readonly inNewWindow: readonly boolean[];
    readonly disposed: readonly string[];
    readonly leftByDispose: number;
  };
  readonly disposedByItsBlur: {
    readonly log: readonly string[];
    readonly left: number;
  };
  readonly endedInItsMount: Readonly<Record<EndInMount, readonly string[]>>;
  readonly failedInItsAttach: readonly string[];
  readonly frame: {
    readonly log: readonly string[];
    readonly listeners: number;
  };
  readonly saves: Readonly<Record<SaveCase, readonly string[]>>;
  readonly failures: Readonly<Record<How, Failure>>;
}

type How = "throws" | "rejects";

type EndInMount =
  | "dispose"
  | "replace"
  | "disconnect"
  | "failure"
  | "window move";

type SaveCase =
  | "message"
  | "closed"
  | "takenAway"
  | "moved"
  | "laterCard"
  | "ended"
  | "failed"
  | "ownDispose"
  | "ownReplace"
  | "rejects"
  | "rejectsLate"
  | "neverSettles";

interface Added {
  readonly contributions: readonly number[];
  readonly layers: number;
  readonly buttons: number;
  readonly nodes: number;
}

interface Failure {
  readonly reports: readonly { extension?: string; phase: string }[];
  readonly before: Added;
  readonly after: Added;
  readonly afterMore: Added;
  readonly other: readonly [before: Added, after: Added];
  readonly unmounted: number;
  readonly disposed: number;
}

/** The browser sends no blur in the hidden window of this test, so the unmount calls `onBlur`. */
function fieldNode(
  name: string,
  log: string[],
  onBlur: () => void = () => {},
): ContentNode {
  return {
    mount: (container) => {
      log.push(`mount ${name}`);
      container.append(document.createElement("input"));
      return {
        save: null,
        unmount: () => {
          const where = container.isConnected ? "in" : "out of";
          log.push(`unmount ${name} ${where} the page`);
          container.replaceChildren();
          onBlur();
        },
      };
    },
  };
}

const nodesOf = (reader: PdfReader, extension: string) => [
  ...reader.root.querySelectorAll<HTMLElement>(
    `div[data-zpr-extension="${extension}"]`,
  ),
];

function show(
  reader: PdfReader,
  content: DrawnContent | null,
  contentFrame: Parameters<DrawnContent["mount"]>[1] = wideFrame,
): DrawnMount | undefined {
  const place = reader.root.ownerDocument.createElement("div");
  reader.root.append(place);
  return content?.mount(place, contentFrame);
}

function extend({ extensions }: Mounted, id: string): PdfReader {
  const readers: PdfReader[] = [];
  extensions.add(
    { id, attach: ({ reader }) => void readers.push(reader) },
    { host: null, subpath: null },
  );
  return readers[0]!;
}

const tabWith = (content: ContentNode) =>
  oneOfEach(() => {}, content)["sidebar-tab"];
const shownTab = (reader: PdfReader) =>
  reader.contributed.get()["sidebar-tab"][0]!.value.content;

function openWindow(): Disposable & { readonly document: Document } {
  const frame = document.createElement("iframe");
  addStyle(frame, "width: 800px; height: 600px; border: 0;");
  document.body.append(frame);
  return {
    document: frame.contentDocument!,
    [Symbol.dispose]: () => frame.remove(),
  };
}

function content(engine: PdfEngine): ContributionsReport["content"] {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
  });
  const { reader, element } = mounted;
  const log: string[] = [];
  const first = fieldNode("first", log);
  const own = extend(mounted, "notes").contribute(
    "sidebar-tab",
    tabWith(first),
  );
  show(reader, shownTab(reader));
  const field = nodesOf(reader, "notes")[0]!.firstChild;
  own.replace(tabWith(first));
  const keptByReplace = nodesOf(reader, "notes")[0]?.firstChild === field;
  own.replace(tabWith(fieldNode("second", log)));
  const leftByReplace = nodesOf(reader, "notes").length;
  show(reader, shownTab(reader));
  const replaced = log.splice(0);

  using other = openWindow();
  other.document.body.append(element);
  reader.windowMigrated();
  const moved = log.splice(0);
  const inNewWindow = nodesOf(reader, "notes").map(
    (node) =>
      node.ownerDocument === other.document &&
      node instanceof other.document.defaultView!.HTMLElement,
  );
  own[Symbol.dispose]();
  return {
    keptByReplace,
    replaced,
    leftByReplace,
    moved,
    inNewWindow,
    disposed: log.splice(0),
    leftByDispose: nodesOf(reader, "notes").length,
  };
}

function disposedByItsBlur(
  engine: PdfEngine,
): ContributionsReport["disposedByItsBlur"] {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
  });
  const { reader, element } = mounted;
  const log: string[] = [];
  const field = fieldNode("field", log, () => {
    own.replace(tabWith(field));
    own[Symbol.dispose]();
  });
  const own = extend(mounted, "notes").contribute(
    "sidebar-tab",
    tabWith(field),
  );
  show(reader, shownTab(reader));
  using other = openWindow();
  other.document.body.append(element);
  reader.windowMigrated();
  return { log, left: nodesOf(reader, "notes").length };
}

async function endedInItsMount(
  engine: PdfEngine,
): Promise<ContributionsReport["endedInItsMount"]> {
  const trial = async (
    end: (trial: {
      readonly mounted: Mounted;
      readonly own: PdfReader;
      readonly tab: Contribution<SidebarTab>;
      readonly disconnect: () => void;
    }) => void,
  ): Promise<readonly string[]> => {
    using mounted = mountFixture(engine, {
      source: fixtureSource("pdf-reader/navigation.pdf"),
    });
    const { reader, extensions } = mounted;
    const log: string[] = [];
    const readers: PdfReader[] = [];
    const extension = {
      id: "notes",
      attach: ({ reader: own }: { readonly reader: PdfReader }) =>
        void readers.push(own),
    };
    extensions.add(extension, { host: null, subpath: null });
    const own = readers[0]!;
    let mounts = 0;
    const tab = own.contribute(
      "sidebar-tab",
      tabWith({
        mount: () => {
          const name = ++mounts;
          if (name === 1)
            end({
              mounted,
              own,
              tab,
              disconnect: () => extensions.remove(extension),
            });
          return {
            save: () => void log.push(`save ${name}`),
            unmount: () => void log.push(`unmount ${name}`),
          };
        },
      }),
    );
    await show(reader, shownTab(reader))?.saveAndUnmount();
    return [...log, `${nodesOf(reader, "notes").length} left`];
  };
  const other = fieldNode("other", []);
  using frame = openWindow();
  return {
    dispose: await trial(({ tab }) => tab[Symbol.dispose]()),
    replace: await trial(({ tab }) => tab.replace(tabWith(other))),
    disconnect: await trial(({ disconnect }) => disconnect()),
    failure: await trial(({ mounted: { reader }, own }) => {
      const fails = () => {
        throw new Error("fails");
      };
      own.contribute("commands", oneOfEach(fails, other).commands);
      reader.contributed.get().commands[0]!.value[0]!.run(reader.root);
    }),
    "window move": await trial(({ mounted }) => {
      frame.document.body.append(mounted.element);
      mounted.reader.windowMigrated();
    }),
  };
}

function failedInItsAttach(engine: PdfEngine): readonly string[] {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
  });
  const { extensions, host } = mounted;
  const log: string[] = [];
  extensions.add(
    {
      id: "notes",
      attach: ({ reader }) => {
        const { card } = oneOfEach(() => {}, fieldNode("card", []));
        const closed = () => {
          throw new Error("fails");
        };
        reader.contribute("card", { ...card, closed });
        reader.contribute("card", card);
        return { [Symbol.dispose]: () => void log.push("dispose") };
      },
    },
    { host: null, subpath: null },
  );
  return [...host.reports.map(({ phase }) => phase), ...log];
}

async function frameOf(
  engine: PdfEngine,
): Promise<ContributionsReport["frame"]> {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
  });
  const { reader } = mounted;
  const log: string[] = [];
  extend(mounted, "notes").contribute(
    "sidebar-tab",
    tabWith({
      mount: (_container, { form, shown }) => {
        const tell = () => void log.push(`${form.get()} ${shown.get()}`);
        tell();
        form.subscribe(tell);
        shown.subscribe(tell);
        return { save: null, unmount: () => {} };
      },
    }),
  );
  const form = cell<"narrow" | "wide">("wide");
  const shown = cell(true);
  const mount = show(reader, shownTab(reader), { form, shown });
  form.set("narrow");
  shown.set(false);
  await mount?.saveAndUnmount();
  form.set("wide");
  return { log, listeners: form.listeners.size + shown.listeners.size };
}

function cardWithTypedWords(
  engine: PdfEngine,
  save: () => void | Promise<void>,
) {
  const mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
  });
  const { reader } = mounted;
  const log: string[] = [];
  const own = extend(mounted, "notes");
  const card = own.contribute("card", {
    ...oneOfEach(() => {}, fieldNode("field", [])).card,
    body: {
      mount: (container) => {
        const field = document.createElement("textarea");
        container.append(field);
        return {
          save: () => {
            log.push(`save ${field.value}`);
            return save();
          },
          unmount: () => {
            log.push("unmount");
            container.replaceChildren();
          },
        };
      },
    },
    closed: () => void log.push("closed"),
  });
  const { value } = reader.contributed.get().card[0]!;
  const mount = show(reader, value.body)!;
  const field = () => reader.root.querySelector("textarea");
  field()!.value = "river";
  return {
    mounted,
    reader,
    own,
    card,
    close: value.closed,
    mount,
    log,
    look: async () => {
      await pause(0);
      const [card] = reader.contributed.get().card;
      log.push(
        `${field()?.value ?? "no field"}, ${card?.value.name ?? "no card"}`,
      );
    },
    [Symbol.dispose]: () => mounted[Symbol.dispose](),
  };
}

async function saves(engine: PdfEngine): Promise<ContributionsReport["saves"]> {
  const trial = async (
    act: (
      trial: ReturnType<typeof cardWithTypedWords>,
      save: PromiseWithResolvers<void>,
    ) => void | Promise<void>,
  ): Promise<readonly string[]> => {
    const save = Promise.withResolvers<void>();
    using open = cardWithTypedWords(engine, () => save.promise);
    await act(open, save);
    await open.look();
    return [...open.log];
  };
  const other = (open: ReturnType<typeof cardWithTypedWords>) =>
    extend(open.mounted, "other");
  return {
    message: await trial((open) => {
      const { message } = oneOfEach(() => {}, fieldNode("none", []));
      other(open).contribute("message", message);
    }),
    closed: await trial(async ({ close, look, log }, save) => {
      close();
      close();
      await look();
      save.resolve();
      await until("the close", () => log.includes("closed"));
    }),
    takenAway: await trial(async ({ mount, look }, save) => {
      const left = mount.saveAndUnmount();
      await look();
      save.resolve();
      await left;
    }),
    moved: await trial(async (open, save) => {
      using popout = openWindow();
      popout.document.body.append(open.mounted.element);
      open.reader.windowMigrated();
      await open.look();
      save.resolve();
      await until("the move", () => open.log.includes("unmount"));
      await open.look();
    }),
    laterCard: await trial(async (open, save) => {
      const { card } = oneOfEach(() => {}, fieldNode("later", open.log));
      other(open).contribute("card", { ...card, name: "Later" });
      await open.look();
      save.resolve();
      await until("the close", () => open.log.includes("closed"));
    }),
    ended: await trial(({ reader, log }) => {
      reader[Symbol.dispose]();
      log.push("ended");
    }),
    failed: await trial(({ reader, own, log }) => {
      own.contribute("commands", [
        {
          ...oneOfEach(() => {}, fieldNode("none", [])).commands[0]!,
          run: () => {
            throw new Error("fails");
          },
        },
      ]);
      reader.contributed.get().commands[0]!.value[0]!.run(reader.root);
      log.push("failed");
    }),
    ownDispose: await trial(({ card }) => card[Symbol.dispose]()),
    ownReplace: await trial(({ card }) =>
      card.replace(oneOfEach(() => {}, fieldNode("other", [])).card),
    ),
    rejects: await trial(async (open, save) => {
      open.own.contribute("sidebar-tab", tabWith(fieldNode("list", open.log)));
      open.close();
      save.reject(new Error("The words are not saved"));
      await until("the report", () => open.mounted.host.reports.length > 0);
      const { reports } = open.mounted.host;
      open.log.push(
        `${reports.map(({ phase }) => phase).join()}, ${open.reader.contributed.get()["sidebar-tab"].length} tab`,
      );
    }),
    rejectsLate: await trial(async (open, save) => {
      open.reader[Symbol.dispose]();
      save.reject(new Error("The words are not saved"));
      await open.look();
      const { reports } = open.mounted.host;
      open.log.push(reports.map(({ phase }) => phase).join());
    }),
    neverSettles: await trial(async (open) => {
      open.close();
      await open.look();
      await until("the limit", () => open.log.includes("closed"));
    }),
  };
}

async function failure(engine: PdfEngine, how: How): Promise<Failure> {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
  });
  const { reader, host, extensions } = mounted;
  await within("ready", reader.whenReady());
  await within("settled", reader.settled());
  let unmounted = 0;
  let disposed = 0;
  const adds = (id: string, called: () => void | Promise<void>) => {
    const late: PdfReader[] = [];
    const add = (own: PdfReader) => {
      contributeEach(
        own,
        oneOfEach(called, {
          mount: () => ({
            save: null,
            unmount: () => {
              if (id === "failing") unmounted++;
            },
          }),
        }),
      );
      for (const page of own.renderedPages()) page.layer("marks");
      const button = document.createElement("button");
      button.dataset.of = id;
      own.slot("toolbar-end").append(button);
    };
    extensions.add(
      {
        id,
        attach: ({ reader: own }) => {
          late.push(own);
          add(own);
          return {
            [Symbol.dispose]: () => {
              disposed++;
            },
          };
        },
      },
      { host: null, subpath: null },
    );
    const valueOf = valuesBy(reader.contributed.get(), id);
    show(reader, valueOf("tools")[0]!.options);
    show(reader, valueOf("card").body);
    show(reader, valueOf("sidebar-tab").content);
    return () => add(late[0]!);
  };
  const count = (selector: string) =>
    reader.root.querySelectorAll(selector).length;
  const added = (id: string): Added => ({
    contributions: countsOf(reader, id),
    layers: count(`[data-zpr-layer="${id}/marks"]`),
    buttons: count(`button[data-of="${id}"]`),
    nodes: count(`div[data-zpr-extension="${id}"]:not([data-zpr-slot] *)`),
  });

  adds("other", () => {});
  const addMore = adds("failing", () => {
    if (how === "throws") throw new Error("fails");
    return Promise.reject(new Error("fails"));
  });
  const before = added("failing");
  const other = added("other");
  valuesBy(reader.contributed.get(), "failing")("tools")[0]!.held(true);
  await until("the failing extension is gone", () => host.reports.length > 0);
  const after = added("failing");
  addMore();
  return {
    reports: host.reports.map(({ extension, phase }) => ({ extension, phase })),
    before,
    after,
    afterMore: added("failing"),
    other: [other, added("other")],
    unmounted,
    disposed,
  };
}

export async function run(): Promise<ContributionsReport> {
  installStyles();
  using engine = testEngine();
  return {
    content: content(engine),
    disposedByItsBlur: disposedByItsBlur(engine),
    endedInItsMount: await endedInItsMount(engine),
    failedInItsAttach: failedInItsAttach(engine),
    frame: await frameOf(engine),
    saves: await saves(engine),
    failures: {
      throws: await failure(engine, "throws"),
      rejects: await failure(engine, "rejects"),
    },
  };
}
