import type { HistoryEntry, LeafHistory } from "obsidian";
import { expect, it } from "vitest";

import {
  historyToSave,
  restoreHistory,
  withoutFile,
  withPlace,
} from "./history.ts";

const entry = (type: string, file: string): HistoryEntry => ({
  title: file,
  icon: "file",
  state: { type, state: { file } },
  eState: {},
});
const note = entry("markdown", "notes.md");
const pdf = entry("reader", "paper.pdf");
const empty: LeafHistory = { backHistory: [], forwardHistory: [] };
const types = new Set(["reader", "reader-source"]);

it("makes successive lines in one PDF distinct to Obsidian without changing the view state", () => {
  const at = (top: number) =>
    withPlace(
      {
        ...pdf,
        eState: { place: { pageIndex: 1, left: 5, top, zoom: 2 } },
      },
      "Page 2",
    );
  expect(at(30).state).not.toEqual(at(60).state);
  expect(at(30).state.state?.place).toEqual(at(30).eState.place);
  expect(pdf.state.state).toEqual({ file: "paper.pdf" });
});

it("saves only tabs with a reader step, including a source ahead of a note", () => {
  const notes = { ...empty, backHistory: [note] };
  expect(historyToSave(notes, types)).toBeNull();
  const saved = { ...notes, forwardHistory: [entry("reader-source", "")] };
  expect(historyToSave(saved, types)).toEqual(saved);
  expect(restoreHistory(empty, saved)).toEqual(saved);
  expect(restoreHistory(notes, saved)).toBeNull();
  expect(restoreHistory({ ...empty, forwardHistory: [pdf] }, saved)).toBeNull();
});

it("removes a deleted PDF on both sides of the current place and keeps the preceding note", () => {
  expect(
    withoutFile(
      { backHistory: [note, pdf, pdf], forwardHistory: [pdf, note] },
      "paper.pdf",
    ),
  ).toEqual({
    backHistory: [note],
    forwardHistory: [note],
  });
});
