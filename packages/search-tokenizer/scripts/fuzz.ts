#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { extname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";
import yargs from "yargs";
import { hideBin } from "yargs/helpers";

type Param = Uint8Array | number;
type Row = Record<string, unknown>;

interface Sql {
  exec(sql: string): void;
  rows(sql: string, params: readonly Param[]): Row[];
  close(): void;
}

type EngineStatement = {
  bind(params: readonly Param[]): void;
  step(): boolean;
  get(row: object): Row;
  reset(alsoClearBinds?: boolean): void;
  finalize(): void;
};
type Engine = {
  oo1: {
    DB: new (file: string) => {
      exec(sql: string): void;
      prepare(sql: string): EngineStatement;
      close(): void;
    };
  };
};

const options = await yargs(hideBin(process.argv))
  .command(
    "$0",
    "fuzz: give the same random inputs to a desktop library of the Search Tokenizer and to the SQLite Engine, and compare every result",
  )
  .option("library", {
    describe: "the path of a built desktop library",
    type: "string",
    demandOption: true,
  })
  .option("engine", {
    describe:
      "the output directory of scripts/build-engine.sh, with sqlite3-node.mjs and sqlite3.wasm",
    type: "string",
    demandOption: true,
  })
  .option("count", {
    describe: "the number of inputs",
    type: "number",
    default: 80_000,
  })
  .option("seed", {
    describe:
      "the seed of the inputs; one seed gives the same inputs each time",
    type: "number",
    default: 1,
  })
  .epilogue(
    [
      "Each input is a short string of mixed Unicode: ASCII words, apostrophes, quotes and dashes, letters with runs of combining marks, half-width kana, Hangul Jamo and syllables, CJK, symbols that fold to letters, Zotero's rich-text tags, parts of note HTML (tags, attributes, comments, style and script, entities), NUL and other code points; one input in four also has bytes that are not UTF-8.",
      "Each input goes into each zot_* function, with a second input where the function takes two, and into an FTS5 table of the zotlit tokenizer and one of its words and ends, which answer a MATCH query of the second input, quoted as a phrase without NUL (in the second table a prefix), for every 50th input. The results are compared as bytes. At the end each side runs the FTS5 integrity check.",
      "It exits 1 when a result differs or an integrity check fails, and prints the first differences with their inputs in hex.",
    ].join("\n"),
  )
  .strict()
  .parse();

function nativeSql(library: string): Sql {
  const path = resolve(library);
  const db = new DatabaseSync(":memory:", { allowExtension: true });
  const load: (path: string, entryPoint: string) => void =
    db.loadExtension.bind(db);
  load(
    path.slice(0, path.length - extname(path).length),
    "sqlite3_zotlit_init",
  );
  db.enableLoadExtension(false);
  const statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  return {
    exec: (sql) => db.exec(sql),
    rows: (sql, params) => {
      let statement = statements.get(sql);
      if (!statement) {
        statement = db.prepare(sql);
        statements.set(sql, statement);
      }
      return statement.all(...params);
    },
    close: () => db.close(),
  };
}

async function engineSql(directory: string): Promise<Sql> {
  const glue = pathToFileURL(resolve(directory, "sqlite3-node.mjs")).href;
  const { default: init } = (await import(glue)) as {
    default: (options: { wasmBinary: Uint8Array }) => Promise<Engine>;
  };
  const engine = await init({
    wasmBinary: readFileSync(resolve(directory, "sqlite3.wasm")),
  });
  const db = new engine.oo1.DB(":memory:");
  const statements = new Map<string, EngineStatement>();
  return {
    exec: (sql) => db.exec(sql),
    rows: (sql, params) => {
      let statement = statements.get(sql);
      if (!statement) {
        statement = db.prepare(sql);
        statements.set(sql, statement);
      }
      try {
        if (params.length > 0) statement.bind(params);
        const rows: Row[] = [];
        while (statement.step()) rows.push(statement.get({}));
        return rows;
      } finally {
        statement.reset(true);
      }
    },
    close: () => {
      for (const statement of statements.values()) statement.finalize();
      db.close();
    },
  };
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const next = random(options.seed);
const below = (n: number) => Math.floor(next() * n);
const pick = <A>(list: readonly A[]): A => list[below(list.length)]!;
const range = (from: number, to: number) =>
  String.fromCodePoint(from + below(to - from + 1));
const repeat = (count: number, piece: () => string) =>
  Array.from({ length: count }, piece).join("");

const MARKS: readonly (readonly [number, number])[] = [
  [0x0300, 0x036f],
  [0x0591, 0x05bd],
  [0x0e31, 0x0e3a],
  [0x1ab0, 0x1aff],
  [0x20d0, 0x20ff],
  [0x3099, 0x309a],
];
const SYMBOLS = [
  "㎎",
  "㎏",
  "㎝",
  "℃",
  "№",
  "㈱",
  "™",
  "ℓ",
  "①",
  "⑩",
  "㍻",
  "ｶﾞ",
  "ﾊﾟ",
];
const TAGS = [
  "<sub>",
  "</sub>",
  "<sup>",
  "</sup>",
  "<i>",
  "</i>",
  "<b>",
  "</b>",
  "<sc>",
  '<span style="font-variant:small-caps;">',
  "</span>",
  "<",
  ">",
  "</",
];
const WORDS = ["O'Brien", "Lévi-Strauss", "d’Alembert", "x-ray", "10mg", "H2O"];
const MARKS_OF_TEXT = [
  "'",
  "’",
  "‘",
  "‛",
  "‚",
  "′",
  "`",
  "ʼ",
  "＇",
  "“",
  "”",
  "„",
  "‟",
  "＂",
  "″",
  "´",
  "-",
  "‐",
  "‑",
  "‒",
  "–",
  "—",
  "―",
  "−",
  "⁃",
  "⸺",
  "⸻",
  "־",
  "﹘",
  "﹣",
  "－",
  "\u{ad}",
  "«",
  "»",
];
const NOTE_MARKUP = [
  '<div class="zotero-note znv1">',
  '<span class="citation" data-citation="%7B%22citationItems%22%3A%5B%5D%7D">',
  "<p>",
  "</p>",
  "<br/>",
  "<li>",
  "</td>",
  '<a title="x > y">',
  "<a title='",
  '"',
  "'",
  "=",
  "<!--",
  "-->",
  "--!>",
  "<!DOCTYPE html>",
  "<?xml?>",
  "</ x>",
  "<style>",
  "</style>",
  "<SCRIPT>",
  "</script ",
  "&amp;",
  "&lt;",
  "&nbsp;",
  "&shy;",
  "&#8217;",
  "&#x2019;",
  "&#146;",
  "&#",
  "&#x",
  "&#99999999999;",
  "&unknown;",
  "&",
];

const PIECES: readonly (() => string)[] = [
  () => repeat(1 + below(8), () => range(0x21, 0x7e)),
  () => pick(WORDS),
  () => " ",
  () => pick(MARKS_OF_TEXT),
  () =>
    range(0x41, 0x7a) +
    repeat(1 + below(40), () => {
      const [from, to] = pick(MARKS);
      return range(from, to);
    }),
  () => repeat(1 + below(6), () => range(0xff61, 0xff9f)),
  () => repeat(1 + below(6), () => range(0x1100, 0x11ff)),
  () => repeat(1 + below(4), () => range(0x3130, 0x318f)),
  () => repeat(1 + below(4), () => range(0xac00, 0xd7a3)),
  () => repeat(1 + below(6), () => range(0x4e00, 0x9fff)),
  () => repeat(1 + below(6), () => range(0x3040, 0x30ff)),
  () => repeat(1 + below(3), () => range(0x0e00, 0x0e7f)),
  () => repeat(1 + below(3), () => range(0x2f00, 0x2fd5)),
  () => repeat(1 + below(3), () => range(0xff01, 0xff5e)),
  () => pick(SYMBOLS),
  () => pick(TAGS),
  () => pick(NOTE_MARKUP),
  () => "\0",
  () =>
    String.fromCodePoint(below(0x110000 - 0x800) + (next() < 0.5 ? 0 : 0x800)),
  () => range(0x10000, 0x10ffff),
];

const encoder = new TextEncoder();
const INVALID = [0x80, 0xbf, 0xc0, 0xc1, 0xe0, 0xed, 0xf0, 0xf4, 0xf5, 0xff];

function input(): Uint8Array {
  const text = repeat(1 + below(24), () => pick(PIECES)());
  const bytes = [...encoder.encode(text)];
  if (next() < 0.25)
    for (let count = 1 + below(3); count > 0; count--)
      bytes.splice(below(bytes.length + 1), 0, pick(INVALID));
  return Uint8Array.from(bytes);
}

const FUNCTIONS = `SELECT
  hex(zot_tokens(CAST(?1 AS TEXT))) AS tokens,
  hex(zot_fold(CAST(?1 AS TEXT))) AS fold,
  hex(zot_note_text(CAST(?1 AS TEXT))) AS note,
  hex(zot_highlight(CAST(?1 AS TEXT), CAST(?2 AS TEXT))) AS highlight,
  hex(zot_highlight(CAST(?1 AS TEXT), CAST(?2 AS TEXT), 1 + ?4)) AS inside,
  zot_distance(CAST(?1 AS TEXT), CAST(?2 AS TEXT)) AS distance,
  zot_distance(CAST(?1 AS TEXT), CAST(?2 AS TEXT), ?3) AS capped,
  hex(zot_year(CAST(?1 AS TEXT))) AS year,
  hex(zot_name(CAST(?1 AS TEXT), CAST(?2 AS TEXT), ?4, CAST(?2 AS TEXT))) AS name`;
const INSERT = "INSERT INTO fuzz (rowid, body) VALUES (?1, CAST(?2 AS TEXT))";
const INSERT_ENDS =
  "INSERT INTO fuzz_ends (rowid, body) VALUES (?1, CAST(?2 AS TEXT))";
const MATCH_ENDS =
  "SELECT rowid FROM fuzz_ends WHERE fuzz_ends MATCH CAST(?1 AS TEXT) || '*' ORDER BY rowid";
const MATCH =
  "SELECT rowid, hex(highlight(fuzz, 0, '[', ']')) AS marked FROM fuzz WHERE fuzz MATCH CAST(?1 AS TEXT) ORDER BY rowid";
const MATCH_EVERY = 50;

const phrase = (bytes: Uint8Array) =>
  Uint8Array.from([
    0x22,
    ...[...bytes]
      .filter((byte) => byte !== 0)
      .flatMap((byte) => (byte === 0x22 ? [0x22, 0x22] : [byte])),
    0x22,
  ]);

function answer(sql: Sql, query: string, params: readonly Param[]): unknown {
  try {
    return JSON.parse(JSON.stringify(sql.rows(query, params)));
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function integrity(sql: Sql): string {
  try {
    sql.exec(
      "INSERT INTO fuzz (fuzz) VALUES ('integrity-check'); INSERT INTO fuzz_ends (fuzz_ends) VALUES ('integrity-check')",
    );
    return "ok";
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString("hex");
const SHOWN = 10;

const sides = [nativeSql(options.library), await engineSql(options.engine)];
for (const sql of sides)
  sql.exec(
    "CREATE VIRTUAL TABLE fuzz USING fts5(body, tokenize='zotlit'); CREATE VIRTUAL TABLE fuzz_ends USING fts5(body, tokenize='zotlit ends 2')",
  );
const differences: unknown[] = [];
let compared = 0;
let matched = 0;
let previous = input();
for (let index = 1; index <= options.count; index++) {
  const first = input();
  const params = [first, previous, below(6), below(3)];
  const checks: [string, readonly Param[]][] = [
    [FUNCTIONS, params],
    [INSERT, [index, first]],
    [INSERT_ENDS, [index, first]],
  ];
  if (index % MATCH_EVERY === 0)
    checks.push([MATCH, [phrase(previous)]], [MATCH_ENDS, [phrase(previous)]]);
  for (const [query, values] of checks) {
    const [native, wasm] = sides.map((sql) => answer(sql, query, values));
    compared++;
    if (query.includes("MATCH") && Array.isArray(native))
      matched += native.length;
    if (!isDeepStrictEqual(native, wasm)) {
      differences.push({
        input: hex(first),
        second: hex(previous),
        query: query.split("\n")[0],
        native,
        wasm,
      });
    }
  }
  previous = first;
}
const integrities = sides.map(integrity);
for (const sql of sides) sql.close();

console.log(
  `${options.count} inputs (seed ${options.seed}), ${compared} comparisons, ${matched} rows found by ${2 * Math.floor(options.count / MATCH_EVERY)} MATCH queries, ${differences.length} differences; integrity check: native ${integrities[0]}, engine ${integrities[1]}`,
);
for (const difference of differences.slice(0, SHOWN))
  console.log(JSON.stringify(difference));
if (differences.length > 0 || integrities.some((result) => result !== "ok"))
  process.exit(1);
