import { expect, it, vi } from "vitest";

import { fileOf, keptOf, keptValues } from "#/obsidian/kept.ts";

it("gives an extension's kept values back, and reports a change only when a value changes", () => {
  const values = new Map<string, string>();
  const changed = vi.fn();
  const kept = keptValues(values, changed);

  kept.set("zotlit-attachment", "SHRDKEY2");
  kept.set("zotlit-attachment", "SHRDKEY2");
  expect(kept.get("zotlit-attachment")).toBe("SHRDKEY2");
  kept.set("zotlit-attachment", null);

  expect(kept.get("zotlit-attachment")).toBeNull();
  expect(values.size).toBe(0);
  expect(changed).toHaveBeenCalledTimes(2);
});

it("reads the kept values of a saved view state and skips values that are not text", () => {
  expect([
    ...(keptOf({
      file: "papers/shared.pdf",
      kept: { "zotlit-attachment": "SHRDKEY2", page: 3 },
    }) ?? []),
  ]).toEqual([["zotlit-attachment", "SHRDKEY2"]]);
  expect(keptOf({ file: "papers/shared.pdf" })).toBeNull();
  expect(keptOf(null)).toBeNull();
  expect(fileOf({ file: "papers/shared.pdf" })).toBe("papers/shared.pdf");
});
