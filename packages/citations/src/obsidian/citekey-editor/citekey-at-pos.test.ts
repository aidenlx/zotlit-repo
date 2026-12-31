import { EditorState } from "@codemirror/state";
import { describe, expect, it } from "vitest";

import { citationRanges } from "./decorate.ts";
import { citationGroups, citekeyAtPos } from "./extension.ts";

import { scanNote } from "#worker/citation-index/scan-note.ts";

const lineText = "See @doe2024 here.";
const LINE = EditorState.create({
  doc: lineText,
  extensions: citationGroups.init(() =>
    citationRanges(lineText, scanNote(lineText).citations),
  ),
});

describe("citekeyAtPos", () => {
  it("answers with the key the position sits inside", () => {
    expect(citekeyAtPos(LINE, 8)).toBe("doe2024");
  });

  it("counts either boundary as inside, as Obsidian's token lookup does", () => {
    expect(citekeyAtPos(LINE, 4)).toBe("doe2024");
    expect(citekeyAtPos(LINE, 12)).toBe("doe2024");
  });

  it("answers with nothing past either boundary", () => {
    expect(citekeyAtPos(LINE, 3)).toBeNull();
    expect(citekeyAtPos(LINE, 13)).toBeNull();
  });
});
