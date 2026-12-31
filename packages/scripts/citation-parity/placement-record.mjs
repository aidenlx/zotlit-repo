#!/usr/bin/env node
// Records `packages/citations/src/__fixtures__/placement`: what the Obsidian of a running walk (`mise run walk start`) renders for each note of
// `placement-cases.mjs`, and beside it the text of the same element with a label in place of each citation that official Pandoc reads.
// The labelled text is the expected result, so no rule of ZotLit decides where a citation stands.
import { writeFileSync } from "node:fs";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { load } from "./load.mjs";
import { placementCases, withLabels } from "./placement-cases.mjs";
import { packed, pairedCases } from "./placement-elements.mjs";
import { confirmed } from "./placement-expected.mjs";
import {
  installRecorder,
  recordNotes,
  removeRecorder,
} from "./placement-walk.mjs";

const { PLACEMENT_PATH, readPlacementCorpus } = load(
  "#__fixtures__/placement/corpus.ts",
);
const { new: onlyNew } = yargs(hideBin(process.argv))
  .option("new", {
    type: "boolean",
    default: false,
    describe: "Keep the recording of each note that the corpus file holds",
  })
  .strict()
  .parseSync();
const cases = placementCases();
const cited = await confirmed(cases);
const obsidian = await installRecorder();
if (!PLACEMENT_PATH.includes(obsidian))
  throw new Error(`Obsidian ${obsidian} needs its own corpus file`);
const noteOf = ({ kind, container, note }, i) => ({
  kind,
  container,
  note,
  citations: cited[i].map((id) => ({ id, ...cases[i].written[id] })),
});
const known = new Map(
  onlyNew
    ? readPlacementCorpus().cases.map(({ elements, ...note }) => [
        JSON.stringify(note),
        elements,
      ])
    : [],
);
const elements = new Map(
  cases.flatMap((entry, i) => {
    const kept = known.get(JSON.stringify(noteOf(entry, i)));
    return kept ? [[i, kept]] : [];
  }),
);
const kept = elements.size;
const found = {};
for (let turn = 0; turn < 4 && elements.size < cases.length; turn++) {
  const notes = cases.flatMap((entry, i) => {
    if (elements.has(i)) return [];
    const shape = {
      widgets: /^(?:table|callout)/.test(entry.container),
      editorOnly: entry.container.startsWith("editor-"),
    };
    return [
      [`note-${i}`, { note: entry.note, ...shape }],
      [`label-${i}`, { note: withLabels(entry, cited[i]), ...shape }],
    ];
  });
  Object.assign(found, await recordNotes(notes));
  for (const [i, recorded] of pairedCases(cases, found))
    elements.set(i, recorded);
}
await removeRecorder();
if (elements.size < cases.length)
  throw new Error(`${cases.length - elements.size} notes do not pair`);

writeFileSync(
  PLACEMENT_PATH,
  packed({
    obsidian,
    cases: cases.map((entry, i) => ({
      ...noteOf(entry, i),
      elements: elements.get(i),
    })),
  }),
);
console.log(`${cases.length - kept} notes recorded, ${kept} notes kept`);
