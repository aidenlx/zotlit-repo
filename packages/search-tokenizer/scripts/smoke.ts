import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

export type Sql = {
  exec(sql: string): void;
  rows(
    sql: string,
    params: readonly (string | number)[],
  ): readonly Record<string, unknown>[];
};

export const INDEX_PARTS = [
  "vocabulary",
  "instances",
  "ends",
  "names",
  "years",
  "folds",
  "notes",
] as const;

const PARTS = [
  "tokens",
  ...INDEX_PARTS,
  "queries",
  "inside",
  "distances",
] as const;

type Outcome = Record<(typeof PARTS)[number], unknown[]>;

type Smoke = {
  documents: string[];
  queries: string[];
  ends: string[];
  inside: [string, string, number][];
  distances: [string, string][];
  names: [string, string, number, string][];
  years: string[];
  folds: string[];
  notes: string[];
  expected: Outcome | null;
};

const fixtures = resolve(import.meta.dirname, "../fixtures");
const smokePath = resolve(fixtures, "smoke.json");
const LETTERS = /^[\p{L}\p{M}]+$/u;

function value(
  sql: Sql,
  query: string,
  params: readonly (string | number)[],
): unknown {
  return Object.values(sql.rows(query, params)[0] ?? {})[0];
}

function parsed(text: unknown): unknown {
  const decoded: unknown = JSON.parse(String(text));
  return decoded;
}

function unspacedRuns(sql: Sql, title: string): string[] {
  const bytes = new TextEncoder().encode(title);
  const decoder = new TextDecoder();
  const tokens = JSON.parse(
    String(value(sql, "SELECT zot_tokens(?)", [title])),
  ) as [string, number, number][];
  const runs: string[] = [];
  let run = "";
  let at = 0;
  for (const [, start, end] of tokens) {
    if (start < at) continue;
    const text = decoder.decode(bytes.subarray(start, end));
    const single = Array.from(text).length === 1;
    if (run !== "" && (!single || start !== at)) {
      runs.push(run);
      run = "";
    }
    if (single) run += text;
    at = end;
  }
  if (run !== "") runs.push(run);
  return runs;
}

function outcome(sql: Sql, smoke: Smoke): Outcome {
  sql.exec("CREATE VIRTUAL TABLE smoke USING fts5(body, tokenize='zotlit')");
  smoke.documents.forEach((document, index) =>
    sql.rows("INSERT INTO smoke(rowid, body) VALUES (?, ?)", [
      index + 1,
      document,
    ]),
  );
  sql.exec("CREATE VIRTUAL TABLE smoke_vocabulary USING fts5vocab(smoke, row)");
  sql.exec(
    "CREATE VIRTUAL TABLE smoke_instances USING fts5vocab(smoke, instance)",
  );
  const tokens = smoke.documents.map((document) =>
    parsed(value(sql, "SELECT zot_tokens(?)", [document])),
  );
  const vocabulary = sql
    .rows("SELECT term, doc, cnt FROM smoke_vocabulary ORDER BY term", [])
    .map(({ term, doc, cnt }) => [term, doc, cnt]);
  const instances = sql
    .rows(
      'SELECT term, doc, "offset" FROM smoke_instances ORDER BY doc, "offset", term',
      [],
    )
    .map(({ term, doc, offset }) => [term, doc, offset]);
  sql.exec(
    "CREATE VIRTUAL TABLE smoke_ends USING fts5(body, tokenize='zotlit ends 4')",
  );
  smoke.ends.forEach((text, index) =>
    sql.rows("INSERT INTO smoke_ends(rowid, body) VALUES (?, ?)", [
      index + 1,
      text,
    ]),
  );
  sql.exec(
    "CREATE VIRTUAL TABLE smoke_ends_instances USING fts5vocab(smoke_ends, instance)",
  );
  const ends = sql
    .rows(
      'SELECT term, doc, "offset" FROM smoke_ends_instances ORDER BY doc, "offset", term',
      [],
    )
    .map(({ term, doc, offset }) => [term, doc, offset]);
  const queries = smoke.queries.map((query) => {
    const words = query.replaceAll('"', "").replace(/\*$/u, "");
    try {
      const hits = sql
        .rows(
          "SELECT rowid AS id, highlight(smoke, 0, '[', ']') AS marked FROM smoke WHERE smoke MATCH ? ORDER BY rowid",
          [query],
        )
        .map(({ id, marked }) => [
          id,
          marked,
          parsed(
            value(sql, "SELECT zot_highlight(?, ?)", [
              smoke.documents[Number(id) - 1] ?? "",
              words,
            ]),
          ),
        ]);
      return [query, hits];
    } catch {
      return [query, "error"];
    }
  });
  const inside = smoke.inside.map((fields) => [
    ...fields,
    parsed(value(sql, "SELECT zot_highlight(?, ?, ?)", fields)),
  ]);
  const distances = smoke.distances.map(([a, b]) => [
    a,
    b,
    value(sql, "SELECT zot_distance(?, ?)", [a, b]),
  ]);
  const names = smoke.names.map((fields) => [
    ...fields,
    value(sql, "SELECT zot_name(?, ?, ?, ?)", fields),
  ]);
  const years = smoke.years.map((date) => [
    date,
    value(sql, "SELECT zot_year(?)", [date]),
  ]);
  const folds = smoke.folds.map((key) => [
    key,
    value(sql, "SELECT zot_fold(?)", [key]),
  ]);
  const notes = smoke.notes.map((html) => [
    html,
    value(sql, "SELECT zot_note_text(?)", [html]),
  ]);
  return {
    tokens,
    vocabulary,
    instances,
    ends,
    names,
    years,
    folds,
    notes,
    queries,
    inside,
    distances,
  };
}

function partsOf(text: string, lengths: readonly number[]): string[] {
  const characters = Array.from(text);
  const parts = lengths.flatMap((length) =>
    characters
      .slice(0, Math.max(0, characters.length - length + 1))
      .map((_, at) => characters.slice(at, at + length).join("")),
  );
  return [...new Set(parts)].filter((part) => !/\s/u.test(part));
}

function endsMarkFailures(sql: Sql, smoke: Smoke): string[] {
  const word = Array.from({ length: 300 }, (_, at) =>
    String.fromCodePoint(0x61 + ((at * at * at) % 26)),
  ).join("");
  const typedInTexts: [string, string[]][] = [
    ...smoke.documents,
    ...smoke.ends,
    ...smoke.inside.map(([text]) => text),
  ].map((text) => [text, partsOf(text, [1, 2, 3, 4, 7])]);
  typedInTexts.push([
    word,
    [...partsOf(word, [4, 64, 65, 200]), `${word.slice(1, 65)}0`],
  ]);
  sql.exec(
    "CREATE VIRTUAL TABLE unphrased_ends USING fts5(body, tokenize='zotlit ends 4', detail=none, content='', contentless_delete=1)",
  );
  const finds = (typed: string, id: number) => {
    try {
      return sql
        .rows(
          "SELECT rowid AS id FROM unphrased_ends WHERE unphrased_ends MATCH ?",
          [`"${typed.replaceAll('"', '""')}" *`],
        )
        .some((row) => Number(row.id) === id);
    } catch {
      return "error";
    }
  };
  const failures: string[] = [];
  typedInTexts.forEach(([text, typedTexts], index) => {
    sql.rows("INSERT INTO unphrased_ends(rowid, body) VALUES (?, ?)", [
      index + 1,
      text,
    ]);
    for (const typed of typedTexts) {
      const tokens = parsed(
        value(sql, "SELECT zot_tokens(?)", [typed]),
      ) as unknown[];
      if (tokens.length === 0) continue;
      const found = finds(typed, index + 1);
      const marks = value(sql, "SELECT zot_highlight(?, ?, 4)", [text, typed]);
      const holds =
        tokens.length === 1
          ? found === (marks !== "[]")
          : found === "error" &&
            marks === value(sql, "SELECT zot_highlight(?, ?)", [text, typed]);
      if (!holds)
        failures.push(
          `Ends of ${text}: typed ${typed}, found ${found}, marks ${String(marks)}`,
        );
    }
  });
  return failures;
}

function optionFailures(sql: Sql): string[] {
  const failures: string[] = [];
  for (const options of ["ends", "ends 0", "ends x", "ends 4 4", "starts 4"]) {
    try {
      sql.exec(
        `CREATE VIRTUAL TABLE refused USING fts5(body, tokenize='zotlit ${options}')`,
      );
      failures.push(`The tokenizer accepts the options ${options}`);
    } catch {
      continue;
    }
  }
  return failures;
}

function cjkMisses(sql: Sql): string[] {
  const { titles } = JSON.parse(
    readFileSync(resolve(fixtures, "cjk-titles.json"), "utf8"),
  ) as { titles: string[] };
  sql.exec("CREATE VIRTUAL TABLE cjk USING fts5(title, tokenize='zotlit')");
  titles.forEach((title, index) =>
    sql.rows("INSERT INTO cjk(rowid, title) VALUES (?, ?)", [index + 1, title]),
  );
  const misses: string[] = [];
  titles.forEach((title, index) => {
    for (const run of unspacedRuns(sql, title)) {
      const characters = Array.from(run);
      for (let length = 1; length <= 4; length++) {
        for (let at = 0; at + length <= characters.length; at++) {
          const part = characters.slice(at, at + length).join("");
          if (!LETTERS.test(part)) continue;
          const found = sql
            .rows("SELECT rowid AS id FROM cjk WHERE cjk MATCH ?", [
              `"${part}"`,
            ])
            .some(({ id }) => Number(id) === index + 1);
          if (!found) misses.push(`${title}: ${part}`);
        }
      }
    }
  });
  return misses;
}

function invalidTextFailures(sql: Sql): string[] {
  const title = "CAST(X'4DC3BC6C6C6572EDA0BDE69DB1E4BAAC207374756479' AS TEXT)";
  sql.exec("CREATE VIRTUAL TABLE invalid USING fts5(title, tokenize='zotlit')");
  sql.exec(`INSERT INTO invalid(rowid, title) VALUES (1, ${title})`);
  const failures: string[] = [];
  for (const query of ["muller", "京", '"東京"', "study"]) {
    const found = sql
      .rows("SELECT rowid AS id FROM invalid WHERE invalid MATCH ?", [query])
      .some(({ id }) => Number(id) === 1);
    if (!found) failures.push(`Invalid UTF-8 title not found by ${query}`);
  }
  const tokens = String(value(sql, `SELECT zot_tokens(${title})`, []));
  const wantTokens =
    '[["muller",0,7],["東",10,13],["京",13,16],["study",17,22]]';
  if (tokens !== wantTokens)
    failures.push(
      `Invalid UTF-8 tokens: expected ${wantTokens}, got ${tokens}`,
    );
  const decoded = String(value(sql, "SELECT title FROM invalid", []));
  const at = (part: string) => decoded.indexOf(part);
  const wantRanges = JSON.stringify([
    [at("京"), at("京") + 1],
    [at("study"), at("study") + 5],
  ]);
  const ranges = String(
    value(sql, `SELECT zot_highlight(${title}, ?)`, ["京 study"]),
  );
  if (ranges !== wantRanges)
    failures.push(
      `Invalid UTF-8 highlight: expected ${wantRanges}, got ${ranges}`,
    );
  const unusable = Number(
    value(sql, "SELECT zot_distance(CAST(X'EDA0BD' AS TEXT), 'a')", []),
  );
  if (unusable < 2 ** 31 - 1)
    failures.push(`Invalid UTF-8 distance passes a threshold: ${unusable}`);
  const capped = Number(
    value(sql, "SELECT zot_distance('kahn', 'kahneman', 2)", []),
  );
  if (capped !== 3) failures.push(`Capped distance: expected 3, got ${capped}`);
  return failures;
}

function typedWordFailures(sql: Sql): string[] {
  const titles = [
    "10㎎投与の効果",
    "25℃の水",
    "O'Brien's theorem",
    "投与量10㎎",
    "Lévi-Strauss's legacy",
  ];
  const cases: [string, [number, [number, number][]][]][] = [
    [
      "10mg",
      [
        [1, [[0, 3]]],
        [4, [[3, 6]]],
      ],
    ],
    ["mg投与", [[1, [[2, 5]]]]],
    ["10㎎投与", [[1, [[0, 5]]]]],
    ["10mg投与", [[1, [[0, 5]]]]],
    ["25cの", [[2, [[0, 4]]]]],
    ["25cの水", [[2, [[0, 5]]]]],
    ["obrien's", [[3, [[0, 9]]]]],
    ["levistrauss's", [[5, [[0, 14]]]]],
    ["量10mg", [[4, [[2, 6]]]]],
  ];
  sql.exec("CREATE VIRTUAL TABLE typed USING fts5(title, tokenize='zotlit')");
  titles.forEach((title, index) =>
    sql.rows("INSERT INTO typed(rowid, title) VALUES (?, ?)", [
      index + 1,
      title,
    ]),
  );
  const failures: string[] = [];
  for (const [word, want] of cases) {
    const phrase = `"${word.replaceAll('"', '""')}"`;
    const got = sql
      .rows(
        "SELECT rowid AS id, title FROM typed WHERE typed MATCH ? ORDER BY rowid",
        [`(${phrase} OR ${phrase}*)`],
      )
      .map(({ id, title }) => [
        Number(id),
        parsed(value(sql, "SELECT zot_highlight(?, ?)", [String(title), word])),
      ]);
    if (JSON.stringify(got) !== JSON.stringify(want))
      failures.push(
        `Typed word ${word}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`,
      );
  }
  return failures;
}

export function checkTokenizer(sql: Sql, update: boolean): string[] {
  const smoke = JSON.parse(readFileSync(smokePath, "utf8")) as Smoke;
  const actual = outcome(sql, smoke);
  const failures = [
    ...cjkMisses(sql).map((miss) => `CJK substring not found: ${miss}`),
    ...invalidTextFailures(sql),
    ...typedWordFailures(sql),
    ...endsMarkFailures(sql, smoke),
    ...optionFailures(sql),
  ];
  if (update) {
    writeFileSync(
      smokePath,
      `${JSON.stringify({ ...smoke, expected: actual }, null, 2)}\n`,
    );
    return failures;
  }
  const { expected } = smoke;
  if (expected === null)
    return [...failures, "fixtures/smoke.json has no expected results"];
  for (const part of PARTS) {
    const want = expected[part];
    const got = actual[part];
    for (let index = 0; index < Math.max(want.length, got.length); index++) {
      const [left, right] = [
        JSON.stringify(want[index]),
        JSON.stringify(got[index]),
      ];
      if (left !== right)
        failures.push(`${part}[${index}]: expected ${left}, got ${right}`);
    }
  }
  return failures;
}

export function report(name: string, failures: readonly string[]): void {
  for (const failure of failures) console.error(failure);
  if (failures.length > 0) {
    console.error(`${name}: ${failures.length} check(s) failed`);
    process.exitCode = 1;
  } else
    console.log(`${name}: the tokenizer loads and gives the expected results`);
}
