#!/usr/bin/env node
// Records `packages/citations/src/__fixtures__/placement`: what the Obsidian of a running walk (`mise run walk start`) renders for each note of
// `placement-cases.mjs`, and beside it the text of the same element with a label in place of each citation that official Pandoc reads.
// The labelled text is the expected result, so no rule of ZotLit decides where a citation stands.
import { writeFileSync } from "node:fs";

import { load } from "./load.mjs";
import { placementCases, withLabels } from "./placement-cases.mjs";
import { corpusOf, packed } from "./placement-elements.mjs";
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
const found = await recordNotes(
  cases.flatMap((entry, i) => {
    const widgets = /^(?:table|callout)/.test(entry.container);
    return [
      [`note-${i}`, { note: entry.note, widgets }],
      [`label-${i}`, { note: withLabels(entry, cited[i]), widgets }],
    ];
  }),
);
await removeRecorder();

writeFileSync(
  PLACEMENT_PATH,
  packed(corpusOf({ cases, cited, found, obsidian })),
);
console.log(`${cases.length} notes recorded`);
