import type { ContentNode } from "#/core/extensions/contribution.ts";
import type { PdfEngine, PdfReader } from "#/core/index.ts";
import type { Mounted } from "#test/reader.ts";

import { contributeEach, countsOf, oneOfEach } from "#test/contributions.ts";
import {
  addStyle,
  fixtureSource,
  installStyles,
  mountFixture,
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
  readonly failures: Readonly<Record<How, Failure>>;
}

type How = "throws" | "rejects";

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

/** `onBlur` runs in the unmount, as the `onBlur` of Preact does for a focused field. The browser sends no blur in the hidden window of this test. */
function fieldNode(
  name: string,
  log: string[],
  onBlur: () => void = () => {},
): ContentNode {
  return {
    mount: (container) => {
      log.push(`mount ${name}`);
      container.append(document.createElement("input"));
      return () => {
        const where = container.isConnected ? "in" : "out of";
        log.push(`unmount ${name} ${where} the page`);
        container.replaceChildren();
        onBlur();
      };
    },
  };
}

const nodesOf = (reader: PdfReader, extension: string) => [
  ...reader.root.querySelectorAll<HTMLElement>(
    `div[data-zpr-extension="${extension}"]`,
  ),
];

/** Mounts a node as a view of the reader does. */
function show(reader: PdfReader, content: ContentNode | null): void {
  const place = reader.root.ownerDocument.createElement("div");
  reader.root.append(place);
  content?.mount(place);
}

/** Gives the reader as an extension with this id gets it. */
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
    ({ ownerDocument }) => ownerDocument === other.document,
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

/** The view moves while the user types, and the extension closes its tab when the field loses the focus. */
function disposedByItsBlur(
  engine: PdfEngine,
): ContributionsReport["disposedByItsBlur"] {
  using mounted = mountFixture(engine, {
    source: fixtureSource("pdf-reader/navigation.pdf"),
  });
  const { reader } = mounted;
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
  reader.windowMigrated();
  return { log, left: nodesOf(reader, "notes").length };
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
          mount: () => () => {
            if (id === "failing") unmounted++;
          },
        }),
      );
      for (const page of own.renderedPages()) page.layer(`${id}-marks`);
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
    const { tools, card, ...rest } = reader.contributed.get();
    show(reader, tools.at(-1)!.value[0]!.options);
    const body = card.at(-1)?.value.body;
    if (body && "mount" in body) show(reader, body);
    show(reader, rest["sidebar-tab"].at(-1)!.value.content);
    return () => add(late[0]!);
  };
  const count = (selector: string) =>
    reader.root.querySelectorAll(selector).length;
  const added = (id: string): Added => ({
    contributions: countsOf(reader, id),
    layers: count(`[data-zpr-layer="${id}-marks"]`),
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
  reader.contributed.get().tools.at(-1)!.value[0]!.press(true);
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
    failures: {
      throws: await failure(engine, "throws"),
      rejects: await failure(engine, "rejects"),
    },
  };
}
