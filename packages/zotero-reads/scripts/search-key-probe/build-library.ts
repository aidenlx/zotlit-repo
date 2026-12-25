import { Context, Effect, Layer } from "effect";
import {
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";

import { hostLibrary } from "@zotlit/search-tokenizer/libraries.ts";
import { FakeZoteroApi } from "@zotlit/web-library/fake-zotero-api";
import {
  newApiKey,
  READ_ALL_ACCESS,
} from "@zotlit/web-library/fake-zotero-api/scenario";
import { generateAccount } from "@zotlit/web-library/fake-zotero-api/workload-library";
import { PROFILES } from "@zotlit/web-library/fake-zotero-api/workloads";

// Makes one replica of the online library from the corpus of fetch-openalex.mjs, through the real sync and the real
// index build in Node. Each paper has the children of the memory test (synthetic-library.ts): one PDF, 5 highlights of
// 8 to 40 words (3 of them with a comment of 3 to 20 words) and, for each second paper, a note of 50 to 500 words.
// The words of a highlight, a comment and a note are a run of words from the abstract of a random paper.
// With "large" or "large2x" as the corpus, it makes the generated library of the phone checks (50,000 items) or one of
// two times its size, with its two groups.
// Usage: node --import @zotlit/config/sql-register scripts/search-key-probe/build-library.ts <corpus.jsonl> <papers> <out dir>
import { args, print } from "./script.ts";

import { searchIndexCurrent } from "#__fixtures__/search-index.ts";
import {
  FAKE_API_URL,
  fakeApiFetch,
  nodeWebApiSource,
} from "#__fixtures__/web-api.ts";
import { REPLICA_FILES } from "#contract/web-worker.ts";
import { loadSearchTokenizer } from "#desktop/search-tokenizer.ts";
import { Connection } from "#worker/connection.ts";
import { ItemSearch, layerFullTextItemSearch } from "#worker/item-search.ts";

const [CORPUS, COUNT, OUT] = args("<corpus> <papers> <out>");
const papersWanted = Number(COUNT);
const generated = CORPUS!.startsWith("large");
const out = resolve(OUT!);
const ALPHABET = "23456789ABCDEFGHIJKLMNPQRSTUVWXYZ";

function random(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const next = random(20261225);
const between = (low: number, high: number) =>
  low + Math.floor(next() * (high - low + 1));
const keyOf = (index: number) =>
  Array.from(
    { length: 8 },
    (_, place) =>
      ALPHABET[
        Math.floor(index / ALPHABET.length ** (7 - place)) % ALPHABET.length
      ]!,
  ).join("");
const taken = new Set<string>();
const freeKey = () => {
  for (;;) {
    const key = keyOf(Math.floor(next() * ALPHABET.length ** 8));
    if (taken.has(key)) continue;
    taken.add(key);
    return key;
  }
};
const ascii = (text: string) =>
  text
    .normalize("NFD")
    .replaceAll(/[^A-Za-z0-9]/gu, "")
    .toLowerCase();

interface Source {
  title: string;
  abstract: string;
  year: number | null;
  language: string;
  venue: string;
  authors: string[];
}
const papers = generated
  ? []
  : readFileSync(CORPUS!, "utf8")
      .split("\n")
      .slice(0, papersWanted)
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Source);
if (!generated && papers.length !== papersWanted)
  throw new Error(`the corpus has ${papers.length} papers`);
const run = (words: number) => {
  const parts: string[] = [];
  for (let left = words; left > 0;) {
    const all = papers[Math.floor(next() * papers.length)]!.abstract.split(" ");
    const take = Math.min(left, all.length);
    const start = Math.floor(next() * (all.length - take + 1));
    parts.push(all.slice(start, start + take).join(" "));
    left -= take;
  }
  return parts;
};
const escapeHtml = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;");

const account = { userID: 42, username: "reader" };
const api = new FakeZoteroApi({ ...account, baseUrl: FAKE_API_URL });
if (generated)
  generateAccount(api, PROFILES.large.account(CORPUS === "large2x" ? 2 : 1), 1);
for (const [index, paper] of papers.entries()) {
  const key = freeKey();
  const date = Temporal.Instant.fromEpochMilliseconds(
    1_104_537_600_000 + Math.floor(next() * 20 * 365 * 86_400) * 1000,
  ).toString();
  const dates = { dateAdded: date, dateModified: date };
  const creators = paper.authors.map((name) => {
    const parts = name.trim().split(/\s+/u);
    return {
      creatorType: "author",
      firstName: parts.slice(0, -1).join(" "),
      lastName: parts.at(-1)!,
    };
  });
  api.user.putItem({
    key,
    itemType: "journalArticle",
    ...dates,
    title: paper.title,
    date: String(paper.year ?? ""),
    publicationTitle: paper.venue,
    language: paper.language,
    abstractNote: paper.abstract,
    citationKey: `${ascii(creators[0]?.lastName ?? "") || "anon"}${paper.year ?? ""}${ascii(paper.title.split(" ")[0]!)}${index % 7 === 0 ? "a" : ""}`,
    creators,
  });
  const attachment = freeKey();
  api.user.putItem({
    key: attachment,
    itemType: "attachment",
    parentItem: key,
    linkMode: "imported_file",
    contentType: "application/pdf",
    filename: `${attachment}.pdf`,
    ...dates,
  });
  for (let page = 0; page < 5; page++)
    api.user.putItem({
      key: freeKey(),
      itemType: "annotation",
      parentItem: attachment,
      annotationType: "highlight",
      annotationText: run(between(8, 40)).join(" "),
      annotationComment: page % 2 === 0 ? run(between(3, 20)).join(" ") : "",
      annotationColor: "#ffd400",
      annotationPageLabel: String(page + 1),
      annotationSortIndex: `${String(page).padStart(5, "0")}|000000|00000`,
      annotationPosition: JSON.stringify({
        pageIndex: page,
        rects: [[72, 600, 520, 640]],
      }),
      ...dates,
    });
  if (index % 2 === 0)
    api.user.putItem({
      key: freeKey(),
      itemType: "note",
      parentItem: key,
      note: `<div data-schema-version="9">${run(Math.round(50 * 10 ** next()))
        .map((text) => `<p>${escapeHtml(text)}</p>`)
        .join("")}</div>`,
      ...dates,
    });
}
const key = newApiKey();
api.addKey(key, READ_ALL_ACCESS);
print("source made", process.memoryUsage.rss() / 2 ** 20);

mkdirSync(out, { recursive: true });
const work = join(out, `work-${papersWanted}`);
rmSync(work, { recursive: true, force: true });
const library = hostLibrary()!;
const version = (() => {
  const db = new DatabaseSync(":memory:", { allowExtension: true });
  loadSearchTokenizer(db, library);
  db.close();
  return 1;
})();
const started = performance.now();
await Effect.runPromise(
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.build(
        Layer.provideMerge(
          layerFullTextItemSearch({ slipTerms: 8 }),
          nodeWebApiSource(
            { api, key, fetch: fakeApiFetch(api) },
            { directory: work, searchTokenizer: { library, version } },
          ),
        ),
      );
      const connection = Context.get(context, Connection);
      yield* connection.refresh;
      print("synced", Math.round(performance.now() - started));
      yield* searchIndexCurrent(Context.get(context, ItemSearch));
      print("indexed", Math.round(performance.now() - started));
    }),
  ),
);
const made = join(
  work,
  REPLICA_FILES.find((name) => {
    try {
      return readFileSync(join(work, name)).length > 0;
    } catch {
      return false;
    }
  })!,
);
const db = new DatabaseSync(made, { allowExtension: true });
loadSearchTokenizer(db, library);
db.exec("pragma journal_mode = delete");
const facts = db
  .prepare(
    "select (select count(*) from itemIndexItems) as papers, (select count(*) from unitIndexUnits) as units, (select count(*) from unitIndexUnits where kind = 'annotation') as annotations, (select count(*) from unitIndexUnits where kind = 'note') as notes",
  )
  .get();
const sizes = db
  .prepare(
    "select name, sum(pgsize) as bytes from dbstat where name like '%Index%' or name like '%Ends%' group by name order by bytes desc",
  )
  .all();
db.close();
const target = join(out, `library-${generated ? CORPUS : papersWanted}.sqlite`);
renameSync(made, target);
rmSync(work, { recursive: true, force: true });
writeFileSync(
  join(out, `library-${generated ? CORPUS : papersWanted}.json`),
  JSON.stringify({ facts, sizes }, null, 1),
);
print(JSON.stringify(facts), JSON.stringify(sizes.slice(0, 8)));
