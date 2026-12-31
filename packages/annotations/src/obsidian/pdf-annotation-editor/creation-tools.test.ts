import type { EditingCapability } from "#obsidian/annotation-repository/capability.ts";
import { expect, it } from "vitest";

import { creationTools } from "./creation-tools.ts";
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

const toolsUnder = (capability: EditingCapability) =>
  creationTools({ colors: COLORS, capability, now: NOW });

it("gives each tool its color, with nothing in the way where the user can edit", () => {
  expect(
    toolsUnder({ kind: "writable" }).map(({ id, color, blocked }) => ({
      id,
      color,
      blocked,
    })),
  ).toEqual(MARK_TOOLS.map((id) => ({ id, color: COLORS[id], blocked: null })));
});

it.each([
  { kind: "read-only", reason: "zotero-unavailable" },
  { kind: "read-only", reason: "library-read-only" },
  { kind: "cooldown", retryAfter: deadlineAfter(NOW, 30) },
] satisfies EditingCapability[])(
  "says why no tool is available under $kind",
  (capability) => {
    const { detail, label } = editingCapabilityCopy(capability, NOW);
    expect(toolsUnder(capability).map(({ blocked }) => blocked)).toEqual(
      MARK_TOOLS.map(() => detail ?? label),
    );
  },
);
