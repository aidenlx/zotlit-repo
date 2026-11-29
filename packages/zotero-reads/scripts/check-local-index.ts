import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";

import { readDatabaseLayout } from "@zotlit/db";
import { connectClient } from "@zotlit/db/client/node";
import {
  followLocalSearchIndex,
  localSearchPragmas,
  prepareLocalSearchRecords,
  readLocalSearchRecords,
  searchSizes,
  storeLocalSearchMark,
  writeLocalSearchBatch,
} from "@zotlit/db/search";
import type { LocalSearchFollow } from "@zotlit/db/search";
import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";

import { loadSearchTokenizer } from "#desktop/search-tokenizer.ts";
import { SEARCH_BUDGET_MIB } from "#worker/replica-driver.ts";

const SIZES = searchSizes(SEARCH_BUDGET_MIB);
const PRAGMAS = localSearchPragmas(SIZES.cacheKiB);
const [before, after] = process.argv.slice(2).map((path) => resolve(path));
const library = hostLibrary();
if (before === undefined || after === undefined) {
  process.stderr.write(
    "Usage: pnpm --filter @zotlit/zotero-reads check:local-index <copy of zotero.sqlite before the edits> <copy after the edits>\n",
  );
  process.exit(2);
}
if (library === null) {
  process.stderr.write(
    `The Search Tokenizer library for ${process.platform}-${process.arch} is missing. Build it with: pnpm --filter @zotlit/search-tokenizer build:native\n`,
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
  index.prepare("attach database ? as zotero").run(`file:${clone}?mode=ro`);
  index.exec(PRAGMAS.clone("zotero"));
  const db = connectClient(index, { jit: true });
  prepareLocalSearchRecords(db);
  const next = followLocalSearchIndex(db, {
    tokenizerVersion: 1,
    directory: work,
  });
  for (;;) {
    index.exec("begin immediate");
    const written = writeLocalSearchBatch(db, next, SIZES.batchRows);
    index.exec("commit");
    if (written === 0) break;
    await turn();
  }
  if (next._tag === "update") storeLocalSearchMark(db, next.mark);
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
  index.exec(
    "insert into replicaSearch (replicaSearch) values ('integrity-check')",
  );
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
  process.stdout.write(
    `${JSON.stringify(
      {
        method: counter
          ? "Zotero 10 change counter"
          : "Zotero 9 modification date",
        path: step._tag === "update" ? "update" : "comparison of every record",
        changedItems: step._tag === "update" ? step.changes : step.pending,
        milliseconds,
        indexedItems: mine.length,
        equalToFreshBuild: differing.length === 0,
        differing: differing.slice(0, 20),
        proves:
          "The update from the first copy to the second copy found the same records as a fresh build of the second copy. This holds for this pair of copies only. Both indexes come from the same record builder, so the check does not test the records themselves.",
      },
      null,
      2,
    )}\n`,
  );
  process.exitCode = differing.length === 0 ? 0 : 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
