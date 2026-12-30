import type {
  ContentNode,
  ContributionKind,
  ReaderAction,
  ReaderContributions,
} from "#/core/extensions/contribution.ts";
import type { PdfReader } from "#/core/index.ts";

export const CONTRIBUTION_KINDS = [
  "tools",
  "commands",
  "view-actions",
  "display-settings",
  "selection",
  "card",
  "sidebar-tab",
  "need",
  "search",
] as const satisfies readonly ContributionKind[];

const TARGET = { pageIndex: 0, rects: [[10, 10, 90, 20]] } as const;
const YELLOW = { value: "#ffd400", name: "Yellow" };

/** One contribution of each kind. `called` hears each callback that the reader calls. */
export function oneOfEach(
  called: (name: string) => void | Promise<void>,
  node: ContentNode,
): ReaderContributions {
  const action = (id: string): ReaderAction => ({
    id,
    icon: "star",
    name: id,
    blocked: null,
    run: () => called(id),
  });
  return {
    tools: [
      {
        id: "highlight",
        icon: "highlighter",
        name: "Highlight",
        blocked: null,
        color: YELLOW.value,
        pressed: true,
        options: node,
        press: () => called("highlight"),
      },
    ],
    commands: [action("open")],
    "view-actions": [action("undo")],
    "display-settings": [
      { id: "marks", name: "Marks", value: true, set: () => called("marks") },
    ],
    selection: {
      marks: {
        kind: "ready",
        colors: [YELLOW],
        recent: [],
        color: YELLOW,
        made: null,
        mark: () => called("mark"),
        comment: () => called("comment"),
      },
      actions: [
        {
          id: "quote",
          icon: "quote",
          name: "Quote",
          blocked: null,
          key: null,
          run: () => called("quote"),
        },
      ],
    },
    card: {
      name: "Mark",
      target: [TARGET],
      body: node,
      closed: () => called("closed"),
    },
    "sidebar-tab": {
      id: "marks",
      icon: "list",
      name: "Marks",
      key: "m",
      content: node,
      thumbnailMarks: [{ ...TARGET, color: YELLOW.value }],
    },
    need: {
      needs: ["key"],
      text: "Zotero needs a key",
      action: { name: "Add", run: () => called("need") },
    },
    search: {
      id: "marks",
      name: "Marks",
      search: async ({ text }) => {
        await called("search");
        return [
          {
            id: "1",
            label: "Comment",
            text,
            matches: [[0, text.length]],
            color: YELLOW,
            target: TARGET,
          },
        ];
      },
    },
  };
}

export interface Each extends Disposable {
  replace(values: ReaderContributions): void;
}

export function contributeEach(
  reader: Pick<PdfReader, "contribute">,
  values: ReaderContributions,
  options?: Parameters<PdfReader["contribute"]>[2],
): Each {
  const add = <K extends ContributionKind>(kind: K): Each => {
    const own = reader.contribute(kind, values[kind], options);
    return {
      replace: (next) => own.replace(next[kind]),
      [Symbol.dispose]: () => own[Symbol.dispose](),
    };
  };
  const all = CONTRIBUTION_KINDS.map((kind) => add(kind));
  return {
    replace: (next) => {
      for (const own of all) own.replace(next);
    },
    [Symbol.dispose]: () => {
      for (const own of all) own[Symbol.dispose]();
    },
  };
}

/** How many contributions of the extension each kind holds. */
export function countsOf(
  reader: Pick<PdfReader, "contributed">,
  extension: string,
): number[] {
  const contributed = reader.contributed.get();
  return CONTRIBUTION_KINDS.map(
    (kind) =>
      contributed[kind].filter((offer) => offer.extension === extension).length,
  );
}
