import { Exit } from "effect";
import { afterEach, expect, it, vi } from "vitest";

import {
  openScenarioDatabase,
  SCENARIO_LIBRARIES,
} from "@zotlit/db-testing/scenario";
import { connectClient } from "@zotlit/db/client/node";

import { runEffect } from "./__fixtures__/test-helpers.ts";
import { collectQuery, ITEMS } from "./index.ts";

const SHORT_TEXT = 100;
const LONG_JOINING_RUN = /[[\p{M}\u{ff9e}\u{ff9f}\u{16d67}]--[\u{34f}]]{31}/v;

async function rows(filter: string | undefined) {
  using scenario = openScenarioDatabase(connectClient);
  const { exit } = await runEffect(
    collectQuery(ITEMS, {
      libraries: [SCENARIO_LIBRARIES.personal],
      fields: ["key"],
      sort: [{ field: "key", direction: "asc" }],
      filter,
      limit: null,
    }),
    { client: scenario.db },
  );
  return Exit.isSuccess(exit) ? exit.value.rows : String(exit);
}

function guardUnicodeInputs(): { long: number; longRuns: number } {
  const seen = { long: 0, longRuns: 0 };
  const check = (text: string) => {
    if (text.length <= SHORT_TEXT) return;
    seen.long++;
    if (!LONG_JOINING_RUN.test(text)) return;
    seen.longRuns++;
    throw new Error(
      "A text with a run of more than 30 joining code points reached Unicode normalization or collation.",
    );
  };
  const normalize: (this: string, form?: string) => string = Reflect.get(
    String.prototype,
    "normalize",
  );
  vi.spyOn(String.prototype, "normalize").mockImplementation(function (
    this: string,
    form?: string,
  ) {
    check(this);
    return normalize.call(this, form);
  });
  const compare = Reflect.get(
    Reflect.getOwnPropertyDescriptor(Intl.Collator.prototype, "compare")!,
    "get",
  ) as (this: Intl.Collator) => Intl.Collator["compare"];
  vi.spyOn(Intl.Collator.prototype, "compare", "get").mockImplementation(
    function (this: Intl.Collator) {
      const collate = compare.call(this);
      return (a: string, b: string) => {
        check(a);
        check(b);
        return collate(a, b);
      };
    },
  );
  return seen;
}

afterEach(() => {
  vi.restoreAllMocks();
});

const marks = `key.replace(/.+/, "\u{300}\u{316}").repeat(1000)`;

const LONG_RUNS: readonly [kind: string, filter: string][] = [
  [
    "a comparison of texts with long runs of marks",
    `("A" + ${marks}) > ("a" + ${marks})`,
  ],
  [
    "fold() of Tibetan vowel signs",
    'key.replace(/.+/, "\u{f73}").repeat(1000).fold().length > 0',
  ],
  [
    "fold() of Hebrew accents of two classes",
    'key.replace(/.+/, "\u{591}\u{5a0}").repeat(1000).fold().length > 0',
  ],
  [
    "icontains on Hebrew accents of two classes",
    'key.replace(/.+/, "\u{591}\u{5a0}").repeat(1000).icontains("x") == false',
  ],
  [
    "fold() of halfwidth voiced sound marks and accents",
    'key.replace(/.+/, "\u{ff9e}\u{5a0}").repeat(1000).fold().length > 0',
  ],
  [
    "fold() of U+16D68",
    'key.replace(/.+/, "\u{16d68}").repeat(1000).fold().length > 0',
  ],
];

it.each(LONG_RUNS)(
  "gives the rows of %s, and gives each text longer than 100 code units that reaches Unicode normalization or collation no run of more than 30 joining code points",
  async (_kind, filter) => {
    const all = await rows(undefined);
    const seen = guardUnicodeInputs();
    const found = await rows(filter);
    expect(seen.longRuns).toBe(0);
    expect(found).toEqual(all);
    expect(seen.long).toBeGreaterThan(0);
  },
);
