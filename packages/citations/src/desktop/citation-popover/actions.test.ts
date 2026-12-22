// @vitest-environment happy-dom
import type { CitationEntryBlock } from "#obsidian/citation-popover/blocks.ts";
import { Effect } from "effect";
import type { Workspace } from "obsidian";
import { Keymap, Menu } from "obsidian";
import type { MouseEvent } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { testNotifier } from "@zotlit/obsidian-kit/__fixtures__/notifier.ts";
import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";

import type { CitationPopoverActionDeps } from "./actions.ts";
import { createCitationPopoverActions } from "./actions.ts";

const menuMock = Menu as typeof Menu & {
  instances: {
    items: { title: string; click: () => void }[];
    position: { x: number; y: number } | null;
  }[];
};

const block = (
  overrides: Partial<CitationEntryBlock> = {},
): CitationEntryBlock => ({
  kind: "entry",
  citekey: "doe2024",
  marker: undefined,
  serial: undefined,
  content: [{ t: "Str", c: "Doe (2024)" }],
  summary: "Doe (2024): Book",
  itemKey: "BOOK0001",
  groupID: null,
  attachments: [],
  ...overrides,
});

function click({
  button = 0,
  detail = 1,
}: { button?: number; detail?: number } = {}): MouseEvent {
  const target: Element = document.createElement("div");
  const native = new globalThis.MouseEvent("click", { button, detail });
  return {
    button,
    detail,
    currentTarget: target,
    nativeEvent: native,
  } satisfies Partial<MouseEvent> as MouseEvent;
}

function actions(prepare?: CitationPopoverActionDeps["prepare"]) {
  const opened: [citekey: string, pane: unknown][] = [];
  const hide = vi.fn();
  const showInLibrary = vi.fn();
  const notifier = testNotifier();
  const settled = Promise.withResolvers<boolean>();
  return {
    opened,
    hide,
    showInLibrary,
    settled: settled.promise,
    notices: notifier.notices,
    ...createCitationPopoverActions({
      host: {
        workspace: stubService<Workspace>("Workspace", { trigger: vi.fn() }),
      },
      open: (entry, pane) => opened.push([entry.citekey!, pane]),
      hide,
      showInLibrary,
      switchProfile: vi.fn(),
      prepare,
      onDoneSettled: settled.resolve,
      showNotice: (message: string) => {
        Effect.runSync(notifier.service.show(message));
      },
      log: vi.fn(),
    }),
  };
}

beforeEach(() => {
  menuMock.instances = [];
});

describe("createCitationPopoverActions", () => {
  it("opens the work's note in the pane the click asks for", () => {
    const { onOpenNote, opened } = actions();

    onOpenNote(block(), click());
    vi.spyOn(Keymap, "isModEvent").mockReturnValue("tab");
    onOpenNote(block({ citekey: "smith2025" }), click());
    onOpenNote(block({ citekey: "gray2019" }), click({ button: 1 }));

    expect(opened).toEqual([
      ["doe2024", false],
      ["smith2025", "tab"],
      ["gray2019", "tab"],
    ]);
  });

  it("opens a single Attachment straight away", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { onOpenAttachment } = actions();

    onOpenAttachment(
      block({
        attachments: [{ key: "ATT1", groupID: null, label: "paper.pdf" }],
      }),
      click(),
    );

    expect(open).toHaveBeenCalledExactlyOnceWith(
      "zotero://open/library/items/ATT1",
    );
    expect(menuMock.instances).toEqual([]);
  });

  it("keeps the popover open when the last Attachment disappears before opening", async () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { onOpenAttachment, onDone, hide, settled } = actions(
      async (current) => ({
        ...current,
        attachments: [],
      }),
    );

    onOpenAttachment(
      block({
        attachments: [{ key: "ATT1", groupID: null, label: "paper.pdf" }],
      }),
      click(),
    );
    onDone();
    await settled;

    expect(menuMock.instances).toEqual([]);
    expect(open).not.toHaveBeenCalled();
    expect(hide).not.toHaveBeenCalled();
  });

  it.each(["fresh"])(
    "keeps the popover open and shows a notice when the %s Attachments are unreadable",
    async (read) => {
      const open = vi.spyOn(window, "open").mockReturnValue(null);
      const fresh = read === "fresh";
      const attachment = { key: "ATT1", groupID: null, label: "paper.pdf" };
      const { onOpenAttachment, onDone, hide, notices, settled } = actions(
        fresh
          ? async (current) => ({ ...current, attachments: "unreadable" })
          : undefined,
      );

      onOpenAttachment(
        block({ attachments: fresh ? [attachment] : "unreadable" }),
        click(),
      );
      onDone();
      await settled;

      expect(hide).not.toHaveBeenCalled();
      expect(menuMock.instances).toEqual([]);
      expect(open).not.toHaveBeenCalled();
      expect(notices).toHaveLength(1);
    },
  );

  it("offers a menu when the Item carries several Attachments", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const { onOpenAttachment } = actions();

    onOpenAttachment(
      block({
        attachments: [
          { key: "ATT1", groupID: null, label: "paper.pdf" },
          { key: "ATT2", groupID: null, label: "notes.pdf" },
        ],
      }),
      click(),
    );

    const menu = menuMock.instances[0];
    expect(menu?.items.map((item) => item.title)).toEqual([
      "paper.pdf",
      "notes.pdf",
    ]);
    expect(open).not.toHaveBeenCalled();
    menu?.items[1]?.click();
    expect(open).toHaveBeenCalledExactlyOnceWith(
      "zotero://open/library/items/ATT2",
    );
  });
});
