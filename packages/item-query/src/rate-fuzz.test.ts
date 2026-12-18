import { expect, it } from "vitest";

import { observed } from "./__fixtures__/observed-work.ts";
import {
  corpus,
  family,
  generated,
  now,
  typedCases,
} from "./__fixtures__/rate-corpus.ts";
import { SWEPT_MEMBERS } from "./__fixtures__/rate-sweep.ts";
import {
  ANNOTATION_FIELDS,
  annotationFilterRegistry,
} from "./annotation-fields.ts";
import {
  ATTACHMENT_FIELDS,
  attachmentFilterRegistry,
} from "./attachment-fields.ts";
import { BUILT_IN_NAMES, itemFilterRegistry } from "./fields.ts";
import { evaluate, evaluateFormula } from "./filter-evaluate.ts";
import type { FilterRegistry } from "./filter-plan.ts";
import { planFilter } from "./filter-plan.ts";
import { NOTE_FIELDS, noteFilterRegistry } from "./note-fields.ts";

const SEED = 1892748501;
const K = 8;
const typed = Array.from(typedCases());

it("has a planned production for every operator, function, method and property", () => {
  const covered = new Set(
    typed.map(({ member, arity }) => `${member}/${arity}`),
  );
  const expected = SWEPT_MEMBERS.flatMap(({ member, slots, optional = [] }) =>
    Array.from(
      { length: optional.length + 1 },
      (_, i) => `${member}/${slots.length + i}`,
    ),
  );
  expect(expected.filter((key) => !covered.has(key))).toEqual([]);
});

it("observes the reader and matcher even without a work meter", () => {
  const plan = planFilter("/a+z/.matches(title)");
  if ("kind" in plan) throw Error(plan.kind);
  const item = family();
  observed.reset();
  evaluate(plan.root, item, { now, timeZone: "UTC" });
  expect(observed.regex).toBeGreaterThan(0);
  expect(observed.characters).toBeGreaterThanOrEqual(200);
  expect(observed.visits).toBeGreaterThan(0);
});

it(
  `bounds observed work per charged unit with seed ${SEED}`,
  { timeout: 120_000 },
  async ({ annotate }) => {
    const results: {
      filter: string;
      input: string;
      ratio: number;
      units: number;
      actual: number;
    }[] = [];
    function check<Item extends object, Needs>(
      { filter, input, item }: { filter: string; input: string; item: Item },
      registry: FilterRegistry<Item, Needs>,
      run: typeof evaluate = evaluate,
    ) {
      const plan = planFilter(filter, { registry });
      if ("kind" in plan) throw Error(`${filter} ${JSON.stringify(plan)}`);
      let units = 0;
      const clock = {
        now,
        timeZone: "UTC",
        work: {
          charge(value: number) {
            units += value;
          },
        },
      };
      observed.reset();
      run(plan.root, { ...item }, clock);
      const actual = observed.total();
      if (actual === 0 || units === 0)
        throw Error(
          `Missing counters for ${filter}: ${JSON.stringify(observed)} / ${units}`,
        );
      results.push({ filter, input, ratio: actual / units, actual, units });
    }
    const item = family(1);
    function fields<Item extends object, Needs>(
      names: Iterable<string>,
      registry: FilterRegistry<Item, Needs>,
      row: Item,
    ) {
      for (const name of names) {
        const field = registry.field(name);
        if (!field) throw Error(`Missing field production for ${name}`);
        if (field.filterable)
          check(
            { filter: name, input: "formula", item: row },
            registry,
            evaluateFormula,
          );
      }
    }
    fields(BUILT_IN_NAMES, itemFilterRegistry, item);
    fields(
      ANNOTATION_FIELDS.keys(),
      annotationFilterRegistry,
      item.annotations![0]!,
    );
    fields(
      ATTACHMENT_FIELDS.keys(),
      attachmentFilterRegistry,
      item.attachments![0]!,
    );
    fields(NOTE_FIELDS.keys(), noteFilterRegistry, item.notes![0]!);
    for (const { filter, member } of typed)
      check({ filter, input: member, item }, itemFilterRegistry);
    for (const samples of [corpus(), generated(SEED).take(512)])
      for (const test of samples) check(test, itemFilterRegistry);
    results.sort((a, b) => b.ratio - a.ratio);
    await annotate(
      JSON.stringify({
        seed: SEED,
        count: results.length,
        K,
        worst: results[0],
      }),
    );
    expect(
      results.filter((result) => !(result.ratio <= K)).slice(0, 10),
    ).toEqual([]);
  },
);
