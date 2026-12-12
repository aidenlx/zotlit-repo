import { describe, expect, it } from "vitest";

import { exportTarget, exportTargetLabel } from "./export-file.ts";

import { SAMPLE_ITEM_CHOICES } from "#core/workbench-ui/selection-data.ts";

describe("Template Data export target", () => {
  it("exports the selected root of a real Item", () => {
    const item = { id: "PAPER2345" };
    expect(exportTarget(item, "note", null)).toEqual({
      indexedKey: item.id,
      root: "note",
    });
    expect(exportTarget(item, "filename", null)).toEqual({
      indexedKey: item.id,
      root: "filename",
    });
  });

  it("exports a selected annotation by its own key", () => {
    expect(exportTarget({ id: "PAPER2345" }, "annotation", "ANNO6789")).toEqual(
      {
        indexedKey: "ANNO6789",
        root: "annotation",
      },
    );
  });

  it("falls back to the Item root while no real annotation is selected", () => {
    const target = exportTarget({ id: "PAPER2345" }, "annotation", null);
    expect(target).toEqual({
      indexedKey: "PAPER2345",
      root: "note",
    });
    expect(exportTargetLabel("annotation", target)).toBe(
      "Export selected paper data",
    );
  });

  it("names a real selected annotation as the exact template data export", () => {
    const target = exportTarget({ id: "PAPER2345" }, "annotation", "ANNO6789");
    expect(exportTargetLabel("annotation", target)).toBe(
      "Save template data as JSON",
    );
  });

  it("offers no export without a real Item", () => {
    expect(exportTarget(null, "note", null)).toBeNull();
    expect(
      exportTarget({ id: SAMPLE_ITEM_CHOICES[0]!.id }, "note", null),
    ).toBeNull();
  });
});
