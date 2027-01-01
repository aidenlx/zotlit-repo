import { resolve } from "node:path";
import { expect, it } from "vitest";

import { runInElectron } from "@zotlit/electron-renderer";
import { obsidianSetup, obsidianStandIn } from "@zotlit/pdf-reader/test/vite";

import type { TextDraftReport } from "./__fixtures__/text-draft.browser.ts";
import { freeTextLines } from "./free-text-layout.ts";
import type { PdfRect } from "./geometry-edit.ts";
import { textDraftBox } from "./text-draft.ts";

import { viewport } from "#__fixtures__/pdf-annotation-editor.ts";

const measure = (text: string, fontSize: number) =>
  (text.length * fontSize) / 2;

it("wraps the draft at the same box width as the saved text", () => {
  const box: PdfRect = [100, 698, 119.5, 710];
  const { width } = textDraftBox(
    { viewport: viewport() },
    { box, fontSize: 10 },
  );
  const lines = (at: number) =>
    freeTextLines("aa b", at, { fontSize: 10, measure });

  expect(width).toBe(19.5);
  expect(lines(width)).toEqual(lines(box[2] - box[0]));
});

it("scales the draft to its PDF box and font size at double-size user units", () => {
  const page = viewport({ box: [24, 36, 588, 756], scale: 3, userUnit: 2 });
  const { width, height, fontSize, scale } = textDraftBox(
    { viewport: page },
    { box: [100, 660, 200, 700], fontSize: 10 },
  );

  expect([width, height, fontSize].map((value) => value * scale)).toEqual([
    600, 240, 60,
  ]);
});

it("gives the draft its box and the Escape key while it holds the focus, and gives the Scope back", async () => {
  const entry = resolve(
    import.meta.dirname,
    "__fixtures__/text-draft.browser.ts",
  );
  const report = await runInElectron({
    entry,
    name: "textDraftTrial",
    marker: "TEXT_DRAFT_RESULT",
    plugins: [obsidianSetup(entry)],
    alias: obsidianStandIn,
    focused: true,
  });

  expect(report).toEqual({
    box: { width: 100, height: 40, "font-size": 10, scale: 6 },
    scopes: { before: 0, focused: 1, left: 0, removed: 0 },
    escape: {
      composing: { finished: 0, taken: false },
      plain: { finished: 1, taken: true },
    },
  } satisfies TextDraftReport);
}, 60_000);
