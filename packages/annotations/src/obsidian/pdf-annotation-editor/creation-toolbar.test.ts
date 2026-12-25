// @vitest-environment happy-dom

import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import { expect, it, vi } from "vitest";

import type {
  CreationToolbarActivate,
  CreationToolbarControl,
  CreationToolbarControlId,
} from "./creation-toolbar.ts";
import { creationToolbar, renderCreationToolbar } from "./creation-toolbar.ts";
import type { MarkTool } from "./tools.ts";
import { MARK_TOOLS } from "./tools.ts";

import { deadlineAfter } from "#__fixtures__/annotation-repository/capability.ts";
import { editingCapabilityCopy } from "#obsidian/annotation-repository/capability-copy.ts";

const NOW = Temporal.Instant.from("2026-09-17T10:00:00Z");

const COLORS = {
  highlight: "#ffd400",
  underline: "#2ea8e5",
  note: "#5fb236",
  text: "#e56eee",
  image: "#ff6666",
  ink: "#a28ae5",
} as const;

function halves(tool: MarkTool): CreationToolbarControlId[] {
  return [tool, `${tool}-color`];
}

function model(
  overrides: {
    armed?: MarkTool | null;
    marksVisible?: boolean;
    capability?: EditingCapability;
  } = {},
): readonly CreationToolbarControl[] {
  return creationToolbar({
    armed: overrides.armed ?? null,
    colors: COLORS,
    marksVisible: overrides.marksVisible ?? true,
    capability: overrides.capability ?? { kind: "writable" },
    now: NOW,
  });
}

function toolbarSlot(): HTMLElement {
  return document.createElement("div");
}

function draw(
  slot: HTMLElement,
  controls = model(),
  activate = vi.fn<CreationToolbarActivate>(),
): { activate: typeof activate } {
  renderCreationToolbar(slot, controls, activate);
  return { activate };
}

it.each([
  { kind: "read-only", reason: "zotero-unavailable" },
  { kind: "read-only", reason: "library-read-only" },
  { kind: "cooldown", retryAfter: deadlineAfter(NOW, 30) },
] satisfies EditingCapability[])(
  "stands the writing controls down in place and says why under $kind",
  (capability) => {
    const controls = model({ armed: "highlight", capability });
    const copy = editingCapabilityCopy(capability, NOW);
    const writing: string[] = MARK_TOOLS.flatMap(halves);

    expect(
      controls.filter(({ disabled }) => disabled).map(({ id }) => id),
    ).toEqual(writing);
    for (const control of controls) {
      if (!writing.includes(control.id)) continue;
      expect(control.tooltip).toBe(copy.detail ?? copy.label);
    }
  },
);

it.each([
  { kind: "writable" },
  { kind: "authorization-required", online: true, problem: "No key" },
] satisfies EditingCapability[])(
  "enables editing tools with %o",
  (capability) => {
    const live = model({ armed: "highlight", capability }).filter(
      ({ disabled }) => !disabled,
    );

    expect(live.map(({ id }) => id)).toEqual([
      ...MARK_TOOLS.flatMap(halves),
      "visibility",
    ]);
  },
);

it("marks a blocked control disabled and gives it no listener", () => {
  const slot = toolbarSlot();
  const { activate } = draw(
    slot,
    model({ capability: { kind: "read-only", reason: "library-read-only" } }),
  );

  const highlight = slot.querySelector<HTMLElement>(
    '[data-zt-tool="highlight"]',
  )!;
  highlight.click();

  expect(highlight.getAttribute("aria-disabled")).toBe("true");
  expect(activate).not.toHaveBeenCalled();
});

it("runs nothing for a press on a control that was stood down after it was built", () => {
  const slot = toolbarSlot();
  const activate = vi.fn<CreationToolbarActivate>();
  draw(slot, model(), activate);
  const highlight = slot.querySelector<HTMLElement>(
    '[data-zt-tool="highlight"]',
  )!;

  draw(
    slot,
    model({ capability: { kind: "read-only", reason: "zotero-unavailable" } }),
    activate,
  );
  highlight.click();
  highlight.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));

  expect(activate).not.toHaveBeenCalled();
});
