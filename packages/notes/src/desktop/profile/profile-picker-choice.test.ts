import type { ProfilePreview } from "#desktop/note-feature/index.ts";
import { expect, it } from "vitest";

import type { ProfileId } from "@zotlit/obsidian-kit/profile-stamp.ts";
import * as m from "@zotlit/plugin-messages/messages.ts";

import { profileChoiceBadges, profilePickerChoices } from "./profile-picker.ts";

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

it("shows the effective folder, style, template and destination of each Profile and badges for the selected source", () => {
  const [selected, fallback] = profilePickerChoices({
    previews,
    styles: [{ id: "apa", title: "American Psychological Association" }],
    preselected: books,
    source: "headless",
  });
  expect(selected).toMatchObject({
    id: books,
    preselected: true,
    path: "Reading/2024/Paper.md",
    detail: m.settings_profile_display({
      folder: "Reading",
      style: "American Psychological Association",
      document: "books.md",
    }),
  });
  expect(profileChoiceBadges(selected!)).toEqual([
    m.modal_profile_preselected(),
    m.modal_profile_source_link(),
  ]);
  expect(profileChoiceBadges({ ...selected!, current: true })).toEqual([
    m.modal_profile_current(),
    m.modal_profile_source_link(),
  ]);
  expect(fallback).toMatchObject({
    id: "default",
    preselected: false,
    path: "Literature/Paper.md",
    detail: m.settings_profile_display({
      folder: "Literature",
      style: m.settings_citation_references_style_default(),
      document: m.settings_profile_document_builtin(),
    }),
  });
});

it("shows the matching rule or the problem that stopped automatic selection on the preselected Profile", () => {
  const reason = "Item type is Book in My Library";
  const [matched] = profilePickerChoices({
    previews,
    preselected: books,
    source: "match",
    reason,
  });
  expect(profileChoiceBadges(matched!)).toEqual([
    m.modal_profile_preselected(),
    reason,
  ]);
  const problem = "Rule broke. Choose a profile for this note.";
  const rows = profilePickerChoices({ previews, source: "bound", problem });
  expect(rows[0]).toMatchObject({ id: "default", preselected: true, problem });
  expect(rows.slice(1).map((row) => row.problem)).toEqual([
    undefined,
    undefined,
  ]);
});

it.each(["item", "batch"] as const)(
  "shows the %s match badge on each overlap candidate before other Profiles",
  (matchContext) => {
    const problem = m.modal_profile_problem_overlap({
      profiles: "Books, Papers",
    });
    const rows = profilePickerChoices({
      previews,
      candidates: [books, papers],
      matchContext,
      problem,
    });
    expect(rows.map((row) => row.id)).toEqual([papers, books, "default"]);
    for (const row of rows.slice(0, 2)) {
      expect(row).toMatchObject({
        candidate: matchContext,
        preselected: true,
        problem,
      });
      expect(profileChoiceBadges(row)).toEqual([
        matchContext === "batch"
          ? m.modal_profile_match_batch_candidate()
          : m.modal_profile_match_candidate(),
      ]);
    }
    expect(rows[2]).toMatchObject({
      candidate: undefined,
      preselected: false,
      problem: undefined,
    });
    expect(profileChoiceBadges(rows[2]!)).toEqual([]);
  },
);
