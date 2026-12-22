import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import * as annotations from "./annotations.mjs";
import { validate } from "./check.mjs";
import * as items from "./items.mjs";
import * as research from "./research.mjs";
import { checkAnswer } from "./run.mjs";

const oracle = JSON.parse(
  await readFile(new URL("./oracle.json", import.meta.url), "utf8"),
);
const cases = JSON.parse(
  await readFile(new URL("./cases.json", import.meta.url), "utf8"),
);
const families = { items, annotations, research };

await test("every case has an oracle entry with a family kind", () => {
  assert.deepEqual(Object.keys(oracle.cases), Object.keys(cases));
  for (const [name, spec] of Object.entries(oracle.cases))
    assert.ok(Object.hasOwn(families, spec.kind), `${name}: ${spec.kind}`);
});

await test("unknown cases are rejected before any check runs", () => {
  assert.throws(
    () => validate("no_such_case", {}, { runRoot: "/run" }),
    /unknown case: no_such_case/,
  );
  assert.throws(
    () => checkAnswer("no_such_case", {}, {}),
    /unknown case: no_such_case/,
  );
});
