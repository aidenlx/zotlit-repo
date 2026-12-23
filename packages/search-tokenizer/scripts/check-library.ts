#!/usr/bin/env node
import { extname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { checkTokenizer, report } from "./smoke.ts";

const values = await yargs(hideBin(process.argv))
  .command(
    "$0 <library>",
    "check-library: load a built Search Tokenizer library into node:sqlite and compare its results with fixtures/smoke.json",
  )
  .positional("library", {
    describe: "the path of the built library",
    type: "string",
    demandOption: true,
  })
  .option("arch", {
    describe:
      "the architecture of the library; the check refuses a Node of another one",
    choices: ["x64", "arm64"] as const,
  })
  .option("update", {
    describe: "write the results of this library into fixtures/smoke.json",
    type: "boolean",
    default: false,
  })
  .epilogue(
    [
      "SQLite loads the library path without its suffix, so it reports the error of the real file.",
      "The check compares the tokens, index entries, highlights, matches and distances of the smoke strings and the creator names, years and folded citation keys of the record strings, checks that a part of a smoke string gets a mark when an index of the words and their ends finds it and only then, checks a title with bytes that are not UTF-8, and finds each 1 to 4 character part of each CJK title of fixtures/cjk-titles.json with a phrase query.",
      "After an intended rule change, --update writes the new expected results: format them with pnpm format:fix and review the diff.",
    ].join("\n"),
  )
  .strict()
  .parse();
const { library } = values;

if (values.arch !== undefined && values.arch !== process.arch) {
  console.error(
    `Node runs as ${process.arch}, but the library is for ${values.arch}: run the check with the Node build for ${values.arch}`,
  );
  process.exit(1);
}

const path = resolve(library);
using db = new DatabaseSync(":memory:", { allowExtension: true });
const load: (path: string, entryPoint: string) => void =
  db.loadExtension.bind(db);
load(path.slice(0, path.length - extname(path).length), "sqlite3_zotlit_init");
db.enableLoadExtension(false);
const failures = checkTokenizer(
  {
    exec: (sql) => db.exec(sql),
    rows: (sql, params) => db.prepare(sql).all(...params),
  },
  values.update,
);
report(library, failures);
