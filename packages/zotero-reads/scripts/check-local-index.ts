import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

import { readDatabaseLayout } from "@zotlit/db";
import { connectClient } from "@zotlit/db/client/node";
import {
  followLocalSearchIndex,
  localSearchPragmas,
  readLocalSearchRecords,
  searchSizes,
  writeLocalSearchStep,
} from "@zotlit/db/search";
import type { LocalSearchFollow } from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { loadSearchTokenizer } from "#desktop/search-tokenizer.ts";
import { SEARCH_BUDGET_MIB } from "#worker/replica-driver.ts";

const SIZES = searchSizes(SEARCH_BUDGET_MIB);
const PRAGMAS = localSearchPragmas(SIZES.cacheKiB);
const PROVES =
  "The update from the first copy to the second copy found the same records as a fresh build of the second copy. This holds for this pair of copies only. Both indexes come from the same record builder, so the check does not test the records themselves.";
const SHOWN_KEYS = 20;
const copies = await yargs(hideBin(process.argv))
  .command(
    "$0 <before> <after>",
    "check-local-index: update the local search index from one copy of zotero.sqlite to a later copy, and compare it with a fresh build of the later copy",
  )
  .positional("before", {
    describe: "a copy of zotero.sqlite before the edits",
    type: "string",
    demandOption: true,
  })
  .positional("after", {
    describe: "a copy of zotero.sqlite after the edits",
    type: "string",
    demandOption: true,
  })
  .epilogue(
    [
      "Run it as pnpm --filter @zotlit/zotero-reads check:local-index <before> <after>. It needs the Search Tokenizer library of this platform in packages/search-tokenizer/libraries/.",
      `The result line names the path (an update, or a comparison of every record), the changed items, the time of the update, the indexed items and the change method of the copies. A failure names the keys of the first ${SHOWN_KEYS} records that differ.`,
      PROVES,
    ].join("\n"),
  )
  .strict()
  .parse();
const before = resolve(copies.before);
const after = resolve(copies.after);
const library = hostLibrary();
if (library === null) {
  process.stderr.write(
    `The Search Tokenizer library for ${process.platform}-${process.arch} is missing. Get the Tokenizer Build of this tree with: node packages/search-tokenizer/scripts/tokenizer-build.ts\n`,
  );
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), "zotlit-local-index-"));
process.once("SIGINT", () => {
  rmSync(work, { recursive: true, force: true });
  process.exit(130);
});

function copyOf(source: string, name: string): string {
  const target = join(work, name);
  execFileSync("cp", [source, target]);
  if (existsSync(`${source}-wal`))
    execFileSync("cp", [`${source}-wal`, `${target}-wal`]);
  return target;
}

const turn = () => new Promise((resolve) => setImmediate(resolve));

async function follow(
  index: DatabaseSync,
  clone: string,
): Promise<LocalSearchFollow> {
  using copy = new DatabaseSync(clone, { readOnly: true });
  index.prepare("attach database ? as zotero").run(`file:${clone}?mode=ro`);
  index.exec(PRAGMAS.clone("zotero"));
  const db = connectClient(index, { jit: true });
  const next = followLocalSearchIndex(db, {
    tokenizerVersion: 1,
    directory: work,
    file: "zotero.sqlite",
    layout: readDatabaseLayout(connectClient(copy)),
  });
  while (writeLocalSearchStep(db, next, SIZES.batchRows) > 0) await turn();
  index.exec("detach database zotero");
  return next;
}

function openIndex(name: string): DatabaseSync {
  const index = new DatabaseSync(join(work, name), { allowExtension: true });
  loadSearchTokenizer(index, library!);
  index.exec(PRAGMAS.index);
  return index;
}

const records = (index: DatabaseSync) => {
  index.exec("insert into itemIndex (itemIndex) values ('integrity-check')");
  return readLocalSearchRecords(connectClient(index));
};

try {
  const first = copyOf(before, "before.sqlite");
  const second = copyOf(after, "after.sqlite");
  using layout = new DatabaseSync(second, { readOnly: true });
  const counter = readDatabaseLayout(connectClient(layout)).has(
    "libraries",
    "clientVersion",
  );
  using updated = openIndex("updated.sqlite");
  await follow(updated, first);
  const started = performance.now();
  const step = await follow(updated, second);
  const milliseconds = Math.round(performance.now() - started);
  using fresh = openIndex("fresh.sqlite");
  await follow(fresh, second);
  const mine = records(updated);
  const expected = records(fresh);
  const byID = new Map(expected.map((record) => [record.itemID, record]));
  const differing = [
    ...mine.filter(
      (record) => !isDeepStrictEqual(byID.get(record.itemID), record),
    ),
    ...expected.filter(
      (record) => !mine.some((own) => own.itemID === record.itemID),
    ),
  ].map((record) => record.key);
  const summary = `${step._tag === "update" ? "update" : "comparison of every record"}, ${step._tag === "update" ? step.changes : step.pending} changed items, ${milliseconds} ms, ${mine.length} indexed items, ${counter ? "Zotero 10 change counter" : "Zotero 9 modification date"}`;
  if (differing.length === 0)
    process.stdout.write(`Equal to a fresh build: ${summary}\n`);
  else {
    process.stderr.write(
      `Not equal to a fresh build: ${differing.length} records differ (${summary}); the first keys: ${differing.slice(0, SHOWN_KEYS).join(", ")}\n`,
    );
    process.exitCode = 1;
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
