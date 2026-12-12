import type { ReplicaWorker } from "#__fixtures__/miniflare.ts";
import { afterAll, beforeAll, describe, expect, test } from "vitest";

import type { WorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";
import { startWorkloadServer } from "@zotlit/web-library/fake-zotero-api/workload-server";

import { serveCase, syncToEnd } from "#__fixtures__/library.ts";
import { startReplicaWorker } from "#__fixtures__/miniflare.ts";

const CASE = "small@0.02#1/scattered-edits";
const OBJECT = "reads";
const METHODS = ["query", "values", "schema", "guide"] as const;
const SEED = 0x5e_ed_20_26;
const CALLS = 2_000;
const CONCURRENCY = 4;

let server: WorkloadServer;
let worker: ReplicaWorker;

beforeAll(async () => {
  server = await startWorkloadServer();
  const served = await serveCase(server, CASE);
  worker = await startReplicaWorker({ api: served.baseUrl });
  expect((await syncToEnd(worker, OBJECT, served)).state).toBe("ready");
});

afterAll(async () => {
  await worker?.[Symbol.asyncDispose]();
  await server?.close();
});

interface Envelope {
  readonly command: string;
  readonly ok: unknown;
  readonly diagnostic?: { readonly code: string };
}

const answer = async (method: string, input: unknown) =>
  JSON.parse(await worker.call<string>(OBJECT, method, input)) as Envelope;

/** The guide answers its text when it has no error, as the guide command of the plugin does. */
const GUIDE_TEXT = /^ZotLit Query/u;

/** Formulas f1 to f`times`, each the one before it twice. */
const doubling = (times: number) =>
  JSON.stringify(
    Object.fromEntries([
      ["f0", '"aaaaaaaaaaaaaaaa"'],
      ...Array.from({ length: times }, (_, index) => [
        `f${index + 1}`,
        `formula.f${index} + formula.f${index}`,
      ]),
    ]),
  );

describe("each read answers a JSON envelope", () => {
  test.each<[string, unknown, string | null]>([
    [
      "a filter in 2,000 parentheses",
      { filter: `${"(".repeat(2_000)}key == "A"${")".repeat(2_000)}` },
      "invalid-filter",
    ],
    [
      "a filter of 2,000 nested calls",
      { filter: `${"if(".repeat(2_000)}true${", true, false)".repeat(2_000)}` },
      "invalid-filter",
    ],
    [
      "a replace() that builds a text past the limit of V8",
      {
        filter:
          '"a".repeat(1000).replace("a", "a".repeat(1000)).replace("a", "a".repeat(1000)) == "x"',
        fields: '["key"]',
        limit: "1",
      },
      null,
    ],
    [
      "a chain of formulas that doubles a text 26 times",
      { formulas: doubling(26), fields: '["formula.f26"]', limit: "1" },
      null,
    ],
    ["a number as the filter", { filter: 5 }, "invalid-argument"],
    ["null", null, "invalid-argument"],
    ["a list", [], "invalid-argument"],
  ])("query of %s", async (_name, input, code) => {
    const envelope = await answer("query", input);
    expect(envelope.command).toBe("zotlit:query");
    expect(typeof envelope.ok).toBe("boolean");
    expect(envelope.diagnostic?.code).not.toBe("internal-error");
    expect(envelope).toMatchObject(
      code === null ? {} : { ok: false, diagnostic: { code } },
    );
  });

  test.each(METHODS)(
    "%s refuses an argument that is not an object of texts, and names no value of it",
    async (method) => {
      const envelope = await answer(method, {
        filter: "SECRET-VALUE",
        limit: 3,
      });
      expect(envelope).toMatchObject({
        ok: false,
        diagnostic: { code: "invalid-argument" },
      });
      expect(JSON.stringify(envelope)).not.toContain("SECRET-VALUE");
    },
  );

  test("a defect of the query code answers internal-error with no part of the query, and the log holds the detail", async () => {
    const formulas = JSON.stringify(
      Object.fromEntries(
        Array.from({ length: 20_000 }, (_, index) => [
          `f${index}`,
          index === 0 ? '"SECRET-TEXT"' : `formula.f${index - 1}`,
        ]),
      ),
    );
    const envelope = await answer("query", {
      formulas,
      fields: '["formula.f19999"]',
      limit: "1",
    });
    expect(envelope).toMatchObject({
      command: "zotlit:query",
      ok: false,
      diagnostic: { code: "internal-error" },
    });
    expect(JSON.stringify(envelope)).not.toContain("SECRET-TEXT");
    expect(worker.logs.join("\n")).toContain(
      "ZotLit Query failed with an internal error",
    );
  });
});

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d_2b_79_f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

type Random = () => number;
const pick = <T>(random: Random, items: readonly T[]): T =>
  items[Math.floor(random() * items.length)]!;
const count = (random: Random, max: number) => Math.floor(random() * max);

const LEAVES = [
  "title",
  "key",
  "tags",
  "itemType",
  "date",
  "dateAdded",
  "creators",
  "creators[0].lastName",
  "this",
  "formula.a",
  'custom["x"]',
  "null",
  "true",
  "1",
  "-2.5",
  '"a"',
  '"ü🧪"',
  "[]",
  '["a", 1]',
  "/a/g",
  "/^t/i",
  "today()",
  'duration("3 days")',
];
const SUFFIXES = [
  ".lower()",
  ".length",
  '.contains("a")',
  '.replace("a", "aaaa")',
  '.replace(/a/g, "$&$&$&")',
  ".repeat(10000)",
  ".repeat(100)",
  '.split("")',
  '.join("--")',
  ".map(value + value)",
  ".filter(value)",
  ".slice(1)",
  "[0]",
  ".year",
  ".isEmpty()",
];
const OPERATORS = ["==", "!=", "<", ">=", "&&", "||", "+", "-", "*", "/", "%"];
const SOUP = [
  "(",
  ")",
  "[",
  "]",
  "!",
  "-",
  "+",
  "*",
  "<",
  ">",
  "=",
  "&",
  "|",
  ".",
  ",",
  " ",
  '"',
  "'",
  "\\",
  "a",
  "1",
  "_",
  "$",
  "\x00",
  "🧪",
];

function expression(random: Random, depth: number): string {
  const choice = random();
  if (depth <= 0 || choice < 0.3) {
    let leaf = pick(random, LEAVES);
    for (let index = count(random, 3); index > 0; index--)
      leaf += pick(random, SUFFIXES);
    return leaf;
  }
  if (choice < 0.6)
    return `${expression(random, depth - 1)} ${pick(random, OPERATORS)} ${expression(random, depth - 1)}`;
  if (choice < 0.7) return `!${expression(random, depth - 1)}`;
  if (choice < 0.8)
    return `if(${expression(random, depth - 1)}, ${expression(random, depth - 1)}, ${expression(random, depth - 1)})`;
  const nest = pick(random, [1, 2, 299, 300, 301, 2_000, 6_000]);
  return `${"(".repeat(nest)}${expression(random, depth - 1)}${")".repeat(nest)}`;
}

function filterText(random: Random): string {
  if (random() < 0.15)
    return Array.from({ length: count(random, 200) }, () =>
      pick(random, SOUP),
    ).join("");
  return expression(random, 4);
}

const PARAMETERS = [
  "from",
  "filter",
  "fields",
  "formulas",
  "sort",
  "group",
  "limit",
  "library",
  "output",
  "format",
  "id",
  "this-item",
  "kind",
  "match",
  "topic",
  "__proto__",
  "constructor",
  "",
];

function value(random: Random, parameter: string): string {
  switch (parameter) {
    case "filter":
      return filterText(random);
    case "formulas":
      return random() < 0.5
        ? JSON.stringify({ a: filterText(random), b: "formula.a + formula.a" })
        : doubling(count(random, 30));
    case "fields":
      return pick(random, ['["key"]', "title,formula.a", "[", '["formula.b"]']);
    case "limit":
      return pick(random, ["1", "all", "0", "-1", "1e9", "x"]);
    case "from":
      return pick(random, ["items", "attachments", "annotations", "notes"]);
    default:
      return random() < 0.5
        ? filterText(random)
        : pick(random, ["", "all", "x"]);
  }
}

/** Half the calls are queries of a Formula, so that the evaluator runs on each Item; the others are any method with any argument. */
function call(random: Random): { method: string; input: unknown } {
  if (random() < 0.5)
    return {
      method: "query",
      input: {
        formulas: JSON.stringify({ a: expression(random, 4) }),
        fields: '["key","formula.a"]',
        ...(random() < 0.5
          ? { filter: `formula.a != null || ${filterText(random)}` }
          : {}),
        limit: pick(random, ["1", "3"]),
      },
    };
  return { method: pick(random, METHODS), input: input(random) };
}

function input(random: Random): unknown {
  if (random() < 0.2)
    return pick<unknown>(random, [
      null,
      0,
      7,
      "filter",
      true,
      [],
      [["filter", "x"]],
      { filter: 5 },
      { filter: null },
      { filter: ["a"] },
      { filter: { nested: "x" } },
      { limit: 1, filter: "true" },
    ]);
  const args: Record<string, string> = {};
  for (let index = count(random, 5); index >= 0; index--) {
    const parameter = pick(random, PARAMETERS);
    args[parameter] = value(random, parameter);
  }
  if (random() < 0.5) args.limit = "1";
  return args;
}

test(`each of ${CALLS} random and hostile calls of query, values, schema and guide answers an envelope with a boolean ok (seed ${SEED})`, async () => {
  const random = seeded(SEED);
  const calls = Array.from({ length: CALLS }, (_, index) => ({
    index,
    ...call(random),
  }));
  const failures: string[] = [];
  const codes = new Map<string, number>();
  let next = 0;
  await Promise.all(
    Array.from({ length: CONCURRENCY }, async () => {
      while (next < calls.length) {
        const call = calls[next++]!;
        try {
          const text = await worker.call<string>(
            OBJECT,
            call.method,
            call.input,
          );
          if (call.method === "guide" && GUIDE_TEXT.test(text)) continue;
          const envelope = JSON.parse(text) as Envelope;
          const code = envelope.diagnostic?.code ?? String(envelope.ok);
          codes.set(code, (codes.get(code) ?? 0) + 1);
          if (typeof envelope.ok !== "boolean" || code === "internal-error")
            failures.push(`call ${call.index}: ${text.slice(0, 300)}`);
        } catch (error) {
          failures.push(
            `call ${call.index} (${call.method}): ${Error.isError(error) ? error.message : String(error)}: ${JSON.stringify(call.input).slice(0, 300)}`,
          );
        }
      }
    }),
  );
  expect(failures).toEqual([]);
  expect(codes.get("true")).toBeGreaterThan(CALLS / 20);
  expect(codes.get("invalid-filter")).toBeGreaterThan(CALLS / 20);
  expect(codes.get("invalid-argument")).toBeGreaterThan(CALLS / 20);
}, 600_000);
