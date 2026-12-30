import type { ProfilePreview } from "#obsidian/note-feature/types.ts";
import { expect, it } from "vitest";

import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";

import { profilePickerChoices } from "./profile-picker.ts";

const books = "Bk3Qn7XvT2Lp" as ProfileId;
const papers = "Rz9Wm4YfH6Kd" as ProfileId;
const previews: ProfilePreview[] = [
  {
    selector: "default",
    label: undefined,
    folder: "Literature",
    citationStyle: null,
    document: undefined,
    path: "Literature/Paper.md",
  },
  {
    selector: papers,
    label: "Papers",
    folder: "Papers",
    citationStyle: null,
    document: "papers.md",
    path: "Papers/Paper.md",
  },
  {
    selector: books,
    label: "Books",
    folder: "Reading",
    citationStyle: "apa",
    document: "books.md",
    path: "Reading/2024/Paper.md",
  },
];

it("puts the overlap candidates first and preselects them", () => {
  const problem = "Two matching profiles";
  const rows = profilePickerChoices({
    previews,
    candidates: [books, papers],
    matchContext: "item",
    problem,
  });
  expect(rows.map((row) => row.id)).toEqual([papers, books, "default"]);
  for (const row of rows.slice(0, 2)) {
    expect(row).toMatchObject({
      candidate: "item",
      preselected: true,
      problem,
    });
  }
  expect(rows[2]).toMatchObject({
    candidate: undefined,
    preselected: false,
    problem: undefined,
  });
});
