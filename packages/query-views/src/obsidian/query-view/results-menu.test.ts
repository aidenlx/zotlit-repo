import { expect, it } from "@effect/vitest";
import { Effect } from "effect";

import { savedFiles } from "@zotlit/host-files/__fixtures__/host-files.ts";

import { saveResults } from "./results-menu.tsx";

const TABLE = {
  header: ["Title", "Creators", "Year"],
  body: [
    ["Deep learning, a review", "LeCun; Bengio; Hinton", "2015"],
    ['Über "Ordnung"', "Müller", "1998"],
  ],
};

const BOM = [0xef, 0xbb, 0xbf];
const CSV_TEXT =
  "Title,Creators,Year\r\n" +
  '"Deep learning, a review",LeCun; Bengio; Hinton,2015\r\n' +
  '"Über ""Ordnung""",Müller,1998\r\n';

it.effect("saves the table as a CSV file with the name of the query", () =>
  Effect.gen(function* () {
    const saved = savedFiles();
    yield* saveResults("Reading list", TABLE).pipe(Effect.provide(saved.layer));
    expect(saved.files).toEqual([
      {
        name: "Reading list.csv",
        type: "text/csv",
        bytes: new Uint8Array([...BOM, ...new TextEncoder().encode(CSV_TEXT)]),
      },
    ]);
  }),
);
