#!/usr/bin/env node
// Records `packages/citations/src/__fixtures__/placement`: what the Obsidian of a running walk (`mise run walk start`) renders for each note of
// `placement-cases.mjs`, and beside it the text of the same element with a label in place of each citation that official Pandoc reads.
// The labelled text is the expected result, so no rule of ZotLit decides where a citation stands.
import { writeFileSync } from "node:fs";

import { load } from "./load.mjs";
import { placementCases, withLabels } from "./placement-cases.mjs";
import { packed, pairedCases } from "./placement-elements.mjs";
import { confirmed } from "./placement-expected.mjs";
import {
  installRecorder,
  recordNotes,
  removeRecorder,
} from "./placement-walk.mjs";

const { PLACEMENT_PATH } = load("#__fixtures__/placement/corpus.ts");
const cases = placementCases();
const cited = await confirmed(cases);
const obsidian = await installRecorder();
if (!PLACEMENT_PATH.includes(obsidian))
  throw new Error(`Obsidian ${obsidian} needs its own corpus file`);
const found = {};
let elements = new Map();
for (let turn = 0; turn < 4 && elements.size < cases.length; turn++) {
  const notes = cases.flatMap((entry, i) => {
    if (elements.has(i)) return [];
    const widgets = /^(?:table|callout)/.test(entry.container);
    return [
      [`note-${i}`, { note: entry.note, widgets }],
      [`label-${i}`, { note: withLabels(entry, cited[i]), widgets }],
    ];
  });
  Object.assign(found, await recordNotes(notes));
  elements = pairedCases(cases, found);
}
await removeRecorder();
if (elements.size < cases.length)
  throw new Error(`${cases.length - elements.size} notes do not pair`);

writeFileSync(
  PLACEMENT_PATH,
  packed({
    obsidian,
    cases: cases.map(({ kind, container, note, written }, i) => ({
      kind,
      container,
      note,
      citations: cited[i].map((id) => ({ id, ...written[id] })),
      elements: elements.get(i),
    })),
  }),
);
console.log(`${cases.length} notes recorded`);
