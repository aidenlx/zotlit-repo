import type { App } from "obsidian";
import { describe, expect, it } from "vitest";

import { stubService } from "@zotlit/plugin-kernel/__fixtures__/service-stub.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import type { OriginatingNoteUpdateOutcome } from "./feedback.ts";
import {
  originatingNoteUpdateNotice,
  unpackedPartialNotices,
} from "./feedback.ts";

const app = stubService<App>("App", {});

describe("originatingNoteUpdateNotice", () => {
  it.each<{
    outcome: OriginatingNoteUpdateOutcome;
    notice: string | null;
  }>([
    { outcome: { outcome: "no-target" }, notice: null },
    {
      outcome: { outcome: "unavailable", name: "Original" },
      notice: m.template_workbench_update_unavailable({ name: "Original" }),
    },
    {
      outcome: { outcome: "save-failed", name: "Original" },
      notice: m.template_workbench_update_save_failed(),
    },
    {
      outcome: { outcome: "not-ready", name: "Original" },
      notice: m.template_workbench_update_not_ready(),
    },
    {
      outcome: {
        outcome: "updated",
        name: "Original",
        result: { bodyUpdated: true, duplicateRegionCount: 0 },
      },
      notice: m.template_workbench_updated_note({ name: "Original" }),
    },
    {
      outcome: {
        outcome: "updated",
        name: "Original",
        result: {
          bodyUpdated: false,
          duplicateRegionCount: 0,
          noManagedBlock: true,
        },
      },
      notice: m.template_workbench_note_update_result({
        name: "Original",
        result: m.notice_updated_note_no_managed_block(),
      }),
    },
    {
      outcome: {
        outcome: "updated",
        name: "Original",
        result: { bodyUpdated: false, duplicateRegionCount: 0 },
      },
      notice: m.template_workbench_note_update_result({
        name: "Original",
        result: m.notice_updated_note_no_region(),
      }),
    },
    {
      outcome: {
        outcome: "refused",
        name: "Original",
        result: {
          bodyUpdated: false,
          duplicateRegionCount: 0,
          diagnostic: {
            code: "missing-literature-note-template",
            document: "missing.md",
            hint: "Restore the template",
          },
        },
      },
      notice: m.notice_literature_note_template_missing({
        document: "missing.md",
      }),
    },
  ])("maps $outcome.outcome to its direct notice", ({ outcome, notice }) => {
    expect(originatingNoteUpdateNotice(app, outcome)).toBe(notice);
  });
});

describe("unpackedPartialNotices", () => {
  it("keeps the service outcome groups ordered and joins each group", () => {
    expect(
      unpackedPartialNotices({
        written: ["authors", "title"],
        kept: ["venue-line"],
        otherCase: ["Abstract"],
        refused: ["pages"],
      }),
    ).toEqual([
      m.notice_partials_unpacked({ names: "authors, title" }),
      m.notice_partials_kept({ names: "venue-line" }),
      m.notice_partials_other_case({ names: "Abstract" }),
      m.notice_partials_refused({ names: "pages" }),
    ]);
  });

  it("returns no notices when no partial changed", () => {
    expect(
      unpackedPartialNotices({
        written: [],
        kept: [],
        otherCase: [],
        refused: [],
      }),
    ).toEqual([]);
  });
});
