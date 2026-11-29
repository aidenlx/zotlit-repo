// @vitest-environment happy-dom

import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import type {
  AnnotationRecord,
  MutationState,
  TextFieldDraft,
} from "#obsidian/annotation-repository/service.ts";
import type { ExcerptRequest } from "#obsidian/excerpt-image/contract.ts";
import { Keymap } from "obsidian";
import { act } from "preact/test-utils";
import { createElement } from "react";
import type { Root } from "react-dom/client";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { editorApp } from "@zotlit/obsidian-kit/__fixtures__/editor-app.ts";
import { pressTop } from "@zotlit/obsidian-kit/__fixtures__/keymap.ts";
import { AppContext } from "@zotlit/obsidian-kit/app-context.ts";
import { themeHook } from "@zotlit/plugin-kernel/theme-hooks.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { AnnotActions } from "./actions.tsx";
import { AnnotActionsContext } from "./actions.tsx";
import { Annotation } from "./Annotation.tsx";

import { makeAnnotHost } from "#__fixtures__/annot-view/host.ts";
import { layerUnreadViewServices } from "#__fixtures__/view-atoms.ts";
import { cardPlace } from "#core/annot-view/card-selection.ts";
import { AnnotStoreProvider } from "#obsidian/annot-view/store.ts";

const CARD: AnnotationRecord = {
  key: "AAAA1111",
  parentKey: "PDF00001",
  type: "highlight",
  color: "#ffd400",
  comment: "A saved comment",
  text: "alpha",
  pageLabel: "1",
  sortIndex: "00000|000000|00000",
  tags: ["method"],
  version: 1,
  lock: null,
  position: { kind: "pdf-rects", pageIndex: 0, rects: [[0, 0, 10, 10]] },
};

let root: Root | undefined;

beforeEach(() => {
  vi.spyOn(Keymap, "isModifier").mockImplementation(
    (event, modifier) => modifier === "Mod" && event.metaKey,
  );
});

let cleanup = new AsyncDisposableStack();
afterEach(async () => {
  await act(() => root?.unmount());
  await cleanup.disposeAsync();
  cleanup = new AsyncDisposableStack();
  root = undefined;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

let app = editorApp();

async function mount(element: ReturnType<typeof createElement>) {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  app = editorApp();
  await act(() =>
    root?.render(createElement(AppContext, { value: app }, element)),
  );
  return host;
}

async function mountCard({
  held = false,
  opens = true,
  comment = CARD.comment,
  selected = [CARD.key],
  capability = { kind: "writable" },
  drafts = {},
  mutation,
  pageLabel = CARD.pageLabel,
  backlink,
}: {
  pageLabel?: string | null;
  backlink?: string;
  held?: boolean;
  opens?: boolean;
  comment?: string | null;
  selected?: string[];
  capability?: EditingCapability;
  drafts?: Partial<
    Record<
      "comment" | "text",
      Pick<TextFieldDraft, "text" | "state"> & {
        manualSave?: boolean;
      }
    >
  >;
  mutation?: MutationState;
} = {}) {
  const draftOf = (
    draft: Pick<TextFieldDraft, "text" | "state"> & { manualSave?: boolean },
  ): [string, TextFieldDraft] => [
    CARD.key,
    {
      annotationKey: CARD.key,
      attachmentKey: CARD.parentKey,
      serverID: "fixture",
      baseline: "",
      ...draft,
    },
  ];
  const hostModel = makeAnnotHost(layerUnreadViewServices);
  cleanup.use(hostModel);
  const store = hostModel.openCards();
  store.setState({
    capability,
    cardSelection: { selected, anchor: null, focus: null },
    ...(mutation && { mutations: new Map([[CARD.key, mutation]]) }),
    fieldDrafts: {
      text: new Map(drafts.text ? [draftOf(drafts.text)] : []),
      comment: new Map(
        held
          ? [
              [
                CARD.key,
                {
                  annotationKey: CARD.key,
                  attachmentKey: CARD.parentKey,
                  serverID: "fixture",
                  baseline: "",
                  text: "Held text",
                  state: { kind: "editing" },
                  manualSave: true,
                },
              ],
            ]
          : drafts.comment
            ? [draftOf(drafts.comment)]
            : [],
      ),
    },
  });
  const onSelectAnnotation = vi.fn();
  const onOpenField = vi.fn(() => opens);
  const onOpenTags = vi.fn(() => true);
  const onSaveTags = vi.fn();
  const onSaveField = vi.fn();
  const onBlockedPress = vi.fn();
  const onApplyAgain = vi.fn();
  const onDiscardConflict = vi.fn();
  const onCloseEditors = vi.fn();
  const actions = new Proxy<Partial<AnnotActions>>(
    {
      onCloseEditors,
      onSelectAnnotation,
      onOpenField,
      onOpenTags,
      onSaveTags,
      onSaveField,
      onBlockedPress,
      onApplyAgain,
      onDiscardConflict,
      libraryTagNames: async () => [],
      getBacklink: () => backlink,
    },
    {
      get: (target, name: keyof AnnotActions) =>
        target[name] ??
        (name === "openExcerptImage"
          ? () => ({
              demand: () => {},
              release: () => {},
              subscribe: () => () => {},
              snapshot: () => ({ kind: "none" }),
            })
          : name === "renderComment"
            ? () => () => {}
            : () => null),
    },
  ) as AnnotActions;
  const host = await mount(
    createElement(
      AnnotStoreProvider,
      { value: store },
      createElement(
        AnnotActionsContext,
        { value: actions },
        createElement(Annotation, {
          annot: { ...CARD, comment, pageLabel },
          place: cardPlace(CARD.key, null),
          collapsed: false,
          tabStop: true,
        }),
      ),
    ),
  );
  return {
    host,
    store,
    onSelectAnnotation,
    onOpenField,
    onOpenTags,
    onSaveTags,
    onSaveField,
    onBlockedPress,
    onApplyAgain,
    onDiscardConflict,
    onCloseEditors,
  };
}

async function click(el: Element, keys: MouseEventInit = {}): Promise<void> {
  await act(() => {
    el.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, ...keys }),
    );
  });
}

function field(host: HTMLElement): HTMLElement | undefined {
  return (
    host.querySelector<HTMLElement>(".zt-annot-comment-field") ?? undefined
  );
}

function accessibleName(el: HTMLElement): string | null {
  const ids = el.getAttribute("aria-labelledby");
  if (ids === null) return el.getAttribute("aria-label");
  return ids
    .split(" ")
    .map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "")
    .join(" ");
}

async function press(el: Element, key: string): Promise<void> {
  await act(() => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

describe("the page chip", () => {
  const BACKLINK = "obsidian://zotlit?annotation=AAAA1111";
  const link = (host: HTMLElement) =>
    host.querySelector<HTMLAnchorElement>(`a[href="${BACKLINK}"]`);

  it.each([
    ["12", m.annot_view_open_page_number({ page: "12" })],
    ["Plate 3", m.annot_view_open_page_label({ label: "Plate 3" })],
    [null, m.annot_view_open_page()],
  ])(
    "names its link by the page %s and the open action",
    async (pageLabel, name) => {
      const { host } = await mountCard({ pageLabel, backlink: BACKLINK });
      expect(link(host)?.getAttribute("aria-label")).toBe(name);
    },
  );

  it.each([
    ["12", m.annot_view_page_name({ page: "12" })],
    ["Plate 3", "Plate 3"],
  ])(
    "is an image named by the page %s on a card with no link",
    async (pageLabel, name) => {
      const { host } = await mountCard({ pageLabel });
      expect(link(host)).toBeNull();
      expect(
        host
          .querySelector('[draggable="true"][role="img"]')
          ?.getAttribute("aria-label"),
      ).toBe(name);
    },
  );

  it("has no image role where the card has no page and no link", async () => {
    const { host } = await mountCard({ pageLabel: null });
    expect(host.querySelector('[draggable="true"]')).not.toBeNull();
    expect(host.querySelector('[draggable="true"][role="img"]')).toBeNull();
  });
});

describe("the comment field", () => {
  it("stands only on a card selected alone, and the header offers no Edit text", async () => {
    for (const selected of [[], [CARD.key, "BBBB2222"]]) {
      const { host } = await mountCard({ selected });
      expect(field(host)).toBeUndefined();
      expect(() => tagToggle(host)).not.toThrow();
      await act(() => root?.unmount());
      host.remove();
    }
    const { host } = await mountCard();
    expect(accessibleName(field(host)!)).toBe(
      m.annot_view_card_comment_label(),
    );
    expect(field(host)!.hasAttribute("aria-label")).toBe(false);
  });

  it("comes up on the same comment nodes, so a text selection on them survives", async () => {
    const { host, store } = await mountCard({ selected: [] });
    const comment = host.querySelector(".markdown-rendered");

    await act(() =>
      store.setState({
        cardSelection: { selected: [CARD.key], anchor: null, focus: null },
      }),
    );
    expect(field(host)).toBe(comment);
  });

  it("opens the comment editor from a click only where a draft starts, and is not the card's click", async () => {
    for (const opens of [false, true]) {
      const { host, store, onSelectAnnotation } = await mountCard({ opens });
      await click(field(host)!, { clientX: 12, clientY: 34, detail: 1 });
      expect(store.getState().editing).toEqual(
        opens
          ? {
              annotationKey: CARD.key,
              field: "comment",
              caretAt: { x: 12, y: 34 },
            }
          : null,
      );
      expect(onSelectAnnotation).not.toHaveBeenCalled();
      await act(() => root?.unmount());
      host.remove();
    }
  });

  it("opens the editor at the end from a click with no pointer behind it", async () => {
    const { host, store } = await mountCard();
    await click(field(host)!, { detail: 0 });
    expect(store.getState().editing).toEqual({
      annotationKey: CARD.key,
      field: "comment",
    });
  });

  it("opens the editor from Enter, for the keyboard", async () => {
    const { host, store } = await mountCard();
    await press(field(host)!, "Enter");
    expect(store.getState().editing).toEqual({
      annotationKey: CARD.key,
      field: "comment",
    });
  });

  it("keeps a click that selected the comment's text a read", async () => {
    const { host, store, onOpenField } = await mountCard();
    const comment = field(host)!;
    comment.textContent = CARD.comment;
    const range = document.createRange();
    range.selectNodeContents(comment);
    document.getSelection()!.removeAllRanges();
    document.getSelection()!.addRange(range);

    await click(comment);
    document.getSelection()!.removeAllRanges();

    expect(onOpenField).not.toHaveBeenCalled();
    expect(store.getState().editing).toBeNull();
  });

  it("stays pressable where editing is blocked, and its press raises the reason", async () => {
    const { host, store, onBlockedPress, onOpenField } = await mountCard({
      capability: { kind: "authorization-required" },
    });
    expect(field(host)?.hasAttribute("data-blocked")).toBe(true);
    await click(field(host)!);
    expect(onBlockedPress).toHaveBeenCalledWith(
      expect.objectContaining({ action: "allow-editing" }),
    );
    expect(onOpenField).not.toHaveBeenCalled();
    expect(store.getState().editing).toBeNull();
  });

  it('shows "Add a comment…" on a card with no comment, and opens the editor from it', async () => {
    const { host, store } = await mountCard({ comment: null });
    expect(field(host)?.textContent).toBe(
      m.annot_view_card_comment_placeholder(),
    );

    await click(field(host)!);
    expect(store.getState().editing).toMatchObject({
      annotationKey: CARD.key,
      field: "comment",
    });
  });

  it("saves and closes on Escape, with no button to press", async () => {
    const { host, store, onSaveField } = await mountCard();
    await click(field(host)!);
    expect(host.querySelector("button.mod-cta")).toBeNull();

    await press(host.querySelector(".cm-content")!, "Escape");

    expect(onSaveField.mock.calls).toEqual([
      [CARD, "comment", { text: CARD.comment, automatic: true }],
    ]);
    expect(store.getState().editing).toBeNull();
    expect(host.querySelector(".cm-content")).toBeNull();
    expect(document.activeElement).toBe(host.querySelector('[role="row"]'));
  });
});

it("selects the card from a click on the tag row's empty space, and opens no tag editor", async () => {
  const { host, onSelectAnnotation, onOpenTags } = await mountCard();
  const row = host.querySelector("[aria-pressed]")!.parentElement!;

  await click(row);
  expect(onSelectAnnotation).toHaveBeenCalledOnce();
  expect(onOpenTags).not.toHaveBeenCalled();
});

function tagToggle(host: HTMLElement): Element {
  const toggle = [...host.querySelectorAll(".clickable-icon")].find((el) =>
    el.querySelector("svg.lucide-tag"),
  );
  if (!toggle) throw new Error("The card draws no tag toggle");
  return toggle;
}

describe("the card's tag editor", () => {
  it("saves its session on a blur and stays open, and Escape saves and closes it", async () => {
    const { host, store, onSaveTags } = await mountCard();
    await click(tagToggle(host));
    const input = host.querySelector<HTMLInputElement>(".zt-annot-tag-input")!;

    await act(() => {
      input.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
      );
    });
    expect(onSaveTags.mock.calls).toEqual([[CARD, { automatic: true }]]);
    expect(store.getState().editing).toEqual({
      annotationKey: CARD.key,
      field: "tags",
    });

    input.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    await act(() => {
      expect(pressTop(app, { key: "Escape" }, input).defaultPrevented).toBe(
        true,
      );
    });
    expect(onSaveTags).toHaveBeenCalledTimes(2);
    expect(store.getState().editing).toBeNull();
    expect(app.scopes).toEqual([]);
  });

  it("closes from Escape on a chip's remove button, before the view clears its selection", async () => {
    const { host, store } = await mountCard();
    await click(tagToggle(host));
    expect(app.scopes).toHaveLength(1);
    const input = host.querySelector<HTMLInputElement>(".zt-annot-tag-input")!;
    const remove = host.querySelector<HTMLElement>(".zt-annot-tag-remove")!;
    input.dispatchEvent(
      new FocusEvent("focusout", {
        bubbles: true,
        relatedTarget: remove,
      }),
    );
    expect(app.scopes).toHaveLength(1);
    await act(() => {
      const escape = pressTop(
        app,
        { key: "Escape", isComposing: true },
        remove,
      );
      expect(escape.defaultPrevented).toBe(false);
    });
    expect(store.getState().editing).not.toBeNull();
    await act(() => {
      expect(pressTop(app, { key: "Escape" }, remove).defaultPrevented).toBe(
        true,
      );
    });
    expect(store.getState().editing).toBeNull();
    expect(app.scopes).toEqual([]);
  });

  it("starts no second save from a blur while the last one is in flight", async () => {
    const { host, store, onSaveTags } = await mountCard();
    await click(tagToggle(host));
    await act(() => {
      store.setState({
        tagDrafts: new Map([
          [
            CARD.key,
            {
              annotationKey: CARD.key,
              attachmentKey: CARD.parentKey,
              serverID: "fixture",
              baseline: [],
              names: CARD.tags,
              state: { kind: "pending" },
            },
          ],
        ]),
      });
    });
    const input = host.querySelector<HTMLInputElement>(".zt-annot-tag-input")!;

    await act(() => {
      input.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: null }),
      );
    });

    expect(onSaveTags).not.toHaveBeenCalled();
  });

  it("leaves the comment editor that replaced it open as it goes", async () => {
    const { host, store, onSaveTags } = await mountCard();
    await click(tagToggle(host));

    await click(field(host)!);

    expect(onSaveTags).toHaveBeenCalledOnce();
    expect(store.getState().editing).toMatchObject({
      annotationKey: CARD.key,
      field: "comment",
    });
  });
});

function button(panel: Element, label: string): Element {
  return [...panel.querySelectorAll("button")].find(
    (node) => node.textContent === label,
  )!;
}

describe("a text field's draft on the card", () => {
  const conflict = (fresh: string) => ({ kind: "conflict" as const, fresh });

  it("shows a comment conflict and a Quoted Text conflict at once, each in its field's place, through a write in flight", async () => {
    const { host, onApplyAgain, onDiscardConflict } = await mountCard({
      selected: [],
      drafts: {
        comment: { text: "My comment", state: conflict("Zotero's comment") },
        text: { text: "My text", state: conflict("Zotero's text") },
      },
      mutation: { kind: "pending", write: "tags", session: true },
    });
    const panels = [...host.querySelectorAll(`.${themeHook.annotConflict}`)];
    expect(panels).toHaveLength(2);
    const [inExcerpt, inComment] = panels;
    expect(inExcerpt!.closest("blockquote")).not.toBeNull();
    expect(inExcerpt!.textContent).toContain("Zotero's text");
    expect(inComment!.closest("blockquote")).toBeNull();
    expect(inComment!.textContent).toContain("Zotero's comment");

    await click(button(inExcerpt!, m.annot_view_conflict_use_text()));
    await click(
      button(inComment!, m.annot_view_conflict_keep_zotero_comment()),
    );
    expect(onApplyAgain.mock.calls).toEqual([[CARD, "text"]]);
    expect(onDiscardConflict.mock.calls).toEqual([[CARD, "comment"]]);
  });

  it("holds Quoted Text in the Excerpt Block beside the colour rule, and a click on it continues it on a card selected alone", async () => {
    const held = {
      text: "alpha, corrected",
      state: { kind: "editing" as const },
      manualSave: true,
    };
    const { host, store, onSelectAnnotation } = await mountCard({
      selected: [],
      drafts: { text: held },
    });
    const panel = host.querySelector(`blockquote .${themeHook.annotDraft}`);
    expect(panel?.textContent).toContain(m.annot_view_text_draft());
    const text = [...panel!.querySelectorAll("div")].find(
      (el) => el.textContent === held.text,
    )!;
    await click(text);
    expect(onSelectAnnotation.mock.calls).toEqual([[CARD, "click", CARD.key]]);
    expect(store.getState().editing).toBeNull();

    await act(() =>
      store.setState({
        cardSelection: { selected: [CARD.key], anchor: null, focus: null },
      }),
    );
    await click(
      [...host.querySelectorAll("blockquote .zt-annot-draft div")].find(
        (el) => el.textContent === held.text,
      )!,
    );
    expect(store.getState().editing).toEqual({
      annotationKey: CARD.key,
      field: "text",
    });
    expect(host.querySelector("blockquote .cm-content")?.textContent).toBe(
      held.text,
    );
    expect(host.querySelector(`.${themeHook.annotDraft}`)).toBeNull();
  });

  it("keeps the typed text when Escape closes the editor while the blur's save is in flight", async () => {
    const { host, store, onSaveField } = await mountCard();
    await act(() =>
      store.setState({ editing: { annotationKey: CARD.key, field: "text" } }),
    );
    await act(() =>
      store.setState({
        fieldDrafts: {
          ...store.getState().fieldDrafts,
          text: new Map([
            [
              CARD.key,
              {
                annotationKey: CARD.key,
                attachmentKey: CARD.parentKey,
                serverID: "fixture",
                baseline: CARD.text!,
                text: "alpha, typed",
                state: { kind: "pending" },
              },
            ],
          ]),
        },
      }),
    );

    await press(host.querySelector("blockquote .cm-content")!, "Escape");
    expect(store.getState().editing).toBeNull();
    expect(onSaveField.mock.calls).toEqual([
      [CARD, "text", { text: "alpha, typed", automatic: true }],
    ]);
  });
});

describe("an image card's Excerpt Image demand", () => {
  it("states the request its resolution lands with, never one a later source superseded", async () => {
    const image: AnnotationRecord = {
      ...CARD,
      type: "image",
      text: null,
      comment: null,
    };
    const hostModel = makeAnnotHost(layerUnreadViewServices);
    cleanup.use(hostModel);
    const store = hostModel.openCards();
    store.setState({
      sources: new Map([
        [
          image.parentKey,
          {
            source: { kind: "zotero-local-api", serverID: "SERVER000001" },
            scope: "/zotero",
          },
        ],
      ]),
    });
    const reading = { image: null, current: false, status: "reading" } as const;
    const resolutions: PromiseWithResolvers<ExcerptRequest | null>[] = [];
    const demanded: (ExcerptRequest | null)[] = [];
    const actions = new Proxy<Partial<AnnotActions>>(
      {
        excerptImageRequest: () => {
          const resolution = Promise.withResolvers<ExcerptRequest | null>();
          resolutions.push(resolution);
          return resolution.promise;
        },
        openExcerptImage: () => ({
          demand: (request: ExcerptRequest | null) => demanded.push(request),
          release: () => {},
          subscribe: () => () => {},
          snapshot: () => reading,
        }),
      },
      {
        get: (target, name: keyof AnnotActions) =>
          target[name] ??
          (name === "renderComment" ? () => () => {} : () => null),
      },
    ) as AnnotActions;
    await mount(
      createElement(
        AnnotStoreProvider,
        { value: store },
        createElement(
          AnnotActionsContext,
          { value: actions },
          createElement(Annotation, {
            annot: image,
            place: cardPlace(image.key, null),
            collapsed: false,
            tabStop: true,
          }),
        ),
      ),
    );
    await act(() =>
      store.setState({
        sources: new Map([
          [
            image.parentKey,
            {
              source: { kind: "zotero-local-api", serverID: "OTHER0000001" },
              scope: "/zotero",
            },
          ],
        ]),
      }),
    );
    expect(resolutions).toHaveLength(2);
    const [first, second] = resolutions;
    const fromOther = { attachmentKey: "other" } as ExcerptRequest;

    await act(async () => {
      second!.resolve(fromOther);
      first!.resolve({ attachmentKey: "superseded" } as ExcerptRequest);
      await Promise.all([first!.promise, second!.promise]);
    });

    expect(demanded).toEqual([fromOther]);
  });
});
