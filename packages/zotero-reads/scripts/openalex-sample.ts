import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { basename, resolve } from "node:path";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

interface Work {
  readonly id: string;
  readonly display_name: string | null;
  readonly publication_year: number | null;
  readonly language: string | null;
  readonly authorships?: readonly {
    readonly author?: { readonly display_name?: string | null };
    readonly raw_author_name?: string | null;
  }[];
  readonly primary_location?: {
    readonly source?: { readonly display_name?: string | null } | null;
  } | null;
}

const GENERAL_RECORDS = 1000;
const CJK_RECORDS_PER_LANGUAGE = 200;
const TARGETS = 100;
const MAX_CREATORS = 4;
const KEY_CHARS = "ABCDEFGHIJKLMNPQRSTUVWXYZ23456789";
const UNSPACED = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]/u;
const UNSPACED_RUN =
  /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]+/gu;
const LATIN_WORD = /^\p{Script=Latin}{4,}$/u;
const KEYBOARD = "qwertyuiopasdfghjklzxcvbnm";
const SEED = 20261128;
const FIXTURE = "src/__fixtures__/openalex-sample.json";

const input = (describe: string) =>
  ({ describe, type: "string", demandOption: true }) as const;
const argv = yargs(hideBin(process.argv))
  .usage(
    "openalex-sample: derive the OpenAlex sample of the search score test from saved OpenAlex API responses",
  )
  .command(
    "$0 <general> <zh> <ja> <ko> <out>",
    "write the records and the queries of the sample to <out>",
  )
  .positional(
    "general",
    input(
      "the works of any language, a JSON array of OpenAlex works (openalex-sample-7000.json)",
    ),
  )
  .positional("zh", input("the Chinese works (openalex-zh-3000.json)"))
  .positional("ja", input("the Japanese works (openalex-ja-3000.json)"))
  .positional("ko", input("the Korean works (openalex-ko-3000.json)"))
  .positional("out", input(`the sample to write, such as ${FIXTURE}`))
  .epilogue(
    [
      `Records: the first ${GENERAL_RECORDS} works of <general> with a title, then the first ${CJK_RECORDS_PER_LANGUAGE} works of each of <zh>, <ja> and <ko> whose title holds Han, kana or Hangul and that no earlier record holds; at most ${MAX_CREATORS} creators each. The key, the citation key and the modified date are synthesized from the OpenAlex id.`,
      `Queries: for each of ${TARGETS} targets, picked with the seed ${SEED}, the query classes of a Latin-script paper (surname, surname and year, title words, typing prefixes, slips) and of a CJK paper (title parts of 1 to 4 characters, author name).`,
      `The output records the name and SHA-256 of each input file. The same inputs give the same bytes as ${FIXTURE}.`,
    ].join("\n"),
  )
  .strict()
  .parseSync();
const out = resolve(argv.out);

const digest = (text: string | Buffer) =>
  createHash("sha256").update(text).digest();
const read = (path: string) => {
  const bytes = readFileSync(path);
  return {
    works: JSON.parse(bytes.toString("utf8")) as Work[],
    file: { name: basename(path), sha256: digest(bytes).toString("hex") },
  };
};
const sources = [argv.general, argv.zh, argv.ja, argv.ko].map((path) =>
  read(resolve(path)),
);

const keyOf = (id: string) =>
  [...digest(id).subarray(0, 8)]
    .map((byte) => KEY_CHARS[byte % KEY_CHARS.length])
    .join("");
const ascii = (text: string) =>
  text
    .normalize("NFD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]/gu, "");
const stripTags = (text: string | null) =>
  (text ?? "")
    .replaceAll(/<[^>]+>/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();

function person(name: string): readonly [string, string] | null {
  const trimmed = name.trim();
  if (!trimmed) return null;
  if (UNSPACED.test(trimmed)) return ["", trimmed];
  const parts = trimmed.split(/\s+/u);
  return [parts.slice(0, -1).join(" "), parts.at(-1)!];
}

function record(work: Work) {
  const title = stripTags(work.display_name);
  const creators = (work.authorships ?? [])
    .slice(0, MAX_CREATORS)
    .map((authorship) =>
      person(
        authorship.author?.display_name ?? authorship.raw_author_name ?? "",
      ),
    )
    .filter((creator) => creator !== null);
  const year =
    work.publication_year !== null && work.publication_year !== 0
      ? String(work.publication_year)
      : "";
  const hash = digest(work.id);
  const day = Temporal.PlainDate.from("2010-01-01").add({
    days: hash.readUInt32BE(8) % (16 * 365),
  });
  return {
    key: keyOf(work.id),
    title,
    creators,
    year,
    venue: stripTags(work.primary_location?.source?.display_name ?? null),
    citationKey: `${ascii(creators[0]?.[1] ?? "") || "anon"}${year}${ascii(title.split(/\s+/u)[0] ?? "")}`,
    language: work.language ?? "",
    modified: `${day.toString()} 00:00:00`,
  };
}

type SampleRecord = ReturnType<typeof record>;

const seen = new Set<string>();
const usable = (work: Work) => {
  const ok = stripTags(work.display_name).length > 0 && !seen.has(work.id);
  if (ok) seen.add(work.id);
  return ok;
};
const records: SampleRecord[] = [
  ...sources[0]!.works.filter(usable).slice(0, GENERAL_RECORDS),
  ...sources
    .slice(1)
    .flatMap(({ works }) =>
      works
        .filter(
          (work) => UNSPACED.test(stripTags(work.display_name)) && usable(work),
        )
        .slice(0, CJK_RECORDS_PER_LANGUAGE),
    ),
].map(record);

let seed = SEED;
const random = () =>
  (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const pick = <A>(list: readonly A[]): A =>
  list[Math.floor(random() * list.length)]!;
const words = (title: string) =>
  title
    .split(/[\s:;,.()[\]"?!]+/u)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
const fold = (word: string) =>
  word.normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase();
const documentFrequency = new Map<string, number>();
for (const { title } of records)
  for (const word of new Set(words(title).map(fold)))
    documentFrequency.set(word, (documentFrequency.get(word) ?? 0) + 1);

function slip(word: string, kind: string): string {
  const at = 1 + Math.floor(random() * (word.length - 1));
  if (kind === "substitution")
    return (
      word.slice(0, at) +
      pick(KEYBOARD.split("").filter((c) => c !== word[at])) +
      word.slice(at + 1)
    );
  if (kind === "omission") return word.slice(0, at) + word.slice(at + 1);
  if (kind === "insertion")
    return word.slice(0, at) + pick(KEYBOARD.split("")) + word.slice(at);
  const swap = Math.min(at, word.length - 2);
  return (
    word.slice(0, swap) + word[swap + 1] + word[swap] + word.slice(swap + 2)
  );
}

const queries: { query: string; class: string; target: string }[] = [];
const add = (query: string, kind: string, target: string) => {
  if (query.trim()) queries.push({ query, class: kind, target });
};
const latinPool = records.filter(
  (paper) => paper.creators.length > 0 && !UNSPACED.test(paper.title),
);
const cjkPool = records.filter((paper) => UNSPACED.test(paper.title));
for (let target = 0; target < TARGETS; target++) {
  const paper = pick(latinPool);
  const surname = paper.creators[0]![1];
  const titleWords = words(paper.title);
  const latin = titleWords.filter((word) => LATIN_WORD.test(word));
  const rare = [...latin].sort(
    (a, b) =>
      (documentFrequency.get(fold(a)) ?? 0) -
      (documentFrequency.get(fold(b)) ?? 0),
  )[0];
  add(surname, "surname", paper.key);
  if (paper.year)
    add(`${surname} ${paper.year}`, "surname and year", paper.key);
  if (titleWords.length >= 2)
    add(titleWords.slice(0, 2).join(" "), "first two title words", paper.key);
  if (latin.length > 0)
    add(`${surname} ${pick(latin)}`, "surname and a title word", paper.key);
  if (rare) {
    add(rare, "rarest title word", paper.key);
    for (let prefix = 1; prefix <= 4; prefix++)
      add(
        `${surname} ${rare.slice(0, prefix)}`,
        `typing, ${prefix} letters`,
        paper.key,
      );
    const kind =
      random() < 0.53
        ? "substitution"
        : random() < 0.55
          ? "omission"
          : "insertion";
    add(`${surname} ${slip(rare, kind)}`, "slip", paper.key);
    add(`${surname} ${slip(rare, "transposition")}`, "slip", paper.key);
  }
  const cjk = pick(cjkPool);
  const run = Array.from(
    [...(cjk.title.match(UNSPACED_RUN) ?? [])].sort(
      (a, b) => b.length - a.length,
    )[0] ?? "",
  );
  for (const length of [1, 2, 3, 4]) {
    if (run.length < length) continue;
    const at = Math.floor(random() * (run.length - length + 1));
    add(
      run.slice(at, at + length).join(""),
      `CJK title part, ${length} characters`,
      cjk.key,
    );
  }
  const name = cjk.creators[0]?.[1] ?? "";
  if (UNSPACED.test(name)) add(name, "CJK author name", cjk.key);
}

const lines = [
  "{",
  `  "source": ${JSON.stringify("OpenAlex works (CC0 1.0), https://openalex.org, fetched 2026-11-28 through the OpenAlex API for the search spike (spike/fts5-segmenter)")},`,
  `  "licence": "CC0-1.0",`,
  `  "derived": ${JSON.stringify({ script: "packages/zotero-reads/scripts/openalex-sample.ts", files: sources.map(({ file }) => file), seed: SEED, synthesized: ["key", "citationKey", "modified"] })},`,
  '  "records": [',
  records.map((paper) => `    ${JSON.stringify(paper)}`).join(",\n"),
  "  ],",
  '  "queries": [',
  queries.map((query) => `    ${JSON.stringify(query)}`).join(",\n"),
  "  ]",
  "}",
  "",
];
writeFileSync(out, lines.join("\n"));
process.stdout.write(
  `openalex-sample: wrote ${records.length} records and ${queries.length} queries to ${out}\n`,
);
