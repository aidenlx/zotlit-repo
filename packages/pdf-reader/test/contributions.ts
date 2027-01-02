import type {
  ContentFrame,
  ContentNode,
  Contributed,
  ContributionKind,
  DrawnContributions,
  ReaderAction,
  ReaderContributions,
  ReaderTool,
} from "#/core/extensions/contribution.ts";
import type { Observable, PdfReader } from "#/core/index.ts";

export const CONTRIBUTION_KINDS = [
  "tools",
  "commands",
  "view-actions",
  "display-settings",
  "selection",
  "card",
  "message",
  "sidebar-tab",
  "need",
  "search",
] as const satisfies readonly ContributionKind[];

const TARGET = { pageIndex: 0, rects: [[10, 10, 90, 20]] } as const;
const YELLOW = { value: "#ffd400", name: "Yellow" };

export interface Cell<T> extends Observable<T> {
  readonly listeners: ReadonlySet<unknown>;
  set(value: T): void;
}

export function cell<T>(first: T): Cell<T> {
  const listeners = new Set<Parameters<Observable<T>["subscribe"]>[0]>();
  let value = first;
  return {
    listeners,
    get: () => value,
    set: (next) => {
      const previous = value;
      value = next;
      for (const listener of listeners) listener(next, previous);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const namedTool = (
  name: string,
  options: Pick<ReaderTool, "blocked" | "held">,
): ReaderTool => ({
  id: name,
  icon: "star",
  name,
  color: "#ffd400",
  options: null,
  ...options,
});

export const wideFrame = {
  form: cell("wide"),
  shown: cell(true),
} as const satisfies ContentFrame;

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
        options: node,
        held: () => called("highlight"),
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
        mark: async () => {
          await called("mark");
          return {
            recolor: () => called("recolor"),
            comment: () => called("comment on the mark"),
          };
        },
        comment: () => called("comment"),
      },
      actions: [
        {
          id: "quote",
          icon: "quote",
          name: "Quote",
          blocked: null,
          key: null,
          run: async () => {
            await called("quote");
            return true;
          },
        },
      ],
    },
    card: {
      name: "Mark",
      target: [TARGET],
      body: node,
      closed: () => called("card closed"),
    },
    message: {
      text: "Deleted",
      action: { name: "Undo", run: () => called("undo deletion") },
      target: [TARGET],
      closed: () => called("message closed"),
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

export type ValueOf = <K extends ContributionKind>(
  kind: K,
) => DrawnContributions[K];

export const valuesBy =
  (contributed: Contributed, extension: string): ValueOf =>
  (kind) =>
    contributed[kind].find((offer) => offer.extension === extension)!.value;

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
