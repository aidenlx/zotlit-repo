import { strict as assert } from "node:assert";
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import {
  diagnosticFacts,
  noReplyCast,
  noDatasetBranch,
  reserveAllocation,
} from "./oxlint-plugin-item-query.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};
const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "ts" } },
});
tester.run("no-dataset-branch", noDatasetBranch, {
  valid: [
    "const recent = run.dataset.recentRows === true;",
    'const engine = { id: "items", recentRows: true };',
    'lowerIndexedKeySelection(node, "items", library);',
    'if (node.name === "contains") read();',
    "const empty = ITEMS.names.length === 0;",
    "const ids = [ITEMS, ATTACHMENTS, ANNOTATIONS].map((dataset) => dataset.id);",
    'const prefixes = [["item.", "items"]].map(([prefix]) => prefix);',
    'const offered = ["title", "date"].includes(field);',
    "const fact = RECENT_ROWS[dataset.id];",
  ],
  invalid: [
    {
      code: 'const recent = run.dataset.id === "items";',
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'if ("annotations" !== dataset) read();',
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'switch (dataset.id) { case "attachments": read(); }',
      errors: [{ messageId: "branch" }],
    },
    {
      code: "const items = dataset.id === ITEMS.id;",
      errors: [{ messageId: "branch" }],
    },
    {
      code: "if (run.dataset !== ITEM_ENGINE) read();",
      errors: [{ messageId: "branch" }],
    },
    {
      code: "switch (dataset) { case ANNOTATIONS: read(); }",
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'const parent = ["items", "attachments"].includes(id);',
      errors: [{ messageId: "branch" }],
    },
    {
      code: "const child = [ATTACHMENTS, ANNOTATIONS].includes(dataset);",
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'const rows = new Set(["items"]).has(dataset.id);',
      errors: [{ messageId: "branch" }],
    },
    {
      code: 'const at = ["annotations"].indexOf(id);',
      errors: [{ messageId: "branch" }],
    },
  ],
});

tester.run("diagnostic-facts", diagnosticFacts, {
  valid: [
    'const d = { message: "A search cannot use this operator.", hint: "Try: x" };',
    'const expected = ["replace", "title"];',
  ],
  invalid: [
    'const d = { message: "The filter is empty. Omit filter." };',
    "const d = { expected: [`Use ${key}.`] };",
    'messages.push("limit=all");',
    'const note = "An example, such as title.lower().";',
    'cliText("Give a value.");',
    'const message = "Missing table. Update ZotLit.";',
  ].map((code) => ({ code, errors: [{ messageId: "edit" }] })),
});

tester.run("no-reply-cast", noReplyCast, {
  valid: ["const text: Diagnostic = line(code);"],
  invalid: [
    "text as Diagnostic",
    "<Reply>text",
    "text as Query.Diagnostic",
    "lines as readonly DiagnosticLine[]",
  ].map((code) => ({ code, errors: [{ messageId: "cast" }] })),
});

it("finds no casts to typed query replies", () => {
  const root = resolve(import.meta.dirname, "../..");
  const paths = globSync(
    "{packages/{item-query,query-views},apps/cloud-replica}/src/**/*.{ts,tsx}",
    { cwd: root },
  );
  assert(
    paths.includes("packages/query-views/src/worker/item-query/render.ts"),
  );
  for (const path of paths)
    assert.doesNotMatch(
      readFileSync(resolve(root, path), "utf8"),
      /\bas\s+(?:\w+\.)?(?:Reply|Diagnostic|DiagnosticLine)\b/u,
      path,
    );
});

tester.run("reserve-allocation", reserveAllocation, {
  valid: [
    'function split(s) { clock.work?.charge(s.length); return s.split(""); }',
    "function capture(args) { chargeEngineSteps(args.length); return run(...args); }",
    'work.charge(text.length * 4); Array.from(text).reverse().join("");',
    "list.some(value => set.has(value));",
    "work.charge(items.length); new Set(items);",
    "const {stringify} = JSON; work.charge(n); stringify(s);",
    "for (const s of list) { work.charge(s.length); encodeURI(s); }",
  ],
  invalid: [
    'text.split("");',
    'text["repeat"](count);',
    "list.slice(0);",
    "list.concat(more);",
    "list.toReversed();",
    "list.reverse();",
    "list[method]();",
    "list.slice!();",
    "(list.slice as Function)();",
    "list?.slice();",
    "const METHOD_NAMES = () => list.slice();",
    "list.unknownMethod();",
    "new Set(list);",
    "new Custom(list);",
    "JSON.stringify(text);",
    "structuredClone(text);",
    "Array(text.length);",
    "encodeURIComponent(text);",
    "const {stringify} = JSON; stringify(text);",
    "const {from: copy} = Array; copy(list);",
    "work.charge(1); for (let i=0; i<n; i++) text = text.repeat(2);",
    "work.charge(1); for (const s of list) s.slice();",
    "work.charge(1); while (n--) list.flat();",
    "const copy = {...object};",
    "const METHODS = {call: () => list.slice()};",
    "function f() { const METHOD_NAMES = list.slice(); }",
    "text.padStart(n);",
    "text.padEnd(n);",
    "list.flatMap(fn);",
    "list.flat(); work.charge(n);",
    "Array.from(list);",
    "const copy = [...list];",
    "call(...values);",
    'work.charge(n); const f = () => list.join("");',
    'if (enabled) work.charge(n); list.join("");',
  ].map((code) => ({ code, errors: [{ messageId: "reserve" }] })),
});
