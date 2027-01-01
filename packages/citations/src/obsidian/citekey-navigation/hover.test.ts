import { Option } from "effect";
import { Keymap } from "obsidian";
import { describe, expect, it, vi } from "vitest";

import type { CitationHoverGesture, HoverPreferences } from "./hover.ts";
import {
  citationHoverIntent,
  hostHoverPreferences,
  hoverPreferences,
} from "./hover.ts";
import { hoverGesture } from "./shell.ts";

import { defaults } from "#__fixtures__/settings.ts";

const gesture = (
  overrides: Partial<CitationHoverGesture> = {},
): CitationHoverGesture => ({
  pointerType: "mouse",
  mod: false,
  mode: "reading",
  ...overrides,
});

const hover = (
  overrides: Partial<HoverPreferences> = {},
): HoverPreferences => ({
  ...hoverPreferences(defaults),
  ...overrides,
});

describe("citationHoverIntent under the Citation Popover", () => {
  it("stacks every work a citation names, in the order it names them", () => {
    expect(
      citationHoverIntent(gesture(), hover(), ["doe2024", "smith2025"]),
    ).toEqual({ kind: "popover", citekeys: ["doe2024", "smith2025"] });
  });

  it("holds a mode whose Require Mod is on back until Mod is held", () => {
    expect(
      citationHoverIntent(gesture({ mode: "source" }), hover(), ["doe2024"]),
    ).toEqual({ kind: "nothing", reason: "needs-mod" });
    expect(
      citationHoverIntent(gesture({ mode: "source", mod: true }), hover(), [
        "doe2024",
      ]),
    ).toEqual({ kind: "popover", citekeys: ["doe2024"] });
  });

  it("reads the Require Mod toggle of the mode the hover happened in", () => {
    const requireReadingOnly = hover({
      requireMod: { source: false, "live-preview": false, reading: true },
    });

    expect(
      citationHoverIntent(gesture({ mode: "reading" }), requireReadingOnly, [
        "doe2024",
      ]),
    ).toEqual({ kind: "nothing", reason: "needs-mod" });
    expect(
      citationHoverIntent(gesture({ mode: "source" }), requireReadingOnly, [
        "doe2024",
      ]).kind,
    ).toBe("popover");
  });

  it("shows nothing to a pen or a finger", () => {
    expect(
      citationHoverIntent(gesture({ pointerType: "touch" }), hover(), [
        "doe2024",
      ]),
    ).toEqual({ kind: "nothing", reason: "not-a-mouse" });
    expect(
      citationHoverIntent(gesture({ pointerType: undefined }), hover(), [
        "doe2024",
      ]).kind,
    ).toBe("popover");
  });
});

describe("hoverGesture", () => {
  it.each([
    [
      "citation.hover-require-mod-source",
      { surface: "editor", editorMode: "source" },
    ],
    [
      "citation.hover-require-mod-live-preview",
      { surface: "editor", editorMode: "live-preview" },
    ],
    ["citation.hover-require-mod-reading", { surface: "reading" }],
  ] as const)(
    "holds the hover back until Mod is held under %s",
    (setting, where) => {
      vi.spyOn(Keymap, "isModifier").mockImplementation(
        (event, modifier) => modifier === "Mod" && event.ctrlKey,
      );
      const preferences = hoverPreferences({
        ...defaults,
        "citation.hover-require-mod-source": false,
        "citation.hover-require-mod-live-preview": false,
        "citation.hover-require-mod-reading": false,
        [setting]: true,
      });

      const intents = [false, true].map((ctrlKey) =>
        citationHoverIntent(
          hoverGesture(
            { pointerType: "mouse", ctrlKey } as PointerEvent,
            where,
          ),
          preferences,
          ["doe2024"],
        ),
      );

      expect(intents).toEqual([
        { kind: "nothing", reason: "needs-mod" },
        { kind: "popover", citekeys: ["doe2024"] },
      ]);
    },
  );
});

describe("citationHoverIntent under Page preview", () => {
  const preview = hover({ action: "page-preview" });

  it("previews the one work a citation names", () => {
    expect(citationHoverIntent(gesture(), preview, ["doe2024"])).toEqual({
      kind: "page-preview",
      citekey: "doe2024",
    });
  });

  it("previews nothing for a multi-item citation", () => {
    expect(
      citationHoverIntent(gesture(), preview, ["doe2024", "smith2025"]),
    ).toEqual({ kind: "nothing", reason: "not-direct" });
  });

  it("leaves the Mod gate to the Page preview plugin's own settings", () => {
    expect(
      citationHoverIntent(gesture({ mode: "source" }), preview, ["doe2024"]),
    ).toEqual({ kind: "page-preview", citekey: "doe2024" });
  });
});

describe("hostHoverPreferences", () => {
  const showPopover = Option.some(() => undefined);

  it.each([
    ["popover", showPopover, "popover"],
    ["popover", Option.none(), "off"],
    ["page-preview", Option.none(), "page-preview"],
    ["off", showPopover, "off"],
  ] as const)(
    "turns the stored action %s with the host's popover %o into %s",
    (action, popover, offered) => {
      const stored = hover({ action });
      expect(hostHoverPreferences(stored, popover)).toEqual({
        ...stored,
        action: offered,
      });
    },
  );
});
