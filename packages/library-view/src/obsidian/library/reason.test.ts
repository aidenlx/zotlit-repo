import { afterEach, expect, it, vi } from "vitest";

import type { UseKind } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";

import { recentReason } from "./reason.ts";

import { holdNow, useAt } from "#__fixtures__/library.ts";

afterEach(() => vi.restoreAllMocks());

it.each([
  {
    name: "an Item added in Zotero",
    fields: {
      lastActivity: "2025-01-01T00:00:00Z",
      lastActivitySource: "added",
    },
    expected: "added to Zotero 1 day ago",
  },
  {
    name: "a Zotero note edit",
    fields: {
      lastActivity: "2025-01-01T00:00:00Z",
      lastActivitySource: "note",
    },
    expected: "notes edited in Zotero 1 day ago",
  },
  {
    name: "a Zotero annotation edit",
    fields: {
      lastActivity: "2025-01-01T00:00:00Z",
      lastActivitySource: "annotation",
    },
    expected: "notes edited in Zotero 1 day ago",
  },
  {
    name: "a Zotero read",
    fields: {
      lastActivity: "2025-01-01T12:00:00Z",
      lastActivitySource: "read",
    },
    use: useAt("opened", "2025-01-01T00:00:00Z"),
    expected: "read 12 hours ago in Zotero",
  },
  ...(
    [
      ["read", "read 1 day ago in Obsidian"],
      ["opened", "opened 1 day ago in Obsidian"],
      ["cited", "cited 1 day ago in Obsidian"],
    ] as const
  ).map(([kind, expected]) => ({
    name: `an Obsidian ${kind}`,
    fields: {
      lastActivity: "2025-01-01T00:00:00Z",
      lastActivitySource: "use",
    },
    use: useAt(kind, "2025-01-01T00:00:00Z"),
    expected,
  })),
])("describes $name", ({ fields, use, expected }) => {
  holdNow("2025-01-02T00:00:00Z");
  expect(recentReason(fields, use)).toBe(expected);
});

it.each([
  {
    name: "an Obsidian use older than Zotero's last activity",
    fields: {
      lastActivity: "2024-12-01T00:00:00Z",
      lastActivitySource: "use",
    },
    use: useAt("cited", "2025-01-01T00:00:00Z"),
  },
  {
    name: "an invalid activity instant",
    fields: { lastActivity: "invalid", lastActivitySource: "added" },
  },
  {
    name: "an unknown activity source",
    fields: {
      lastActivity: "2025-01-01T00:00:00Z",
      lastActivitySource: "unknown",
    },
  },
  {
    name: "a use without its ledger entry",
    fields: {
      lastActivity: "2025-01-01T00:00:00Z",
      lastActivitySource: "use",
    },
  },
] satisfies {
  name: string;
  fields: Readonly<Record<string, string>>;
  use?: ReturnType<typeof useAt>;
}[])("leaves out $name", ({ fields, use }) => {
  holdNow("2025-01-02T00:00:00Z");
  expect(recentReason(fields, use)).toBeNull();
});

it("uses the winning Use kind when its instant matches", () => {
  holdNow("2025-01-02T00:00:00Z");
  const fields = {
    lastActivity: "2025-01-01T00:00:00Z",
    lastActivitySource: "use",
  };
  const reasons = (["opened", "cited"] satisfies UseKind[]).map((kind) =>
    recentReason(fields, useAt(kind, "2025-01-01T00:00:00Z")),
  );
  expect(reasons).toEqual([
    "opened 1 day ago in Obsidian",
    "cited 1 day ago in Obsidian",
  ]);
});
