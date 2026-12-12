import { describe, it } from "node:test";
import { RuleTester } from "oxlint/plugins-dev";

import { queryObserverOwner } from "./oxlint-plugin-services.ts";

RuleTester.describe = (name, fn) => {
  void describe(name, fn);
};
RuleTester.it = (name, fn) => {
  void it(name, fn);
};

const tester = new RuleTester({
  languageOptions: { parserOptions: { lang: "tsx" } },
});

const SERVICE =
  'class Lookup extends Context.Service<Lookup, { readonly ask: () => void }>()("zotlit/lookup/Lookup") {}';
const observer = [{ messageId: "observer" }];
const reexport = [{ messageId: "reexport" }];

tester.run("query-observer-owner", queryObserverOwner, {
  valid: [
    `import { QueryObserver } from "@tanstack/query-core"; ${SERVICE} const pin = (client) => new QueryObserver(client, {});`,
    'import type { QueryObserver } from "@tanstack/query-core"; let held: QueryObserver | undefined;',
    'import { hashKey } from "@tanstack/query-core"; const key = hashKey(["a"]);',
    "interface QueryObserver { started(): void } const o: QueryObserver = { started() {} };",
  ],
  invalid: [
    {
      code: 'import { QueryObserver } from "@tanstack/query-core"; export function View({ client }) { const o = new QueryObserver(client, {}); return null; }',
      errors: observer,
    },
    {
      code: 'import { QueryObserver as Pin } from "@tanstack/query-core"; const pin = (client) => new Pin(client, {});',
      errors: observer,
    },
    {
      code: 'import * as Query from "@tanstack/query-core"; const pin = (client) => new Query.QueriesObserver(client, []);',
      errors: observer,
    },
    {
      code: 'import { InfiniteQueryObserver } from "@tanstack/query-core"; class Rows extends InfiniteQueryObserver {}',
      errors: observer,
    },
    {
      code: 'export { QueryObserver } from "@tanstack/query-core";',
      errors: reexport,
    },
    {
      code: 'import { QueryObserver } from "@tanstack/query-core"; export { QueryObserver as Pin };',
      errors: reexport,
    },
    {
      code: 'export * from "@tanstack/query-core";',
      errors: reexport,
    },
  ],
});
