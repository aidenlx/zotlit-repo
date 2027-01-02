import { afterEach, expect, it, vi } from "vitest";

import type { UseKind } from "@zotlit/plugin-services/obsidian/use-ledger/service.ts";

import { recentReason } from "./reason.ts";

import { holdNow, useAt } from "#__fixtures__/library.ts";

const PAPER = "ART2FULL";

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
    name: "a Zotero read",
    fields: {
      lastActivity: "2025-01-01T12:00:00Z",
      lastActivitySource: "read",
    },
    ledger: { [PAPER]: useAt("opened", "2025-01-01T00:00:00Z") },
    expected: "read 12 hours ago in Zotero",
  },
])("describes $name", ({ fields, ledger = {}, expected }) => {
  holdNow("2025-01-02T00:00:00Z");
  expect(recentReason({ indexedKey: PAPER, values: fields }, ledger)).toBe(
    expected,
  );
});

it.each([
  {
    name: "an Obsidian use older than Zotero's last activity",
    fields: {
      lastActivity: "2024-12-01T00:00:00Z",
      lastActivitySource: "use",
    },
    ledger: { [PAPER]: useAt("cited", "2025-01-01T00:00:00Z") },
  },
  {
    name: "an invalid activity instant",
    fields: { lastActivity: "invalid", lastActivitySource: "added" },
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
  ledger?: Readonly<Record<string, ReturnType<typeof useAt>>>;
}[])("leaves out $name", ({ fields, ledger = {} }) => {
  holdNow("2025-01-02T00:00:00Z");
  expect(
    recentReason({ indexedKey: PAPER, values: fields }, ledger),
  ).toBeNull();
});

it("uses the winning Use kind when its instant matches", () => {
  holdNow("2025-01-02T00:00:00Z");
  const fields = {
    lastActivity: "2025-01-01T00:00:00Z",
    lastActivitySource: "use",
  };
  const reasons = (["opened", "cited"] satisfies UseKind[]).map((kind) =>
    recentReason(
      { indexedKey: PAPER, values: fields },
      {
        OTHER234: useAt("read", "2025-01-01T00:00:00Z"),
        [PAPER]: useAt(kind, "2025-01-01T00:00:00Z"),
      },
    ),
  );
  expect(reasons).toEqual([
    "opened 1 day ago in Obsidian",
    "cited 1 day ago in Obsidian",
  ]);
});

it("names the read of a PDF that got its paper after the read", () => {
  holdNow("2025-01-02T00:00:00Z");
  expect(
    recentReason(
      {
        indexedKey: PAPER,
        values: {
          lastActivity: "2025-01-01T00:00:00Z",
          lastActivitySource: "use",
        },
      },
      {
        [PAPER]: useAt("opened", "2024-12-01T00:00:00Z"),
        PDF2LIVE: useAt("read", "2025-01-01T00:00:00Z"),
      },
    ),
  ).toBe("read 1 day ago in Obsidian");
});
