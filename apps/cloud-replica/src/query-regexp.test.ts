import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import type { CliArguments } from "#interface.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import { dynamicRegExp } from "@zotlit/config/regex";
import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import {
  advanceCase,
  copyDigest,
  nodeCopy,
  serveCase,
  syncToEnd,
} from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@2#1/scattered-edits";
const OBJECT = "library";
/** Before the linear engine, B6 held the object for 14.6 minutes on one row of 52 characters. */
const BOUND_MS = 15_000;

let server: WorkloadServer;
let worker: ReplicaWorker;
let node: Awaited<ReturnType<typeof nodeCopy>>;
let digest: Awaited<ReturnType<typeof copyDigest>>;

beforeAll(async () => {
  server = await startWorkloadServer();
  const served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  node = await nodeCopy(served);
  await advanceCase(server, CASE);
  await syncToEnd(worker, OBJECT, served);
  await node.sync();
  digest = await copyDigest(worker, OBJECT);
});

afterAll(async () => {
  await node?.[Symbol.asyncDispose]();
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

interface Answer {
  readonly ok: boolean;
  readonly diagnostic?: { readonly code: string; readonly message: string };
  readonly rows?: readonly { readonly values: Record<string, unknown> }[];
}

async function timed(args: CliArguments) {
  const started = performance.now();
  const answer = await worker.call<string>(OBJECT, "query", args);
  return {
    answer: JSON.parse(answer) as Answer,
    ms: performance.now() - started,
  };
}

function expectBounded({ answer, ms }: Awaited<ReturnType<typeof timed>>) {
  expect(ms).toBeLessThan(BOUND_MS);
  expect(
    answer.ok || answer.diagnostic?.code === "unsupported-regexp",
    answer.diagnostic?.message,
  ).toBe(true);
}

const BAD: readonly [name: string, pattern: string, text: string][] = [
  ["B1", "/(a+)+$/", '"a".repeat(10000) + "!"'],
  ["B2", "/(a|a)*$/", '"a".repeat(10000) + "!"'],
  ["B3", "/(a|aa)+$/", '"a".repeat(10000) + "!"'],
  ["B4", "/^(\\w+\\s?)+$/", '"a".repeat(10000) + "!"'],
  ["B5", "/^(([a-z])+.)+[A-Z]([a-z])+$/", '"a".repeat(10000) + "!"'],
  ["B6", "/^(.*a){12}$/", '"a".repeat(10000) + "!"'],
  ["B7", "/(x+x+)+y/", '"x".repeat(10000)'],
  ["B8", "/^(\\d+|\\w+)*$/", '"1".repeat(10000) + "!"'],
  ["B10", "/^.*.*.*.*.*!$/", '"a".repeat(10000)'],
  ["B12", "/^(a|A)+$/i", '"a".repeat(10000) + "!"'],
  ["Q1", "/(a|b)*a(a|b){20}$/", '"ab".repeat(5000) + "!"'],
];

describe("a pattern that backtracks without end in V8 answers within the bound", () => {
  test.each(BAD)("%s %s on %s on each row", async (_name, pattern, text) => {
    const outcome = await timed({
      filter: `${pattern}.matches(${text} + key)`,
      fields: '["key"]',
      limit: "1",
    });
    expectBounded(outcome);
    expect(outcome.answer.ok).toBe(true);
  });

  test.each([
    ["B9", "/^(a|a)*\\1$/", 'it holds a backreference ("\\\\1")'],
    ["B11", "/^(?=(a+)+$)/", 'it holds a lookahead ("(?=(a+)+$)")'],
  ])(
    "%s %s answers unsupported-regexp with its rule",
    async (_name, pattern, rule) => {
      const outcome = await timed({
        filter: `${pattern}.matches("a".repeat(10000) + "!" + key)`,
        fields: '["key"]',
        limit: "1",
      });
      expectBounded(outcome);
      expect(outcome.answer).toMatchObject({
        ok: false,
        diagnostic: { code: "unsupported-regexp" },
      });
      expect(outcome.answer.diagnostic?.message).toContain(rule);
    },
  );

  test("R1, and status() 300 ms after it", async () => {
    const sent = performance.now();
    const query = timed({
      filter: '/(a+)+$/.matches("aaaaaaaaaaaaaaaaaaaaaa!" + key)',
      fields: '["key"]',
      limit: "1",
    });
    while (performance.now() - sent < 300)
      await new Promise((resolve) => setTimeout(resolve, 10));
    const started = performance.now();
    const status = await worker.call<{ state: string }>(OBJECT, "status");
    expect(performance.now() - started).toBeLessThan(BOUND_MS);
    expect(status.state).toBe("ready");
    expectBounded(await query);
  });

  test("R2, the repro with replace", async () => {
    expectBounded(
      await timed({
        filter: '("a".repeat(26) + "!").replace(/(a+)+$/, "x") == "never"',
        fields: '["key"]',
      }),
    );
  });

  test("no generated pattern holds the object past the bound", async () => {
    const random = seeded(0x5eed_e3);
    const [first] = (await timed({ fields: '["key"]', limit: "1" })).answer
      .rows!;
    const key = String(first!.values["key"]);
    for (let index = 0; index < 500; index++) {
      const { pattern, flags } = generatedPattern(random);
      const unit = pick(random, ["a", "ab", "a ", "1a", "aA", "x"]);
      const text = `${JSON.stringify(unit)}.repeat(${Math.ceil(50_000 / unit.length)}) + "!"`;
      const literal = `/${pattern}/${flags}`;
      const filter = pick(random, [
        `${literal}.matches(${text})`,
        `(${text}).replace(${literal}, "$&x").length < 0`,
        `(${text}).split(${literal}).length < 0`,
      ]);
      const { answer, ms } = await timed({
        filter: `key == "${key}" && ${filter}`,
        fields: '["key"]',
      });
      expect(
        {
          ms: ms < BOUND_MS,
          ends: answer.ok || answer.diagnostic?.code === "unsupported-regexp",
        },
        `${filter} took ${Math.round(ms)} ms: ${answer.diagnostic?.message}`,
      ).toEqual({ ms: true, ends: true });
    }
  });

  test.each([{}, { topic: "filter" }])(
    "guide %o names the patterns that ZotLit Query does not run",
    async (args) => {
      const guide = await worker.call<string>(OBJECT, "guide", args);
      expect(guide).toContain("unsupported-regexp");
      expect(guide).toContain("holds a backreference");
    },
  );

  test("the copy is whole after each query", async () => {
    expect(await copyDigest(worker, OBJECT)).toEqual(digest);
  });
});

type Values = Record<string, unknown>;

const text = (value: unknown) => (typeof value === "string" ? value : null);

/** Where a pattern of the study selects no row of the fake corpus, a word or a count is changed so that it does. */
const ORDINARY: readonly [
  name: string,
  filter: string,
  selects: (row: Values) => boolean,
][] = [
  [
    "O1",
    "/^carbon /i.matches(title)",
    (row) => /^carbon /i.test(text(row["title"]) ?? ""),
  ],
  [
    "O2",
    'title.replace(/\\s+/g, "_").contains("_model_")',
    (row) =>
      text(row["title"])?.replaceAll(/\s+/g, "_").includes("_model_") ?? false,
  ],
  [
    "O3",
    'title.replace(/(\\w+), (\\w+)/, "$2 $1").startsWith("A")',
    (row) =>
      text(row["title"])
        ?.replace(dynamicRegExp("O3", String.raw`(\w+), (\w+)`, ""), "$2 $1")
        .startsWith("A") ?? false,
  ],
  [
    "O4",
    "title.split(/[:—]/, 2)[0].trim().length < 20",
    (row) => {
      const title = text(row["title"]);
      return (
        title !== null && (title.split(/[:—]/, 2)[0] ?? "").trim().length < 20
      );
    },
  ],
  [
    "O5",
    "/\\d+/.matches(volume)",
    (row) => /\d+/.test(text(row["volume"]) ?? ""),
  ],
  [
    "O6",
    "/^.{10,30}$/u.matches(title)",
    (row) => /^.{10,30}$/u.test(text(row["title"]) ?? ""),
  ],
  [
    "O7",
    "/\\b(?:climate|carbon)\\b/i.matches(abstractNote)",
    (row) => /\b(?:climate|carbon)\b/i.test(text(row["abstractNote"]) ?? ""),
  ],
  [
    "O8",
    "/^10\\.\\d{4,9}\\/[-._;()\\/:A-Z0-9]+$/i.matches(DOI)",
    (row) => /^10\.\d{4,9}\/[-._;()/:A-Z0-9]+$/i.test(text(row["DOI"]) ?? ""),
  ],
  [
    "O9",
    "/\\p{Script=Han}/u.matches(title)",
    (row) => /\p{Script=Han}/u.test(text(row["title"]) ?? ""),
  ],
  [
    "O10",
    'abstractNote.replace(/<\\/?(?:b|i|sub|sup)>/gi, "").contains("the")',
    (row) =>
      text(row["abstractNote"])
        ?.replaceAll(/<\/?(?:b|i|sub|sup)>/gi, "")
        .includes("the") ?? false,
  ],
  [
    "O11",
    "/climate.*model/i.matches(abstractNote)",
    (row) => /climate.*model/i.test(text(row["abstractNote"]) ?? ""),
  ],
  [
    "O12",
    "/\\b(19|20)\\d{2}\\b/.matches(title)",
    (row) => /\b(?:19|20)\d{2}\b/.test(text(row["title"]) ?? ""),
  ],
  [
    "O13",
    "/(?<!\\w)model/i.matches(title)",
    (row) => /(?<!\w)model/i.test(text(row["title"]) ?? ""),
  ],
  [
    "O14",
    "/\\s\\w{12,}/.matches(title)",
    (row) => /\s\w{12,}/.test(text(row["title"]) ?? ""),
  ],
];

describe("an ordinary pattern selects the rows that the host's RegExp selects", () => {
  let every: readonly Values[];

  beforeAll(async () => {
    const rows: Values[] = [];
    for (;;) {
      const last = rows.at(-1)?.["key"];
      const answer = JSON.parse(
        await node.query({
          ...(last === undefined
            ? {}
            : { filter: `key > ${JSON.stringify(last)}` }),
          fields: '["key","title","abstractNote","DOI","volume"]',
          sort: "key",
          limit: "500",
        }),
      ) as Answer;
      expect(answer.diagnostic).toBeUndefined();
      if (answer.rows!.length === 0) break;
      rows.push(...answer.rows!.map((row) => row.values));
    }
    every = rows;
  });

  test.for(ORDINARY)("%s %s", async ([, filter, selects], { annotate }) => {
    const request = {
      filter,
      fields: '["key"]',
      sort: "key",
      limit: "all",
    };
    const expected = await node.query(request);
    const answer = JSON.parse(expected) as Answer;
    expect(answer).toMatchObject({ ok: true });
    const keys = every.filter(selects).map((row) => row["key"]);
    await annotate(`${keys.length} of ${every.length} rows`);
    expect(answer.rows!.map((row) => row.values["key"])).toEqual(keys);
    expect(await worker.call(OBJECT, "query", request)).toBe(expected);
  });
});

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(random: () => number, choices: readonly T[]): T {
  return choices[Math.floor(random() * choices.length)]!;
}

const ATOMS = [
  "a",
  "b",
  "x",
  "A",
  "1",
  " ",
  "\\w",
  "\\s",
  "\\d",
  ".",
  "[ab]",
  "[^b]",
  "[a-z]",
  "\\b",
];
const QUANTIFIERS = ["", "", "+", "*", "?", "{2,5}", "{1,}", "+?", "*?", "{3}"];

function generatedTerm(random: () => number, depth: number): string {
  if (depth === 0 || random() < 0.4)
    return pick(random, ATOMS) + pick(random, QUANTIFIERS);
  const width = 1 + Math.floor(random() * 3);
  const parts = Array.from({ length: width }, () =>
    Array.from({ length: 1 + Math.floor(random() * 2) }, () =>
      generatedTerm(random, depth - 1),
    ).join(""),
  );
  const open = pick(random, ["(", "(", "(?:", `(?<n${depth}>`, "(?=", "(?<!"]);
  const group = `${open}${parts.join("|")})`;
  return open.startsWith("(?=") || open.startsWith("(?<!")
    ? group
    : group +
        pick(
          random,
          QUANTIFIERS.filter((q) => q !== ""),
        );
}

function generatedPattern(random: () => number): {
  pattern: string;
  flags: string;
} {
  for (;;) {
    const body = Array.from({ length: 1 + Math.floor(random() * 3) }, () =>
      generatedTerm(random, 3),
    ).join("");
    const pattern =
      (random() < 0.5 ? "^" : "") +
      body +
      (random() < 0.2 ? "\\1" : "") +
      (random() < 0.6 ? "$" : "");
    const flags = pick(random, ["", "i", "u", "s", "iu", "g", "y", "is"]);
    try {
      dynamicRegExp("a pattern of the property test", pattern, flags);
      return { pattern, flags };
    } catch {
      continue;
    }
  }
}
