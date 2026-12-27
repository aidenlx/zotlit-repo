import type { AnnotationCitation } from "#obsidian/annot-view/note-actions.ts";
import type { AnnotationNoteActions } from "#obsidian/annot-view/note-actions.ts";
import type {
  AnnotationRepository,
  AnnotationRecord,
  TagDraft,
  TextFieldDraft,
} from "#obsidian/annotation-repository/service.ts";
import { DateTime, Effect } from "effect";
import type { App } from "obsidian";
import type { MouseEvent } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

// @vitest-environment happy-dom
import { Menu, Notice } from "@zotlit/obsidian-kit/__mocks__/obsidian.ts";
import * as confirmation from "@zotlit/obsidian-kit/confirm.ts";
import { makeViewRunner } from "@zotlit/obsidian-kit/view-runner.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import { toInstant } from "@zotlit/plugin-kernel/worker/effect-clock.ts";

import type { AnnotActionDeps as ActionDeps } from "./actions.tsx";
import { createAnnotActions } from "./actions.tsx";

import { makeAnnotHost } from "#__fixtures__/annot-view/host.ts";
import { annotation } from "#__fixtures__/pdf-annotation-editor.ts";
import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
type AnnotActionDeps = ActionDeps & {
  annotations: AnnotationRepository["Service"];
  notes?: Partial<AnnotationNoteActions["Service"]>;
};
import type {
  CardControl,
  CardControls,
} from "#obsidian/annot-view/card-controls.ts";
import type { AnnotState } from "#obsidian/annot-view/store.ts";

import { hasQuotedText } from "#obsidian/annot-view/card-controls.ts";

const FIRST = annotation("PUPR5FG5", "highlight", { pageIndex: 0, rects: [] });
const SECOND = annotation("K3JRFLFQ", "underline", { pageIndex: 0, rects: [] });
const OUTSIDE = annotation("HRK7BG32", "text", { pageIndex: 0, rects: [] });
const QUOTED = {
  ...FIRST,
  color: "#ffd400",
  text: "Scientific visualization is classically defined",
};
const COMMENTED = {
  ...SECOND,
  color: "#ff6666",
  comment: "Compare with <i>Rougier</i>",
};

const LIVE: CardControl = { disabled: false, blocked: null, tooltip: "" };
const NOT_RUNNING = {
  reason: "Zotero is not running.",
  action: null,
  source: "capability",
} as const;
const BLOCKED: CardControl = { ...LIVE, blocked: NOT_RUNNING };
const LOCKED: CardControl = {
  ...LIVE,
  blocked: {
    reason: "External lock",
    action: null,
    source: "lock",
  },
};

let hosts = new AsyncDisposableStack();
afterEach(async () => {
  await hosts.disposeAsync();
  hosts = new AsyncDisposableStack();
});
function testActions(deps: AnnotActionDeps, view = hosts) {
  const host = hosts.use(
    makeAnnotHost(layerUnreadViewServices, {
      annotations: deps.annotations,
      ...("notes" in deps && { notes: deps.notes }),
    }),
  );
  const { run } = view.use(makeViewRunner(host.registry));
  return createAnnotActions({ ...deps, registry: host.registry, run });
}

function inertActionDeps(): Partial<AnnotActionDeps> {
  return {
    now: () => toInstant(DateTime.makeUnsafe("2026-12-19T12:00:00Z")),
    opener: stubService<AnnotActionDeps["opener"]>("TargetOpener", {}),
    excerptImageRequest: async () => null,
    controls: () => stubService<CardControls>("CardControls", {}),
    selectedCards: () => [],
    libraryTagNames: async () => [],
    getState: () =>
      stubService<AnnotState>("AnnotState", { unsent: new Map() }),
    setSelectedAttachmentKey: () => {},
    toggleSelectedTag: () => {},
    refresh: async () => {},
    onDragStart: () => {},
    renderComment: () => () => {},
    fillViewMenu: () => {},
    onSetFollowMode: () => {},
    onAllowEditing: () => {},
    onOpenPdf: () => {},
    onPinCurrentItem: () => {},
    onPinItem: () => {},
    onUnpin: () => {},
    onEnableLiveUpdates: () => {},
    onSelectAnnotation: () => {},
    onClearSelection: () => {},
    selectAlone: () => {},
    closeEditors: () => {},
    openEditor: () => {},
    onExploreAnnotation: () => {},
    offerAnnotationInsert: () => null,
  };
}

function setup(
  selected: readonly AnnotationRecord[],
  control: CardControl = LIVE,
  overrides: Partial<AnnotActionDeps> = {},
) {
  const selectAlone = vi.fn();
  const openEditor = vi.fn();
  const spies = {
    editTextField: vi.fn(() =>
      Effect.succeed(stubService<TextFieldDraft>("TextFieldDraft", {})),
    ),
    deleteAnnotation: vi.fn(() => Effect.succeed({ kind: "idle" as const })),
    deleteAnnotations: vi.fn((keys: readonly string[]) =>
      Effect.succeed(keys.map(() => ({ kind: "idle" as const }))),
    ),
    patchColor: vi.fn(() => Effect.succeed({ kind: "idle" as const })),
    patchColors: vi.fn((keys: readonly string[]) =>
      Effect.succeed(keys.map(() => ({ kind: "idle" as const }))),
    ),
  };
  const annotations = stubService<AnnotActionDeps["annotations"]>(
    "AnnotationRepository",
    spies,
  );
  const controls: CardControls = {
    color: control,
    comment: control,
    tags: control,
    delete: control,
    text: control,
  };
  const deps = stubService<AnnotActionDeps>("AnnotActionDeps", {
    ...inertActionDeps(),
    app: stubService<App>("App", {
      workspace: stubService<App["workspace"]>("Workspace", {
        activeEditor: null,
        getMostRecentLeaf: () => null,
        trigger: () => {},
      }),
    }),
    annotations,
    controls: (annot: AnnotationRecord) => ({
      ...controls,
      text: hasQuotedText(annot.type) ? control : null,
    }),
    selectedCards: () => selected,
    selectAlone,
    closeEditors: () => {},
    openEditor,
    onExploreAnnotation: () => {},
    offerAnnotationInsert: () => null,
    ...overrides,
  });
  return {
    actions: testActions(deps),
    selectAlone,
    openEditor,
    annotations: spies,
  };
}

function openMenu(
  actions: ReturnType<typeof setup>["actions"],
  card: AnnotationRecord,
): Menu {
  Menu.instances.length = 0;
  actions.onCardMenu(
    { nativeEvent: new window.MouseEvent("contextmenu") } as MouseEvent<
      HTMLElement,
      globalThis.MouseEvent
    >,
    card,
  );
  return Menu.instances[0]!;
}

function entry(menu: Menu, icon: string) {
  return menu.items.find((item) => item.icon === icon)!;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the menu a card opens", () => {
  it("keeps the press of a locked delete entry, and asks nothing and deletes nothing", () => {
    using ask = vi.spyOn(confirmation, "confirm").mockResolvedValue(true);
    const { actions, annotations } = setup([], LOCKED);

    const item = entry(openMenu(actions, QUOTED), "trash-2");
    expect(item.disabled).toBe(false);
    item.click();

    expect(ask).not.toHaveBeenCalled();
    expect(annotations.deleteAnnotations).not.toHaveBeenCalled();
    expect(annotations.deleteAnnotation).not.toHaveBeenCalled();
  });
});

describe("Edit quoted text", () => {
  it("stays enabled while editing is blocked, and its press opens no editor", () => {
    const { actions, openEditor } = setup([], BLOCKED);

    const item = entry(openMenu(actions, QUOTED), "text-cursor-input");
    expect(item.disabled).toBe(false);
    item.click();

    expect(openEditor).not.toHaveBeenCalled();
  });
});

describe("Delete on the Card Selection", () => {
  it("asks once with the count, then deletes the group", async () => {
    using ask = vi.spyOn(confirmation, "confirm").mockResolvedValue(true);
    const { actions, annotations } = setup([FIRST, SECOND]);

    actions.onDeleteSelection();

    await vi.waitFor(() =>
      expect(annotations.deleteAnnotations).toHaveBeenCalledExactlyOnceWith([
        FIRST.key,
        SECOND.key,
      ]),
    );
    expect(ask).toHaveBeenCalledOnce();
  });

  it("says why in a notice and asks nothing under a blocked capability", () => {
    using ask = vi.spyOn(confirmation, "confirm").mockResolvedValue(true);
    const { actions, annotations } = setup([FIRST, SECOND], BLOCKED);

    expect(actions.onDeleteSelection()).toEqual(NOT_RUNNING);
    expect(ask).not.toHaveBeenCalled();
    expect(annotations.deleteAnnotations).not.toHaveBeenCalled();
  });

  it("does nothing while a write is in flight on a card of the group", () => {
    using ask = vi.spyOn(confirmation, "confirm").mockResolvedValue(true);
    const { actions } = setup([FIRST, SECOND], { ...LIVE, disabled: true });

    expect(actions.onDeleteSelection()).toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });
});

describe("the colour of a group", () => {
  it("checks no swatch for a mixed group, and recolours every card from one", () => {
    const { actions, annotations } = setup([QUOTED, COMMENTED]);

    const colors = entry(openMenu(actions, COMMENTED), "palette").submenu!;

    expect(colors.items.filter((item) => item.checked)).toEqual([]);
    colors.items[2]!.click();
    expect(annotations.patchColors).toHaveBeenCalledExactlyOnceWith(
      [QUOTED.key, COMMENTED.key],
      "#5fb236",
    );
    expect(annotations.patchColor).not.toHaveBeenCalled();
  });
});

describe("a colour key on the Card Selection", () => {
  it("recolours every Selected Card as one group write", () => {
    const { actions, annotations } = setup([QUOTED, COMMENTED]);

    expect(actions.onRecolorSelection("#5fb236")).toBeNull();

    expect(annotations.patchColors).toHaveBeenCalledExactlyOnceWith(
      [QUOTED.key, COMMENTED.key],
      "#5fb236",
    );
  });

  it("says why and writes nothing under a blocked capability", () => {
    const { actions, annotations } = setup([QUOTED, COMMENTED], BLOCKED);

    expect(actions.onRecolorSelection("#5fb236")).toEqual(NOT_RUNNING);
    expect(annotations.patchColors).not.toHaveBeenCalled();
  });
});

describe("copying the text of cards", () => {
  it("copies each card's text, or its comment, in list order", () => {
    using write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    const { actions } = setup([QUOTED, OUTSIDE, COMMENTED]);

    entry(openMenu(actions, QUOTED), "copy").click();

    expect(write).toHaveBeenCalledExactlyOnceWith(
      `${QUOTED.text}\n\nCompare with Rougier`,
    );
  });
});

it("copies the backlink of a card as a link with its words", () => {
  using write = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValue(undefined);
  const card = { ...COMMENTED, pageLabel: null };
  const { actions } = setup([card]);

  entry(openMenu(actions, card), "link").click();

  expect(write).toHaveBeenCalledExactlyOnceWith(
    `[Compare with Rougier](zotero://open/library/items/${card.parentKey}?annotation=${card.key})`,
  );
});

describe("copying a card's citation", () => {
  function citing() {
    const answers = new Map<
      string,
      ReturnType<typeof Promise.withResolvers<AnnotationCitation>>
    >();
    const reads = new Map<string, AbortSignal>();
    const view = new AsyncDisposableStack();
    const deps = stubService<AnnotActionDeps>("AnnotActionDeps", {
      ...inertActionDeps(),
      annotations: stubService<AnnotActionDeps["annotations"]>(
        "AnnotationRepository",
        {},
      ),
      app: stubService<App>("App", {
        workspace: stubService<App["workspace"]>("Workspace", {
          trigger: () => {},
        }),
      }),
      controls: () => ({
        color: LIVE,
        comment: LIVE,
        tags: LIVE,
        delete: LIVE,
        text: LIVE,
      }),
      notes: {
        citation: (key: string) =>
          Effect.promise((signal) => {
            const answer = Promise.withResolvers<AnnotationCitation>();
            answers.set(key, answer);
            reads.set(key, signal);
            return answer.promise;
          }),
      },
    });
    const actions = testActions(deps, view);
    const copy = (card: AnnotationRecord) =>
      entry(openMenu(actions, card), "quote").click();
    return { answers, reads, copy, close: () => view.disposeAsync() };
  }

  it("finishes two copies started from two menus", async () => {
    const written = Promise.withResolvers<void>();
    using write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockImplementation(async () => {
        if (write.mock.calls.length === 2) written.resolve();
      });
    const f = citing();

    f.copy(QUOTED);
    f.copy(COMMENTED);
    await vi.waitFor(() => expect(f.answers.size).toBe(2));
    f.answers.get(COMMENTED.key)!.resolve({ kind: "citation", text: "[@b]" });
    f.answers.get(QUOTED.key)!.resolve({ kind: "citation", text: "[@a]" });

    await written.promise;
    expect(write.mock.calls).toEqual([["[@b]"], ["[@a]"]]);
    await f.close();
  });

  it("reports a citation that the web clipboard refuses as a failed copy", async () => {
    Notice.instances.length = 0;
    using write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(
        new DOMException("Document is not focused.", "NotAllowedError"),
      );
    const f = citing();

    f.copy(QUOTED);
    await vi.waitFor(() => expect(f.answers.size).toBe(1));
    f.answers.get(QUOTED.key)!.resolve({ kind: "citation", text: "[@a]" });

    await vi.waitFor(() => expect(Notice.instances).toHaveLength(1));
    expect(write).toHaveBeenCalledExactlyOnceWith("[@a]");
    await f.close();
  });

  it("copies nothing once the view closes during the read", async () => {
    using write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    const f = citing();

    f.copy(QUOTED);
    await vi.waitFor(() => expect(f.answers.size).toBe(1));
    await f.close();

    expect(f.reads.get(QUOTED.key)!.aborted).toBe(true);
    f.answers.get(QUOTED.key)!.resolve({ kind: "citation", text: "[@a]" });
    expect(write).not.toHaveBeenCalled();
  });
});

describe("opening a card editor", () => {
  function opening(draft: object | null) {
    const calls: string[] = [];
    const deps = stubService<AnnotActionDeps>("AnnotActionDeps", {
      ...inertActionDeps(),
      selectAlone: () => calls.push("select alone"),
      closeEditors: () => calls.push("close editors"),
      annotations: stubService<AnnotActionDeps["annotations"]>(
        "AnnotationRepository",
        {
          editTextField: (field: string) => {
            calls.push(`open ${field}`);
            return Effect.succeed(
              draft === null
                ? null
                : stubService<TextFieldDraft>("TextFieldDraft", {}),
            );
          },
          editTags: () => {
            calls.push("open tags");
            return Effect.succeed(
              draft === null ? null : stubService<TagDraft>("TagDraft", {}),
            );
          },
        },
      ),
    });
    return { actions: testActions(deps), calls };
  }

  it("saves and closes the open editor before the other opens", () => {
    const { actions, calls } = opening({});
    actions.onOpenTags(FIRST);
    actions.onOpenField(FIRST, "comment");
    expect(calls).toEqual([
      "select alone",
      "close editors",
      "open tags",
      "select alone",
      "close editors",
      "open comment",
    ]);
  });
});

describe("the verbs that end a text field's draft", () => {
  function verbs() {
    const calls: string[] = [];
    const call =
      (name: string) =>
      (...args: string[]) => {
        calls.push(args.length > 1 ? `${name} ${args[0]} draft` : name);
        return Effect.succeed({ kind: "idle" as const });
      };
    const deps = stubService<AnnotActionDeps>("AnnotActionDeps", {
      ...inertActionDeps(),
      annotations: stubService<AnnotActionDeps["annotations"]>(
        "AnnotationRepository",
        {
          retryTextDraft: call("retry"),
          retryWrite: call("retry write"),
          keepBothComments: call("keep both comments"),
          discardTextDraft: call("discard"),
          discardConflict: (key) => call("discard conflict")(key),
        },
      ),
    });
    return { actions: testActions(deps), calls };
  }

  it("end the named field's draft, and leave the other field's", () => {
    const { actions, calls } = verbs();
    actions.onApplyAgain(FIRST, "text");
    actions.onDiscardConflict(FIRST, "text");
    actions.onDiscardDraft(FIRST, "text");
    actions.onApplyAgain(FIRST, "comment");
    actions.onDiscardConflict(FIRST, "comment");
    actions.onDiscardDraft(FIRST, "comment");
    expect(calls).toEqual([
      "retry text draft",
      "discard text draft",
      "discard text draft",
      "retry comment draft",
      "discard comment draft",
      "discard comment draft",
    ]);
  });

  it("end a conflict with no draft behind it through the write itself", () => {
    const { actions, calls } = verbs();
    actions.onApplyAgain(FIRST);
    actions.onDiscardConflict(FIRST);
    expect(calls).toEqual(["retry write", "discard conflict"]);
  });

  it("keep both comments", () => {
    const { actions, calls } = verbs();
    actions.onKeepBoth(FIRST);
    expect(calls).toEqual(["keep both comments"]);
  });
});
