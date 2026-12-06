import { describe, expect, it } from "vitest";

import type { Segment } from "@zotlit/plugin-kernel/match-snippet.ts";
import type { FieldMatch } from "@zotlit/zotero-reads/contract/rpc.ts";

import { rowMatches } from "./row-matches.ts";

const SMALL =
  "Co-citation in the Scientific Literature: A New Measure of the Relationship between Two Documents";
const JOURNAL = "Journal of the American Society for Information Science";

const shown = (segments: readonly Segment[]): string =>
  segments.map(({ text, marked }) => (marked ? `[${text}]` : text)).join("");

const at = (text: string, part: string): [number, number] => {
  const start = text.indexOf(part);
  return [start, start + part.length];
};

const venue = (text: string, part: string): FieldMatch => ({
  field: "venue",
  text,
  ranges: [at(text, part)],
});

describe("rowMatches", () => {
  const row = {
    title: SMALL,
    authorYear: "Small (1973)",
    publication: JOURNAL,
    citationKey: null,
  };

  it("marks a match found only in the publication on the second line", () => {
    const found = rowMatches(
      row,
      { matches: [], fieldMatches: [venue(JOURNAL, "Information")] },
      60,
    );
    expect(shown(found.publication)).toBe(
      "Journal of the American Society for [Information] Science",
    );
    expect(found.unshown).toBeNull();
    expect(found.title.some(({ marked }) => marked)).toBe(false);
  });

  it("marks a match found only in a creator's last name in the author and year", () => {
    const found = rowMatches(
      row,
      {
        matches: [],
        fieldMatches: [
          { field: "creators", text: "Henry Small", ranges: [[6, 11]] },
          { field: "year", text: "1973", ranges: [[0, 4]] },
        ],
      },
      60,
    );
    expect(shown(found.authorYear)).toBe("[Small] ([1973])");
    expect(found.unshown).toBeNull();
  });

  it("shows a third line for a match in a part the row does not show", () => {
    const found = rowMatches(
      row,
      {
        matches: [],
        fieldMatches: [
          { field: "creators", text: "Henry Small", ranges: [[0, 5]] },
        ],
      },
      60,
    );
    expect(shown(found.authorYear)).toBe("Small (1973)");
    expect(found.unshown?.field).toBe("creators");
    expect(shown(found.unshown!.snippet)).toBe("[Henry] Small");
  });

  it("shows a citation key match on the third line when the citation key chip is hidden, and in the chip when it is shown", () => {
    const key: FieldMatch = {
      field: "citationKey",
      text: "smallCoCitationScientific1973",
      ranges: [[0, 5]],
    };
    const hidden = rowMatches(row, { matches: [], fieldMatches: [key] }, 60);
    expect(hidden.unshown?.field).toBe("citationKey");
    const chip = rowMatches(
      { ...row, citationKey: key.text },
      { matches: [], fieldMatches: [key] },
      60,
    );
    expect(shown(chip.citationKey)).toBe("[small]CoCitationScientific1973");
    expect(chip.unshown).toBeNull();
  });

  it("shows no third line when the row already marks a part of the match", () => {
    const found = rowMatches(
      row,
      {
        matches: [],
        fieldMatches: [
          { field: "creators", text: "Henry Small", ranges: [[6, 11]] },
          {
            field: "citationKey",
            text: "smallCoCitationScientific1973",
            ranges: [[0, 5]],
          },
        ],
      },
      60,
    );
    expect(shown(found.authorYear)).toBe("[Small] (1973)");
    expect(found.unshown).toBeNull();
  });

  it("keeps the title match and marks the publication match when both match", () => {
    const found = rowMatches(
      row,
      {
        matches: [at(SMALL, "Scientific")],
        fieldMatches: [venue(JOURNAL, "Science")],
      },
      60,
    );
    expect(shown(found.title)).toBe(
      "Co-citation in the [Scientific] Literature: A New Measure of…",
    );
    expect(shown(found.publication)).toBe(
      "Journal of the American Society for Information [Science]",
    );
    expect(found.unshown).toBeNull();
  });

  it("cuts a long publication around its match and keeps an author and year that fit", () => {
    const venueText =
      "Proceedings of the Annual Meeting of the Association for Information Science and Technology";
    const found = rowMatches(
      {
        ...row,
        authorYear: "Lindqvist, Okafor, Haddad and Moreau (1973)",
        publication: venueText,
      },
      {
        matches: [],
        fieldMatches: [
          venue(venueText, "Technology"),
          { field: "year", text: "1973", ranges: [[0, 4]] },
        ],
      },
      60,
    );
    expect(shown(found.publication)).toBe(
      "Proceedings of the … for Information Science and [Technology]",
    );
    expect(shown(found.authorYear)).toBe(
      "Lindqvist, Okafor, Haddad and Moreau ([1973])",
    );
  });

  it("keeps the author and year, the publication and the citation key whole when they have no match", () => {
    const whole = {
      title: SMALL,
      authorYear:
        "International Federation of Library Associations and Institutions (2020)",
      publication:
        "Proceedings of the Annual Meeting of the Association for Information Science and Technology",
      citationKey: "internationalFederationLibraryAssociations2020",
    };
    const found = rowMatches(
      whole,
      { matches: [at(SMALL, "Scientific")], fieldMatches: [] },
      30,
    );
    expect(shown(found.authorYear)).toBe(whole.authorYear);
    expect(shown(found.publication)).toBe(whole.publication);
    expect(shown(found.citationKey)).toBe(whole.citationKey);
  });

  it("marks a typed citation key prefix only in the citation key chip", () => {
    const found = rowMatches(
      { ...row, citationKey: "theRelationship1973" },
      {
        matches: [],
        fieldMatches: [
          {
            field: "citationKey",
            text: "theRelationship1973",
            ranges: [[0, 3]],
          },
        ],
      },
      60,
    );
    expect(shown(found.citationKey)).toBe("[the]Relationship1973");
    expect(found.title.some(({ marked }) => marked)).toBe(false);
    expect(found.unshown).toBeNull();
  });
});
