import type {
  AmbiguousCitationBlock,
  CitationEntryBlock,
  UnresolvedCitationBlock,
} from "#obsidian/citation-popover/blocks.ts";
import type { MouseEvent } from "react";
import { describe, expect, it, vi } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import type { CitationPopoverActions } from "./actions.ts";
import {
  brokenCitationMessage,
  entryActions,
  entryGutter,
  runEntryAction,
  serialLabel,
} from "./content.tsx";

const entry = (
  overrides: Partial<CitationEntryBlock> = {},
): CitationEntryBlock => ({
  kind: "entry",
  citekey: "doe2024",
  marker: undefined,
  serial: undefined,
  content: [{ t: "Str", c: "Doe (2024)." }],
  summary: "Doe (2024): Book",
  itemKey: "BOOK0001",
  groupID: null,
  attachments: [],
  ...overrides,
});

describe("Citation Popover presentation", () => {
  it("uses an Entry Marker before the Entry Serial", () => {
    const marker = [{ t: "Str" as const, c: "[1]" }];
    expect(entryGutter(entry({ marker, serial: 7 }))).toEqual(marker);
    expect(entryGutter(entry({ serial: 7 }))).toBe(7);
    expect(entryGutter(entry())).toBeNull();
  });

  it("labels unresolved work by its lookup state", () => {
    const unresolved: UnresolvedCitationBlock = {
      kind: "unresolved",
      citekey: "doe2024",
    };
    expect(brokenCitationMessage(unresolved, true)).toBe(
      m.references_citekey_pending({ citekey: "doe2024" }),
    );
    expect(serialLabel(unresolved, true)).toBe("…");
    expect(brokenCitationMessage(unresolved, false)).toBe(
      m.references_citekey_unresolved({ citekey: "doe2024" }),
    );
    expect(serialLabel(unresolved, false)).toBe("⚠");
  });

  it("labels an ambiguous work and keeps its warning serial", () => {
    const ambiguous = {
      kind: "ambiguous",
      citekey: "doe2024",
      candidates: [],
    } satisfies AmbiguousCitationBlock;
    expect(brokenCitationMessage(ambiguous, true)).toBe(
      m.references_citekey_ambiguous({ citekey: "doe2024" }),
    );
    expect(serialLabel(ambiguous, true)).toBe("⚠");
  });

  it.each([
    [[], ["note", "zotero", "library"]],
    [
      [{ key: "ATT1", groupID: null, label: "paper.pdf" }],
      ["note", "zotero", "library", "attachment"],
    ],
    ["unreadable", ["note", "zotero", "library", "attachment"]],
  ] as const)("offers actions for attachments %o", (attachments, expected) => {
    expect(entryActions(entry({ attachments }))).toEqual(expected);
  });
});

describe("Citation Popover actions", () => {
  it.each([
    ["note", "onOpenNote"],
    ["zotero", "onOpenInZotero"],
    ["library", "onShowInLibrary"],
    ["attachment", "onOpenAttachment"],
  ] as const)("runs %s and closes the popover", (kind, method) => {
    const actions: CitationPopoverActions = {
      onOpenNote: vi.fn(),
      onOpenInZotero: vi.fn(),
      onShowInLibrary: vi.fn(),
      onOpenAttachment: vi.fn(),
      onDone: vi.fn(),
      onSwitchProfile: vi.fn(),
    };
    const block = entry();
    const event = {} as MouseEvent<HTMLElement>;

    runEntryAction(kind, block, { actions, event });

    expect(actions[method]).toHaveBeenCalledOnce();
    expect(actions.onDone).toHaveBeenCalledOnce();
  });
});
