import { describe, expect, it } from "vitest";

import {
  finishChipEdit,
  matchFor,
  removeDraftItem,
  suggestionsFor,
  valueOf,
  valueSuggestions,
  vaultWriteDecision,
  withPending,
} from "./vault-editors.tsx";

describe("vault drafts", () => {
  it("commits text, numbers and dates in the form frontmatter stores", () => {
    expect(valueOf("text", { text: "two lines\n  ", items: [] })).toBe(
      "two lines",
    );
    expect(valueOf("number", { text: " 13 ", items: [] })).toBe(13);
    expect(valueOf("number", { text: "thirteen", items: [] })).toBeUndefined();
    expect(valueOf("number", { text: "  ", items: [] })).toBeNull();
    expect(valueOf("date", { text: "2025-01-02", items: [] })).toBe(
      "2025-01-02",
    );
  });

  it("commits pending and in-place list edits without splitting commas or adding repeats", () => {
    expect(valueOf("multitext", { text: "c, d", items: ["a"] })).toEqual([
      "a",
      "c, d",
    ]);
    expect(
      valueOf("multitext", {
        text: "",
        items: ["a", "c"],
        chip: { at: 1, text: "c, d" },
      }),
    ).toEqual(["a", "c, d"]);
    expect(
      valueOf("multitext", {
        text: "",
        items: ["a", "c"],
        chip: { at: 1, text: "a" },
      }),
    ).toEqual(["a", "c"]);
    expect(
      valueOf("multitext", {
        text: "",
        items: ["a", "c"],
        chip: { at: 1, text: "" },
      }),
    ).toEqual(["a"]);
  });

  it("commits, reverts and removes an in-place chip edit", () => {
    const draft = {
      text: "",
      items: ["a", "c"],
      chip: { at: 1, text: "c, d" },
    };
    expect(finishChipEdit(draft, true)).toEqual({
      text: "",
      items: ["a", "c, d"],
    });
    expect(finishChipEdit(draft, false)).toEqual({
      text: "",
      items: ["a", "c"],
    });
    expect(
      finishChipEdit({ ...draft, chip: { at: 1, text: "" } }, true),
    ).toEqual({ text: "", items: ["a"] });
  });

  it.each([
    { edited: "b", added: "new", items: ["alpha", "b", "gamma", "new"] },
    { edited: "", added: "new", items: ["alpha", "gamma", "new"] },
    { edited: "b", added: "beta", items: ["alpha", "b", "gamma", "beta"] },
    { edited: "b", added: "b", items: ["alpha", "b", "gamma"] },
  ])(
    "keeps the open edit of beta to '$edited' when '$added' is added",
    ({ edited, added, items }) => {
      expect(
        withPending({
          text: added,
          items: ["alpha", "beta", "gamma"],
          chip: { at: 1, text: edited },
        }),
      ).toEqual({ text: "", items });
    },
  );

  it("keeps the edited chip selected by place when another chip is removed", () => {
    expect(
      removeDraftItem(
        {
          text: "",
          items: ["a", "b", "c"],
          chip: { at: 2, text: "c, d" },
        },
        0,
      ),
    ).toEqual({
      text: "",
      items: ["b", "c"],
      chip: { at: 1, text: "c, d" },
    });
  });

  it("writes only a committed value that differs from the value at the start of the edit", () => {
    expect(
      vaultWriteDecision({
        type: "text",
        start: { text: "before", items: [] },
        commit: false,
        draft: { text: "after", items: [] },
      }),
    ).toEqual({ changed: false });
    expect(
      vaultWriteDecision({
        type: "text",
        start: { text: "same", items: [] },
        commit: true,
        draft: { text: "same", items: [] },
      }),
    ).toEqual({ changed: false });
    expect(
      vaultWriteDecision({
        type: "number",
        start: { text: "", items: [] },
        commit: true,
        draft: { text: "not a number", items: [] },
      }),
    ).toEqual({ changed: false });
    expect(
      vaultWriteDecision({
        type: "text",
        start: { text: "", items: [] },
        commit: true,
        draft: { text: "", items: [] },
      }),
    ).toEqual({ changed: false });
    expect(
      vaultWriteDecision({
        type: "text",
        start: { text: "before", items: [] },
        commit: true,
        draft: { text: "after", items: [] },
      }),
    ).toEqual({ changed: true, value: "after" });
  });

  it("writes nothing when the edit of a list item ends with no change to its text", () => {
    for (const item of ["Roe\u00a0", ""]) {
      const start = { text: "", items: ["Doe", item] };
      expect(
        vaultWriteDecision({
          type: "multitext",
          start,
          commit: true,
          draft: { ...start, chip: { at: 1, text: item } },
        }),
      ).toEqual({ changed: false });
    }
  });
});

describe("suggestionsFor", () => {
  const values = [
    "unread",
    "to-read",
    "Reading 10",
    "skimmed",
    "read",
    "Reading 9",
  ];

  it("suggests every value before a key is typed, in Obsidian's order", () => {
    expect(suggestionsFor(values, "  ")).toEqual([
      "read",
      "Reading 9",
      "Reading 10",
      "skimmed",
      "to-read",
      "unread",
    ]);
  });

  it("suggests the values that hold the typed text, as a Bases cell ranks them, and not the text itself", () => {
    expect(suggestionsFor(values, "REA")).toEqual([
      "read",
      "Reading 9",
      "Reading 10",
      "unread",
      "to-read",
    ]);
    expect(suggestionsFor(values, "rd")).toEqual([]);
    expect(suggestionsFor(values, "ing 1")).toEqual(["Reading 10"]);
    expect(suggestionsFor(["a-b-a", "xxxa"], "a")).toEqual(["xxxa", "a-b-a"]);
    expect(suggestionsFor(values, "nothing")).toEqual([]);
  });

  it("suggests the tags that match the typed text fuzzily, as Obsidian's tag suggest does", () => {
    expect(
      suggestionsFor(["reading/done", "hci", "Reading"], "rd", { tags: true }),
    ).toEqual(["Reading", "reading/done"]);
  });

  it("marks the letters of the value that the typed text matched, where folding changes the length", () => {
    expect(matchFor("strasse", false)("Die Straße")?.matches).toEqual([
      [4, 10],
    ]);
    expect(matchFor("muller", false)("Müller and Muller")?.matches).toEqual([
      [0, 6],
      [11, 17],
    ]);
  });

  it("leaves out the values a list holds already", () => {
    expect(
      suggestionsFor(values, "", { taken: ["read", "unread", "skimmed"] }),
    ).toEqual(["Reading 9", "Reading 10", "to-read"]);
    expect(
      suggestionsFor(values, "read", { taken: ["read", "unread"] }),
    ).toEqual(["Reading 9", "Reading 10", "to-read"]);
  });
});

describe("valueSuggestions", () => {
  it("opens on every value only when the host can clear the initial highlight", () => {
    const values = ["read", "unread"];
    expect(
      valueSuggestions({
        values,
        query: "",
        canClearHighlight: false,
      }),
    ).toEqual([]);
    expect(
      valueSuggestions({
        values,
        query: "",
        canClearHighlight: true,
      }),
    ).toEqual(["read", "unread"]);
    expect(
      valueSuggestions({
        values,
        query: "un",
        canClearHighlight: false,
      }),
    ).toEqual(["unread"]);
  });
});
