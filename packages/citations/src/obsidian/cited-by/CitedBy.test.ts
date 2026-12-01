import type {
  CitationOccurrence,
  CitedByGroup,
} from "#obsidian/citation-index/service.ts";
import { describe, expect, it } from "vitest";

import * as m from "@zotlit/plugin-messages/messages.ts";

import {
  citedByStatuses,
  duplicateNoteNames,
  filterGroups,
  sourceLabel,
} from "./CitedBy.tsx";
import { collapseAll, expandAll, toggleGroup, toggleSearch } from "./model.ts";
import type { CitedByPreview, ReadyPreview } from "./store.ts";
import {
  citationContext,
  contextParts,
  excerptKey,
  occurrenceID,
  previewContexts,
  sortCitedByGroups,
} from "./store.ts";

const body = "A reason cites @doe2024 here.\n";
const occurrence = at(body, "@doe2024");
const group: CitedByGroup = {
  path: "Notes/draft.md",
  occurrences: [occurrence],
};

function at(source: string, raw: string): CitationOccurrence {
  const offset = source.indexOf(raw);
  const line = source.slice(0, offset).split("\n").length - 1;
  const col = offset - source.lastIndexOf("\n", offset - 1) - 1;
  return {
    kind: "citekey",
    raw: raw.slice(1),
    position: {
      start: { line, col, offset },
      end: { line, col: col + raw.length, offset: offset + raw.length },
    },
  };
}

function preview(source: string): ReadyPreview {
  return {
    status: "ready",
    source,
    outline: { sections: [], listItems: [] },
    cache: null,
  };
}

describe("Cited By preview contexts", () => {
  it("reads the context of an occurrence at its held position", () => {
    const shifted = `Typed first.\n${body}`;
    const moved = at(shifted, "@doe2024");

    expect(
      previewContexts(preview(shifted), [moved])[occurrenceID(moved)],
    ).toMatchObject({
      status: "ready",
      token: {
        start: moved.position.start.offset,
        end: moved.position.end.offset,
      },
    });
  });

  it("shows no context for an occurrence that does not fit the source", () => {
    const shifted = `Typed first.\n${body}`;

    expect(
      previewContexts(preview(shifted), [occurrence])[occurrenceID(occurrence)],
    ).toEqual({ status: "unavailable" });
  });
});

describe("Cited By status presentation", () => {
  it.each([
    ["complete", "fresh", []],
    ["indexing", "fresh", [m.cited_by_indexing()]],
    ["degraded", "fresh", [m.cited_by_coverage_degraded()]],
    ["complete", null, [m.cited_by_resolving()]],
    ["complete", "failed", [m.cited_by_resolution_degraded()]],
    [
      "degraded",
      "failed",
      [m.cited_by_coverage_degraded(), m.cited_by_resolution_degraded()],
    ],
  ] as const)(
    "presents %s coverage and %s resolution",
    (coverage, resolution, messages) => {
      expect(
        citedByStatuses(coverage, resolution).map(({ message }) => message),
      ).toEqual(messages);
    },
  );

  it("labels duplicate note names with their folders and the active note as self", () => {
    const groups: CitedByGroup[] = [
      { ...group, path: "A/draft.md" },
      { ...group, path: "B/draft.md" },
      { ...group, path: "B/unique.md" },
    ];
    const duplicates = duplicateNoteNames(groups);

    expect(
      sourceLabel("A/draft.md", {
        activePath: null,
        duplicateNames: duplicates,
      }),
    ).toBe("draft — A");
    expect(
      sourceLabel("B/unique.md", {
        activePath: null,
        duplicateNames: duplicates,
      }),
    ).toBe("unique");
    expect(
      sourceLabel("A/draft.md", {
        activePath: "A/draft.md",
        duplicateNames: duplicates,
      }),
    ).toBe(m.cited_by_this_note());
  });
});

describe("Cited By filtering", () => {
  const secondBody = "Draft text.\nA second note cites @doe2024 in context.\n";
  const secondOccurrence = at(secondBody, "@doe2024");
  const groups: CitedByGroup[] = [
    group,
    { path: "Research/second.md", occurrences: [secondOccurrence] },
  ];
  const previews: Record<string, CitedByPreview> = {
    [group.path]: preview(body),
    "Research/second.md": preview(secondBody),
  };

  it("keeps every occurrence of a group whose path matches", () => {
    expect(
      filterGroups(groups, {
        search: "second",
        previews,
        moreContext: false,
        expansions: {},
      }),
    ).toEqual([groups[1]]);
  });

  it("keeps only occurrences whose loaded context matches", () => {
    const filtered = filterGroups(groups, {
      search: "in context",
      previews,
      moreContext: false,
      expansions: {},
    });
    expect(filtered).toEqual([groups[1]]);
  });

  it("does not match loading or unavailable previews", () => {
    expect(
      filterGroups(groups, {
        search: "reason cites",
        previews: {
          [group.path]: { status: "loading" },
          "Research/second.md": { status: "unavailable" },
        },
        moreContext: false,
        expansions: {},
      }),
    ).toEqual([]);
  });

  it("uses the current target's preview rather than stale cached context", () => {
    expect(
      filterGroups([{ ...group, path: "Research/second.md" }], {
        search: "reason cites",
        previews: { "Research/second.md": preview(secondBody) },
        moreContext: false,
        expansions: {},
      }),
    ).toEqual([]);
  });
});

describe("Cited By store transitions", () => {
  it("collapses and expands the visible source groups", () => {
    const note = { collapsed: ["hidden.md"], expansions: {} };
    expect(collapseAll(["a.md", "b.md"])(note).collapsed).toEqual([
      "hidden.md",
      "a.md",
      "b.md",
    ]);
    expect(
      expandAll(["a.md"])(collapseAll(["a.md", "b.md"])(note)).collapsed,
    ).toEqual(["hidden.md", "b.md"]);
    expect(toggleGroup("hidden.md")(note).collapsed).toEqual([]);
  });

  it("clears the query when search closes and preserves it when search opens", () => {
    const closed = {
      search: "draft",
      searchVisible: false,
      moreContext: false,
      sort: "alphabetical" as const,
    };
    expect(toggleSearch(closed)).toEqual({ ...closed, searchVisible: true });
    expect(toggleSearch({ ...closed, searchVisible: true })).toEqual({
      ...closed,
      search: "",
      searchVisible: false,
    });
  });

  it("sorts all modes and breaks equal facts by vault path", () => {
    const groups = [
      { ...group, path: "A/beta.md" },
      { ...group, path: "B/alpha.md" },
      { ...group, path: "C/alpha.md" },
    ];
    const facts = {
      "A/beta.md": { name: "beta", ctime: 3, mtime: 2 },
      "B/alpha.md": { name: "alpha", ctime: 1, mtime: 3 },
      "C/alpha.md": { name: "alpha", ctime: 2, mtime: 1 },
    };
    expect(
      sortCitedByGroups(
        groups,
        "alphabetical",
        (path) => facts[path as keyof typeof facts],
      ).map(({ path }) => path),
    ).toEqual(["B/alpha.md", "C/alpha.md", "A/beta.md"]);
    expect(
      sortCitedByGroups(
        groups,
        "byModifiedTime",
        (path) => facts[path as keyof typeof facts],
      ).map(({ path }) => path),
    ).toEqual(["B/alpha.md", "A/beta.md", "C/alpha.md"]);
    expect(
      sortCitedByGroups(
        groups,
        "byCreatedTime",
        (path) => facts[path as keyof typeof facts],
      ).map(({ path }) => path),
    ).toEqual(["A/beta.md", "C/alpha.md", "B/alpha.md"]);
  });

  it("highlights the citation inside its compact context", () => {
    const context = citationContext(body, occurrence, null);
    expect(context.status).toBe("ready");
    if (context.status !== "ready") return;
    expect(contextParts(body, context)).toEqual({
      before: "A reason cites ",
      token: "@doe2024",
      after: " here.",
      ellipsisBefore: false,
      ellipsisAfter: false,
      canExpandBefore: false,
      canExpandAfter: false,
    });
    expect(excerptKey(group.path, occurrence)).toContain(group.path);
  });
});
